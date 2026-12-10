//! The publisher against a real S3 server in-process: `s3s-fs`, which checks request
//! signatures as R2 does and stores objects on disk. A thin wrapper records each stored key
//! and can start refusing uploads, to interrupt a publish part-way.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};

use futures::TryStreamExt;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as ConnBuilder;
use object_store::aws::AmazonS3Builder;
use object_store::{ObjectStore, ObjectStoreExt};
use s3s::dto::{
    GetObjectInput, GetObjectOutput, HeadObjectInput, HeadObjectOutput, ListObjectsV2Input,
    ListObjectsV2Output, PutObjectInput, PutObjectOutput,
};
use s3s::{S3, S3Request, S3Response, S3Result, s3_error};
use tempfile::{TempDir, tempdir};
use wpa_activity::{CountStore, read_trend_index};
use wpa_codec::trends::{Grain, INDEX};
use wpa_contracts::TileId;
use wpa_publish::{Bucket, Publisher};

const BUCKET: &str = "timelapse";
const MANIFEST: &str = "manifest.json";
const TILE: u32 = 1000;

/// `s3s-fs`, recording each key it stores, and refusing uploads once `accept` runs out.
struct Recorder {
    fs: s3s_fs::FileSystem,
    stored: Arc<Mutex<Vec<String>>>,
    accept: Arc<Mutex<Option<usize>>>,
}

#[async_trait::async_trait]
impl S3 for Recorder {
    async fn put_object(
        &self,
        req: S3Request<PutObjectInput>,
    ) -> S3Result<S3Response<PutObjectOutput>> {
        let key = req.input.key.clone();
        if let Some(accept) = self.accept.lock().unwrap().as_mut() {
            if *accept == 0 {
                return Err(s3_error!(AccessDenied, "the test interrupts the publish"));
            }
            *accept -= 1;
        }
        let stored = self.fs.put_object(req).await?;
        self.stored.lock().unwrap().push(key);
        Ok(stored)
    }

    async fn get_object(
        &self,
        req: S3Request<GetObjectInput>,
    ) -> S3Result<S3Response<GetObjectOutput>> {
        self.fs.get_object(req).await
    }

    async fn head_object(
        &self,
        req: S3Request<HeadObjectInput>,
    ) -> S3Result<S3Response<HeadObjectOutput>> {
        self.fs.head_object(req).await
    }

    async fn list_objects_v2(
        &self,
        req: S3Request<ListObjectsV2Input>,
    ) -> S3Result<S3Response<ListObjectsV2Output>> {
        self.fs.list_objects_v2(req).await
    }
}

/// An S3 server on a loopback port, with an archive store and a timelapse directory.
struct Harness {
    runtime: tokio::runtime::Runtime,
    bucket: Bucket,
    stored: Arc<Mutex<Vec<String>>>,
    accept: Arc<Mutex<Option<usize>>>,
    store: TempDir,
    timelapse: TempDir,
    _root: TempDir,
}

