//! The publisher against a real S3 server in-process: `s3s-fs`, which checks request
//! signatures as R2 does and stores objects on disk. A thin wrapper records each stored key
//! and can start refusing uploads, to interrupt a publish part-way.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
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
use wpa_activity::{CountStore, RETAIN_HOURS, read_trend_index};
use wpa_codec::trends::{Grain, INDEX};
use wpa_contracts::{ETag, TileId, TileStore};
use wpa_publish::{Bucket, Publisher, Report};
use wpa_store::BlobStore;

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

    /// Record that `tile` became `color` at `at_ms`, writing the store's files directly.
    fn capture(&self, tile: TileId, at_ms: u64, color: [u8; 3]) {
        let png = tile_png(color);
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

    /// Record that one archiver run, begun at `from_ms`, has watched until `to_ms`.
    fn watch(&self, from_ms: u64, to_ms: u64) {
        let line = format!(r#"{{"from_ms":{from_ms},"to_ms":{to_ms}}}"#);
        let path = self.store.path().join("watched.jsonl");
        let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(file, "{line}").unwrap();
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

/// A tile all of `color`, as Wplace serves one.
fn tile_png(color: [u8; 3]) -> Vec<u8> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&color.repeat((TILE * TILE) as usize)).unwrap();
    writer.finish().unwrap();
    png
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
const GREEN: [u8; 3] = [14, 185, 104];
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

/// The upload record files in `dir`, and the lines each holds.
fn upload_records(dir: &Path) -> BTreeMap<PathBuf, Vec<String>> {
    fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.file_name().unwrap().to_str().unwrap().starts_with(".publish-uploaded"))
        .map(|path| {
            let lines = fs::read_to_string(&path).unwrap().lines().map(str::to_owned).collect();
            (path, lines)
        })
        .collect()
}

/// The upload record keeps a line per file still in the directory, not per file ever
/// uploaded, and a restart reading it back sends nothing twice.
#[test]
fn the_upload_record_holds_only_the_files_still_there() {
    let harness = Harness::new();
    harness.capture(TileId::new(2, 3), 60_000, RED);
    harness.capture(TileId::new(900, 1400), 61_000, BLUE);
    harness.publisher().publish().unwrap();
    harness.take_stored();
    let recorded = || upload_records(harness.timelapse.path()).values().map(Vec::len).sum::<usize>();
    assert_eq!(recorded(), harness.local_contents().len());

    let local = harness.local_contents();
    let segments: Vec<_> = local.keys().filter(|key| key.ends_with(".seg")).take(3).collect();
    for key in &segments {
        fs::remove_file(harness.timelapse.path().join(key)).unwrap();
    }
    harness.publisher().publish().unwrap();
    assert_eq!(harness.take_stored(), Vec::<String>::new());
    assert_eq!(recorded(), local.len() - segments.len());
}

/// A record from before the phases, one unsorted file whose last line per key counts, as the
/// live shards have, still keeps what it lists from being sent again.
#[test]
fn an_upload_record_from_before_the_phases_still_counts() {
    let harness = Harness::new();
    let (a, b) = (TileId::new(2, 3), TileId::new(900, 1400));
    harness.capture(a, 60_000, RED);
    harness.capture(b, 61_000, BLUE);
    harness.publisher().publish().unwrap();
    harness.take_stored();
    // Merge the phases' records into one file, out of order and with a stale line first.
    let records = upload_records(harness.timelapse.path());
    let (first, _) = records.keys().next().unwrap().to_str().unwrap().split_once(".jsonl").unwrap();
    let stem = first.rsplit_once('.').unwrap().0;
    let mut lines: Vec<String> = records.values().flatten().cloned().collect();
    lines.reverse();
    let stale = lines[0].replacen("\"hash\":\"", "\"hash\":\"stale", 1);
    lines.insert(0, stale);
    for path in records.keys() {
        fs::remove_file(path).unwrap();
    }
    fs::write(format!("{stem}.jsonl"), lines.join("\n") + "\n").unwrap();

    let before = harness.local_contents();
    harness.capture(a, 120_000, BLUE);
    harness.publisher().publish().unwrap();
    let after = harness.local_contents();
    let mut changed: Vec<_> = after.keys().filter(|key| before.get(*key) != after.get(*key)).cloned().collect();
    let mut stored = harness.take_stored();
    changed.sort();
    stored.sort();
    assert_eq!(stored, changed);
    assert!(!Path::new(&format!("{stem}.jsonl")).exists(), "replaced by the phases' records");
    assert_eq!(harness.bucket_contents(), after);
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

/// The archiver frees only what the encoder's manifest says is encoded: a capture made after
/// an encode stays until the next encode has consumed it, with no upload needed.
#[test]
fn the_archiver_frees_captures_only_up_to_the_encoders_manifest() {
    let harness = Harness::new();
    let (a, b) = (TileId::new(2, 3), TileId::new(900, 1400));
    harness.capture(a, 60_000, RED);
    harness.capture(a, 120_000, GREEN);
    let objects = || {
        let shards = fs::read_dir(harness.store.path().join("objects")).unwrap();
        shards.flat_map(|shard| fs::read_dir(shard.unwrap().path()).unwrap()).count()
    };
    // Opened after the captures: the harness writes its journal directly.
    let store = BlobStore::open(harness.store.path()).unwrap();
    let encoded = || wpa_archive::encoded_offset(harness.timelapse.path()).unwrap();
    assert_eq!(encoded(), None, "nothing to free before the first encode");
    let publisher = harness.publisher();
    publisher.encode(&mut Report::default()).unwrap();
    let blue = tile_png(BLUE);
    let put = store.put(b, &blue, ETag("\"e\"".to_owned()), None);
    assert!(harness.runtime.block_on(put).unwrap());

    let first = encoded().unwrap();
    assert_eq!(wpa_archive::free_encoded(&store, first).unwrap(), 2);
    assert_eq!(objects(), 1, "the capture after the encode stays");
    publisher.encode(&mut Report::default()).unwrap();
    assert!(encoded().unwrap() > first);
    assert_eq!(wpa_archive::free_encoded(&store, encoded().unwrap()).unwrap(), 1);
    assert_eq!(objects(), 0);
    publisher.upload(&mut Report::default()).unwrap();
    assert_eq!(harness.bucket_contents(), harness.local_contents());
}

/// Freeing the hot volume changes nothing in the timelapse. Over sixty weeks of encodes, one
/// store frees as the archiver does while a twin keeps everything. The freed one
/// keeps no capture past its encode, its journal stops growing and its counts stop at the
/// retention, and its timelapse, trends included, matches the twin's byte for byte, though
/// each encode resumes on a journal that starts mid-history.
#[test]
fn freeing_bounds_the_hot_volume_and_leaves_the_timelapse_the_same() {
    // Sixty weeks: past the counts' retention, in few encodes, which are slow in debug builds.
    const CYCLES: u64 = 7;
    const STEP_HOURS: u64 = 10 * 7 * 24;
    let (freed, kept) = (Harness::new(), Harness::new());
    let tiles = [TileId::new(2, 3), TileId::new(900, 1400)];
    let journal = |harness: &Harness| fs::metadata(harness.store.path().join("revisions.jsonl")).unwrap().len();
    let segments = || fs::read_dir(freed.store.path().join("activity/hours")).unwrap().count() as u64;
    // As shard 0, to build the pyramid only to level 6: the levels above add time, not cases.
    let publisher = |harness: &Harness| harness.publisher().for_shard(0);
    let mut journal_lens = Vec::new();
    for cycle in 0..CYCLES {
        let at = JUNE_1 + cycle * STEP_HOURS * HOUR_MS;
        for harness in [&freed, &kept] {
            for (i, &tile) in (0..).zip(&tiles) {
                harness.capture(tile, at + i * HOUR_MS, if (cycle + i) % 2 == 0 { RED } else { BLUE });
            }
            harness.watch(JUNE_1, at + 2 * HOUR_MS);
            harness.sync_counts();
        }
        // Opened after the captures: the harness writes its journal directly.
        let store = BlobStore::open(freed.store.path()).unwrap();
        publisher(&freed).encode(&mut Report::default()).unwrap();
        let encoded = wpa_archive::encoded_offset(freed.timelapse.path()).unwrap().unwrap();
        wpa_archive::free_encoded(&store, encoded).unwrap();
        assert_eq!(store.object_count(), 0, "cycle {cycle}: every capture is encoded");
        drop(store);
        publisher(&kept).encode(&mut Report::default()).unwrap();
        journal_lens.push(journal(&freed));
    }

    // It stops growing: the trim header's offset gains digits, nothing else does.
    let (early, late) = journal_lens.split_at(journal_lens.len() / 2);
    let peak = early.iter().max().unwrap() * 11 / 10;
    assert!(late.iter().all(|&len| len <= peak), "{journal_lens:?}");
    assert!(journal(&freed) * 2 < journal(&kept), "{} of {} bytes", journal(&freed), journal(&kept));
    assert!(wpa_store::journal_span(freed.store.path()).unwrap().unwrap().start > 0);
    let retained_steps = u64::from(RETAIN_HOURS).div_ceil(STEP_HOURS);
    assert!(segments() <= retained_steps + 1 && segments() < CYCLES, "{} segments", segments());
    assert_eq!(freed.local_contents(), kept.local_contents());
}