impl Harness {
    fn new() -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join(BUCKET)).unwrap();
        let (stored, accept) = (Arc::default(), Arc::default());
        let recorder = Recorder {
            fs: s3s_fs::FileSystem::new(root.path()).unwrap(),
            stored: Arc::clone(&stored),
            accept: Arc::clone(&accept),
        };
        let (access_key_id, secret_access_key) = ("test-key", "test-secret");
        let mut builder = s3s::service::S3ServiceBuilder::new(recorder);
        builder.set_auth(s3s::auth::SimpleAuth::from_single(
            access_key_id,
            secret_access_key,
        ));
        let service = builder.build();

        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        runtime.spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                let service = service.clone();
                tokio::spawn(async move {
                    let _ = ConnBuilder::new(TokioExecutor::new())
                        .serve_connection(TokioIo::new(socket), service)
                        .await;
                });
            }
        });
        let bucket = Bucket {
            endpoint,
            name: BUCKET.to_owned(),
            access_key_id: access_key_id.to_owned(),
            secret_access_key: secret_access_key.to_owned(),
        };
        Self {
            runtime,
            bucket,
            stored,
            accept,
            store: tempdir().unwrap(),
            timelapse: tempdir().unwrap(),
            _root: root,
        }
    }

    fn publisher(&self) -> Publisher {
        Publisher::new(
            self.store.path().to_owned(),
            self.timelapse.path().to_owned(),
            self.bucket.clone(),
        )
        .unwrap()
    }

    /// The keys stored since the last call, in the order they were stored.
    fn take_stored(&self) -> Vec<String> {
        std::mem::take(&mut self.stored.lock().unwrap())
    }

    /// Record that `tile` became `color` at `at_ms`.
    fn capture(&self, tile: TileId, at_ms: u64, color: [u8; 3]) {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&color.repeat((TILE * TILE) as usize))
            .unwrap();
        writer.finish().unwrap();
        let hash = blake3::hash(&png).to_hex().to_string();
        let objects = self.store.path().join("objects").join(&hash[..2]);
        fs::create_dir_all(&objects).unwrap();
        fs::write(objects.join(&hash), png).unwrap();
        let line = serde_json::json!({
            "tile": tile.index(), "seen_ms": at_ms, "modified_ms": null, "hash": hash, "etag": "etag",
        });
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.store.path().join("revisions.jsonl"))
            .unwrap()
            .write_all(format!("{line}\n").as_bytes())
            .unwrap();
    }

    /// Every object in the bucket.
    fn bucket_contents(&self) -> BTreeMap<String, Vec<u8>> {
        let s3 = AmazonS3Builder::new()
            .with_endpoint(&self.bucket.endpoint)
            .with_bucket_name(BUCKET)
            .with_access_key_id(&self.bucket.access_key_id)
            .with_secret_access_key(&self.bucket.secret_access_key)
            .with_region("auto")
            .with_allow_http(true)
            .build()
            .unwrap();
        self.runtime.block_on(async {
            let objects: Vec<_> = s3.list(None).try_collect().await.unwrap();
            let mut contents = BTreeMap::new();
            for object in objects {
                let bytes = s3
                    .get(&object.location)
                    .await
                    .unwrap()
                    .bytes()
                    .await
                    .unwrap();
                contents.insert(object.location.to_string(), bytes.to_vec());
            }
            contents
        })
    }

    /// Sync the store's activity counts, as the archiver does every hour.
    fn sync_counts(&self) {
        CountStore::open(self.store.path()).unwrap().sync().unwrap();
    }

    /// The timelapse files a viewer reads: the manifest, everything under `pages/`, and the
    /// trend dataset under `trends/` but its bookkeeping.
    fn local_contents(&self) -> BTreeMap<String, Vec<u8>> {
        let root = self.timelapse.path();
        let mut contents = BTreeMap::new();
        let mut dirs = vec![root.join("pages"), root.join("trends")];
        while let Some(dir) = dirs.pop() {
            let Ok(entries) = fs::read_dir(dir) else { continue };
            for entry in entries {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                } else if !path.file_name().unwrap().to_str().unwrap().starts_with('.') {
                    contents.insert(key(root, &path), fs::read(&path).unwrap());
                }
            }
        }
        contents.insert(MANIFEST.to_owned(), fs::read(root.join(MANIFEST)).unwrap());
        contents
    }
}

fn key(root: &Path, path: &Path) -> String {
    let parts: Vec<_> = path
        .strip_prefix(root)
        .unwrap()
        .iter()
        .map(|part| part.to_str().unwrap())
        .collect();
    parts.join("/")
}

/// Segments and trend blocks go up before the indexes naming them, and the manifest after
/// all of them.
fn assert_ordered(stored: &[String]) {
    let rank = |key: &String| match key.as_str() {
        MANIFEST => 2,
        key if key.ends_with(".json") => 1,
        _ => 0,
    };
    assert!(stored.is_sorted_by_key(rank), "{stored:#?}");
    assert_eq!(
        stored.iter().filter(|key| *key == MANIFEST).count(),
        1,
        "{stored:#?}"
    );
}

const RED: [u8; 3] = [237, 28, 36];
const BLUE: [u8; 3] = [64, 147, 228];

#[test]
fn a_publish_uploads_only_what_changed_with_the_manifest_last() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    let (a, b) = (TileId::new(2, 3), TileId::new(900, 1400));
    harness.capture(a, 60_000, RED);
    harness.capture(b, 61_000, BLUE);

    let first = publisher.publish().unwrap();
    let stored = harness.take_stored();
    assert_ordered(&stored);
    assert_eq!(harness.bucket_contents(), harness.local_contents());
    assert_eq!((first.changes, first.files), (2, stored.len()));
    let bytes: usize = harness.local_contents().values().map(Vec::len).sum();
    assert_eq!(first.bytes, bytes as u64);

    // Nothing new: the encoder rewrites the manifest, but with the same bytes.
    let idle = publisher.publish().unwrap();
    assert_eq!(harness.take_stored(), Vec::<String>::new());
    assert_eq!((idle.changes, idle.files, idle.bytes), (0, 0, 0));
    assert_eq!(idle.sustainable_rate(), None);

    let before = harness.local_contents();
    harness.capture(a, 120_000, BLUE);
    let second = publisher.publish().unwrap();
    let after = harness.local_contents();
    let mut changed: Vec<_> = after
        .keys()
        .filter(|key| before.get(*key) != after.get(*key))
        .cloned()
        .collect();
    let stored = harness.take_stored();
    assert_ordered(&stored);
    let mut sorted = stored.clone();
    sorted.sort();
    changed.sort();
    assert_eq!(sorted, changed);
    assert!(
        stored.len() < before.len(),
        "only {a:?}'s pages changed, not {b:?}'s"
    );
    assert_eq!(harness.bucket_contents(), after);
    assert_eq!(second.changes, 1);
    assert!(second.sustainable_rate().is_some_and(|rate| rate > 0.0));
}

#[test]
fn an_interrupted_publish_finishes_at_the_next_without_sending_a_file_twice() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    for (i, x) in [2, 300, 700, 1100, 1500].into_iter().enumerate() {
        harness.capture(
            TileId::new(x, 9),
            60_000 + i as u64,
            if i % 2 == 0 { RED } else { BLUE },
        );
    }

    *harness.accept.lock().unwrap() = Some(3);
    let error = publisher.publish().unwrap_err();
    assert!(format!("{error:#}").contains("uploading"), "{error:#}");
    let interrupted = harness.take_stored();
    assert_eq!(interrupted.len(), 3);
    assert!(!harness.bucket_contents().contains_key(MANIFEST));

    *harness.accept.lock().unwrap() = None;
    publisher.publish().unwrap();
    let resumed = harness.take_stored();
    assert_ordered(&resumed);
    assert!(
        resumed.iter().all(|key| !interrupted.contains(key)),
        "{interrupted:?} sent again"
    );
    assert_eq!(harness.bucket_contents(), harness.local_contents());

    // A fresh publisher (a restart) has nothing left to send.
    harness.publisher().publish().unwrap();
    assert_eq!(harness.take_stored(), Vec::<String>::new());
}

/// The level of a `pages/<level>/…` key.
fn page_level(key: &str) -> Option<u8> {
    key.strip_prefix("pages/")?.split('/').next()?.parse().ok()
}

/// A shard writes its pages up to level 6 at the usual keys, which no other shard owns, and
/// its manifest and trends under `shards/<k>/`, never the root manifest or trends that
/// `wpa-merge` writes, nor the pages above level 6 that straddle shards.
#[test]
fn a_shard_publishes_its_pages_to_level_6_and_the_rest_under_its_own_prefix() {
    let harness = Harness::new();
    let publisher = harness.publisher().for_shard(1);
    let tile = TileId::new(900, 1400);
    harness.capture(tile, JUNE_1 + 10 * HOUR_MS, RED);
    harness.capture(tile, JUNE_1 + 11 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.publish().unwrap();

    let stored = harness.take_stored();
    assert_eq!(stored.last().map(String::as_str), Some("shards/1/manifest.json"));
    let bucket = harness.bucket_contents();
    let levels: BTreeSet<_> = bucket.keys().filter_map(|key| page_level(key)).collect();
    assert_eq!(levels, (0..=6).collect(), "{:#?}", bucket.keys());
    let elsewhere: Vec<_> = bucket
        .keys()
        .filter(|key| page_level(key).is_none() && !key.starts_with("shards/1/"))
        .collect();
    assert_eq!(elsewhere, Vec::<&String>::new());
    assert!(bucket.contains_key(&format!("shards/1/{INDEX}")), "{:#?}", bucket.keys());
    let local: BTreeMap<_, _> = harness
        .local_contents()
        .into_iter()
        .map(|(key, bytes)| match page_level(&key) {
            Some(_) => (key, bytes),
            None => (format!("shards/1/{key}"), bytes),
        })
        .collect();
    assert_eq!(bucket, local);
}

/// 2026-06-01T00:00Z, a Monday in 2026-W23, and 2026-06-10, a Wednesday in 2026-W24.
const JUNE_1: u64 = 1_780_272_000_000;
const JUNE_10: u64 = 1_781_049_600_000;
const HOUR_MS: u64 = 3_600_000;

#[test]
fn the_trends_go_up_with_the_timelapse_and_only_changed_periods_are_sent_again() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    let [a, b, c, d] = [(2, 3), (900, 1400), (5, 5), (6, 6)].map(|(x, y)| TileId::new(x, y));
    harness.capture(a, JUNE_1 + 10 * HOUR_MS, RED);
    harness.capture(b, JUNE_1 + 10 * HOUR_MS, BLUE);
    harness.capture(a, JUNE_1 + 11 * HOUR_MS, BLUE);
    // A first sighting, not a change, finishes the hour before it.
    harness.capture(c, JUNE_1 + 12 * HOUR_MS, RED);
    harness.sync_counts();
    publisher.publish().unwrap();
    let stored = harness.take_stored();
    assert_ordered(&stored);
    assert!(stored.iter().any(|key| key == INDEX), "{stored:#?}");
    assert_eq!(harness.bucket_contents(), harness.local_contents());

    harness.capture(a, JUNE_10 + 9 * HOUR_MS, RED);
    harness.capture(d, JUNE_10 + 10 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.publish().unwrap();
    let stored = harness.take_stored();
    assert_ordered(&stored);
    // Each block's `<grain>/<period>`.
    let mut trends: Vec<_> = stored
        .iter()
        .filter(|key| key.ends_with(".bin"))
        .map(|key| key.split('/').skip(1).take(2).collect::<Vec<_>>().join("/"))
        .collect();
    trends.sort();
    trends.dedup();
    // June 1's day and week are done; June 10's day and week, the month and the year gained
    // a change.
    assert_eq!(trends, ["day/2026-06-10", "month/2026-06", "week/2026-W24", "year/2026"]);
    assert!(stored.iter().any(|key| key == INDEX));
    assert_eq!(harness.bucket_contents(), harness.local_contents());
    let index = read_trend_index(harness.timelapse.path()).unwrap().unwrap();
    let days: Vec<_> =
        index.periods(Grain::Day).iter().map(|day| (day.key.as_str(), day.changes)).collect();
    assert_eq!(days, [("2026-06-01", 1), ("2026-06-10", 1)]);
}

/// A `file://` endpoint publishes into a local directory, with no keys, exactly what a bucket
/// would hold. Moving to another destination sends everything there, since each keeps its own
/// record of what it has.
#[test]
fn a_directory_stands_in_for_the_bucket_and_a_new_destination_gets_everything() {
    let harness = Harness::new();
    let local = tempdir().unwrap();
    let directory = Bucket {
        endpoint: format!("file://{}", local.path().display()),
        name: BUCKET.to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    harness.capture(TileId::new(2, 3), 60_000, RED);

    let into_directory =
        Publisher::new(harness.store.path().to_owned(), harness.timelapse.path().to_owned(), directory)
            .unwrap();
    let report = into_directory.publish().unwrap();
    let published = local.path().join(BUCKET);
    let mut contents = BTreeMap::new();
    let mut dirs = vec![published.clone()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            match path.is_dir() {
                true => dirs.push(path),
                false => _ = contents.insert(key(&published, &path), fs::read(&path).unwrap()),
            }
        }
    }
    assert_eq!(contents, harness.local_contents());
    assert_eq!(report.files, contents.len());

    let to_bucket = harness.publisher().publish().unwrap();
    assert_eq!(to_bucket.files, contents.len(), "the bucket gets every file");
    assert_eq!(harness.bucket_contents(), harness.local_contents());
}

/// A packing publisher packs what it encoded once the upload succeeds, then frees the hot
/// volume. A pack that fails deletes nothing, and the next publish packs it all. Objects
/// here are PNG, as before captures were WebP; the pack holds them as WebP.
#[test]
fn a_failed_pack_deletes_nothing_and_the_next_publish_packs_it_all() {
    let harness = Harness::new();
    let packs = tempdir().unwrap();
    harness.capture(TileId::new(2, 3), 60_000, RED);
    harness.capture(TileId::new(2, 3), 120_000, BLUE);
    let objects = || fs::read_dir(harness.store.path().join("objects")).unwrap().flat_map(|shard| fs::read_dir(shard.unwrap().path()).unwrap()).count();
    // The store is opened after the captures: the harness appends to its journal directly.
    let store = Arc::new(wpa_store::BlobStore::open(harness.store.path()).unwrap());
    let publisher = harness.publisher().packing(store.clone(), packs.path());
    let blocked = packs.path().join("all");
    fs::write(&blocked, "not a directory").unwrap();

    let failed = publisher.publish().unwrap_err();
    assert!(format!("{failed:#}").contains("packing"), "{failed:#}");
    assert_eq!(harness.bucket_contents(), harness.local_contents(), "the upload went through");
    assert_eq!((objects(), store.packed().unwrap()), (2, 0));

    fs::remove_file(&blocked).unwrap();
    let report = publisher.publish().unwrap();
    let freed = report.freed.unwrap();
    let packed = freed.packed.unwrap();
    assert_eq!((report.changes, packed.revisions, packed.objects), (0, 2, 2));
    assert_eq!((freed.objects, objects()), (2, 0));
    let tars: Vec<_> = fs::read_dir(&blocked).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(tars.len(), 1);
    let names: Vec<_> = tar::Archive::new(fs::File::open(blocked.join(&tars[0])).unwrap())
        .entries()
        .unwrap()
        .map(|entry| entry.unwrap().path().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names[0], "revisions.jsonl");
    assert!(names[1..].iter().all(|name| name.starts_with("objects/") && name.ends_with(".webp")));

    let again = publisher.publish().unwrap().freed.unwrap();
    assert_eq!((again.packed, again.objects), (None, 0), "nothing new to pack or free");
}
