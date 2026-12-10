//! The merge against a real S3 server in-process (`s3s-fs`, as in the publisher's tests),
//! with shards published by the real publisher.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use futures::TryStreamExt;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as ConnBuilder;
use object_store::path::Path as Key;
use object_store::{ObjectStore, ObjectStoreExt, PutPayload};
use s3s::dto::{
    GetObjectInput, GetObjectOutput, HeadObjectInput, HeadObjectOutput, ListObjectsV2Input,
    ListObjectsV2Output, PutObjectInput, PutObjectOutput,
};
use s3s::{S3, S3Request, S3Response, S3Result};
use tempfile::{TempDir, tempdir};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, TileBounds};
use wpa_codec::trends::{Grain, INDEX, Period, TrendIndex, decode_rows, encode_rows};
use wpa_contracts::TileId;
use wpa_encode::PALETTE;
use wpa_publish::{Bucket, Publisher};
use wpa_pyramid::{SHARD_LEVEL, shard_of};

const BUCKET: &str = "timelapse";
const TILE: u32 = 1000;

/// `s3s-fs`, recording each key it stores and counting downloads.
struct Recorder {
    fs: s3s_fs::FileSystem,
    stored: Arc<Mutex<Vec<String>>>,
    gets: Arc<AtomicUsize>,
}

#[async_trait::async_trait]
impl S3 for Recorder {
    async fn put_object(
        &self,
        req: S3Request<PutObjectInput>,
    ) -> S3Result<S3Response<PutObjectOutput>> {
        let key = req.input.key.clone();
        let stored = self.fs.put_object(req).await?;
        self.stored.lock().unwrap().push(key);
        Ok(stored)
    }

    async fn get_object(
        &self,
        req: S3Request<GetObjectInput>,
    ) -> S3Result<S3Response<GetObjectOutput>> {
        self.gets.fetch_add(1, Ordering::Relaxed);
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

/// An S3 server on a loopback port.
struct Server {
    runtime: tokio::runtime::Runtime,
    bucket: Bucket,
    client: Arc<dyn ObjectStore>,
    stored: Arc<Mutex<Vec<String>>>,
    gets: Arc<AtomicUsize>,
    _root: TempDir,
}

impl Server {
    fn new() -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join(BUCKET)).unwrap();
        let (stored, gets) = (Arc::default(), Arc::default());
        let recorder = Recorder {
            fs: s3s_fs::FileSystem::new(root.path()).unwrap(),
            stored: Arc::clone(&stored),
            gets: Arc::clone(&gets),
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
        let client = bucket.client().unwrap();
        Self {
            runtime,
            bucket,
            client,
            stored,
            gets,
            _root: root,
        }
    }

    /// The keys stored since the last call, in the order they were stored.
    fn take_stored(&self) -> Vec<String> {
        std::mem::take(&mut self.stored.lock().unwrap())
    }

    /// Downloads since the last call.
    fn take_gets(&self) -> usize {
        self.gets.swap(0, Ordering::Relaxed)
    }

    /// Every object in the bucket whose key passes `keep`.
    fn contents(&self, keep: impl Fn(&str) -> bool) -> BTreeMap<String, Vec<u8>> {
        self.runtime.block_on(async {
            let objects: Vec<_> = self.client.list(None).try_collect().await.unwrap();
            let mut contents = BTreeMap::new();
            for object in objects.into_iter().filter(|o| keep(o.location.as_ref())) {
                let bytes = self
                    .client
                    .get(&object.location)
                    .await
                    .unwrap()
                    .bytes()
                    .await
                    .unwrap();
                contents.insert(object.location.to_string(), bytes.to_vec());
            }
            self.take_gets();
            contents
        })
    }

    fn put(&self, key: &str, bytes: Vec<u8>) {
        self.runtime
            .block_on(self.client.put(&Key::from(key), PutPayload::from(bytes)))
            .unwrap();
        self.take_stored();
    }

    fn merge(&self, dir: &Path) -> anyhow::Result<wpa_merge::Report> {
        wpa_merge::merge(dir, &self.bucket)
    }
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
    assert!(
        stored.iter().filter(|key| *key == MANIFEST).count() <= 1,
        "{stored:#?}"
    );
}

fn everything(_: &str) -> bool {
    true
}

/// Whether the merge writes `key`, rather than a shard: the pages above the shards' level,
/// the root trends and the root manifest.
fn merged(key: &str) -> bool {
    match key.strip_prefix("pages/") {
        Some(page) => page.split('/').next().unwrap().parse::<u8>().unwrap() > SHARD_LEVEL,
        None => !key.starts_with("shards/"),
    }
}

/// The keys whose bytes differ between two snapshots of the bucket, sorted.
fn changed(before: &BTreeMap<String, Vec<u8>>, after: &BTreeMap<String, Vec<u8>>) -> Vec<String> {
    after
        .keys()
        .filter(|key| before.get(*key) != after.get(*key))
        .cloned()
        .collect()
}

/// An archive store: tile images and the revision journal.
struct Store(TempDir);

impl Store {
    fn new() -> Self {
        Self(tempdir().unwrap())
    }

    fn capture(&self, tile: TileId, at_ms: u64, png: Option<&[u8]>) {
        let hash = png.map(|png| {
            let hash = blake3::hash(png).to_hex().to_string();
            let objects = self.0.path().join("objects").join(&hash[..2]);
            fs::create_dir_all(&objects).unwrap();
            fs::write(objects.join(&hash), png).unwrap();
            hash
        });
        let line = serde_json::json!({
            "tile": tile.index(), "seen_ms": at_ms, "modified_ms": null,
            "hash": hash, "etag": hash.as_ref().map(|_| "etag"),
        });
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.0.path().join("revisions.jsonl"))
            .unwrap()
            .write_all(format!("{line}\n").as_bytes())
            .unwrap();
    }
}

/// A tile of one colour, or with a strip of `strip` whose odd edges don't fall on even
/// samples above it.
fn tile(color: [u8; 3], strip: Option<[u8; 3]>) -> Vec<u8> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    let pixels: Vec<u8> = (0..TILE * TILE)
        .flat_map(|i| {
            let (x, y) = (i % TILE, i / TILE);
            let in_strip = (301..306).contains(&x) && (17..641).contains(&y);
            match strip {
                Some(strip) if in_strip => strip,
                _ => color,
            }
        })
        .collect();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    png
}

/// Every file under `dir`'s `pages/`, by bucket key.
fn local_pages(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut contents = BTreeMap::new();
    let mut dirs = vec![dir.join("pages")];
    while let Some(next) = dirs.pop() {
        for entry in fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                let parts: Vec<_> = path
                    .strip_prefix(dir)
                    .unwrap()
                    .iter()
                    .map(|p| p.to_str().unwrap())
                    .collect();
                contents.insert(parts.join("/"), fs::read(&path).unwrap());
            }
        }
    }
    contents
}

/// One sharded archive: a store and timelapse directory per shard, publishing to one
/// bucket, and the merge's directory.
struct Sharded {
    count: u32,
    server: Server,
    stores: Vec<Store>,
    dirs: Vec<TempDir>,
    merged: TempDir,
}

impl Sharded {
    fn new(count: u32) -> Self {
        Self {
            count,
            server: Server::new(),
            stores: (0..count).map(|_| Store::new()).collect(),
            dirs: (0..count).map(|_| tempdir().unwrap()).collect(),
            merged: tempdir().unwrap(),
        }
    }

    fn capture(&self, tile: TileId, at_ms: u64, png: Option<&[u8]>) {
        self.stores[shard_of(tile, self.count) as usize].capture(tile, at_ms, png);
    }

    fn publish_shards(&self) {
        for (k, (store, dir)) in self.stores.iter().zip(&self.dirs).enumerate() {
            let (store, dir): (PathBuf, PathBuf) = (store.0.path().into(), dir.path().into());
            let publisher = Publisher::new(store, dir, self.server.bucket.clone()).unwrap();
            publisher.for_shard(k as u32).publish().unwrap();
        }
        self.server.take_stored();
    }
}

const RED: [u8; 3] = [237, 28, 36];
const BLUE: [u8; 3] = [64, 147, 228];
const WHITE: [u8; 3] = [255, 255, 255];

/// The key property: the pyramid above the shards, merged from their level-6 pages, is the
/// one an unsharded encode of the same journal writes, byte for byte, whether the canvas
/// splits in 2 or 4, and still after a second round appends to it. Changes share times
/// within a unit, across units of one level-7 page, and across shards, so the order the
/// merge replays them in shows.
#[test]
fn merged_pages_equal_an_unsharded_encode_of_the_same_journal() {
    // A and B share a unit; E is the next unit over, under A's level-7 page. With 2 shards
    // the canvas splits at row 1024 and with 4 into quadrants, which meet only at the top.
    let [a, b, c, d, e, f, g] = [
        (1023, 1023),
        (1022, 1023),
        (1024, 1023),
        (1023, 1024),
        (900, 1000),
        (1100, 1100),
        (1030, 1030),
    ]
    .map(|(x, y)| TileId::new(x, y));
    let (red, blue, white) = (tile(RED, None), tile(BLUE, None), tile(WHITE, None));
    let striped = tile(RED, Some(BLUE));
    // Each round's captures: tile, time and image, `None` for a tile that went empty.
    type Capture<'a> = (TileId, u64, Option<&'a [u8]>);
    let rounds: [&[Capture]; 2] = [
        &[
            (a, 1_000, Some(&red)),
            (c, 1_000, Some(&blue)),
            (e, 1_000, Some(&red)),
            (b, 1_000, Some(&blue)),
            (d, 2_000, Some(&red)),
            (f, 2_000, Some(&blue)),
            (a, 2_000, Some(&striped)),
            (e, 3_000, Some(&blue)),
            (c, 3_000, Some(&red)),
        ],
        &[
            (a, 4_000, Some(&red)),
            (b, 4_000, Some(&red)),
            (d, 4_000, Some(&striped)),
            (g, 5_000, Some(&white)),
            (e, 5_000, Some(&white)),
            (b, 5_000, None),
            (f, 6_000, Some(&striped)),
        ],
    ];

    let unsharded = Store::new();
    let encoded = tempdir().unwrap();
    let sharded = [Sharded::new(2), Sharded::new(4)];
    for round in rounds {
        for &(tile, at_ms, png) in round {
            unsharded.capture(tile, at_ms, png);
            for archive in &sharded {
                archive.capture(tile, at_ms, png);
            }
        }
        wpa_encode::encode(unsharded.0.path(), encoded.path()).unwrap();
        let expected: Manifest =
            serde_json::from_slice(&fs::read(encoded.path().join(MANIFEST)).unwrap()).unwrap();

        let expected_pages = local_pages(encoded.path());
        let check = |archive: &Sharded| {
            let server = &archive.server;
            archive.publish_shards();
            let before = server.contents(merged);
            server.merge(archive.merged.path()).unwrap();
            let stored = server.take_stored();
            let after = server.contents(everything);
            assert_ordered(&stored);
            let mut sorted = stored.clone();
            sorted.sort();
            let outputs = after
                .clone()
                .into_iter()
                .filter(|(key, _)| merged(key))
                .collect();
            assert_eq!(
                sorted,
                changed(&before, &outputs),
                "{} shards",
                archive.count
            );

            let pages: BTreeMap<_, _> = after
                .clone()
                .into_iter()
                .filter(|(key, _)| key.starts_with("pages/"))
                .collect();
            assert!(
                pages == expected_pages,
                "{} shards' pages differ",
                archive.count
            );
            let manifest: Manifest = serde_json::from_slice(&after[MANIFEST]).unwrap();
            assert_eq!(
                manifest,
                Manifest {
                    journal_offset: 0,
                    ..expected.clone()
                }
            );
        };
        std::thread::scope(|scope| {
            for archive in &sharded {
                scope.spawn(|| check(archive));
            }
        });
    }

    // Nothing new: nothing is downloaded or uploaded.
    for archive in &sharded {
        archive.server.take_gets();
        let report = archive.server.merge(archive.merged.path()).unwrap();
        assert_eq!((report.inputs, report.files), (0, 0));
        assert_eq!(archive.server.take_gets(), 0);
        assert_eq!(archive.server.take_stored(), Vec::<String>::new());
    }
}

const JUNE_1: u64 = 1_780_272_000_000;
const DAY_MS: u64 = 86_400_000;

fn manifest(
    start_ms: u64,
    end_ms: u64,
    tiles: ([u16; 2], [u16; 2]),
    counts: &[u64],
    unwatched: &[[u64; 2]],
) -> Manifest {
    Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms,
        end_ms,
        tiles: TileBounds {
            x: tiles.0,
            y: tiles.1,
        },
        activity: Activity {
            bucket_ms: 60_000,
            counts: counts.to_vec(),
        },
        unwatched: unwatched.to_vec(),
        journal_offset: 100,
        source: None,
    }
}

fn day(n: u64, watched_secs: u64, changes: u64) -> Period {
    Period {
        key: format!("2026-06-0{}", n + 1),
        start_ms: JUNE_1 + n * DAY_MS,
        end_ms: JUNE_1 + (n + 1) * DAY_MS,
        watched_secs,
        changes,
    }
}

fn trends(days: Vec<Period>) -> Vec<u8> {
    serde_json::to_vec(&TrendIndex {
        day: days,
        ..TrendIndex::default()
    })
    .unwrap()
}

/// A merge scheduled before any shard has published finds nothing, uploads nothing, and
/// succeeds.
#[test]
fn a_merge_before_any_shard_publishes_uploads_nothing() {
    let server = Server::new();
    let dir = tempdir().unwrap();
    let report = server.merge(dir.path()).unwrap();
    assert_eq!((report.shards, report.files), (0, 0));
    assert!(server.take_stored().is_empty());
}

#[test]
fn shard_manifests_and_trends_merge_into_the_roots() {
    let server = Server::new();
    let dir = tempdir().unwrap();
    let json = |manifest: &Manifest| serde_json::to_vec(manifest).unwrap();
    let start = JUNE_1;
    // Shard 1 starts two activity buckets after shard 0; shard 2 hasn't encoded anything.
    server.put(
        "shards/0/manifest.json",
        json(&manifest(
            start,
            start + 300_000,
            ([10, 20], [5, 6]),
            &[1, 2, 3],
            &[[start + 100_000, start + 200_000]],
        )),
    );
    let one = manifest(
        start + 120_000,
        start + 900_000,
        ([1500, 1600], [1100, 1200]),
        &[10, 20],
        &[
            [start + 150_000, start + 250_000],
            [start + 600_000, start + 700_000],
        ],
    );
    server.put("shards/1/manifest.json", json(&one));
    server.put(
        "shards/2/manifest.json",
        json(&Manifest {
            journal_offset: 0,
            ..manifest(0, 0, ([0, 0], [0, 0]), &[], &[])
        }),
    );

    let level0 = "trends/day/2026-06-01/0/0/0.bin";
    let top = "trends/day/2026-06-01/11/0/0.bin";
    server.put(&format!("shards/0/{level0}"), encode_rows([(3, 2), (9, 3)]));
    server.put(&format!("shards/0/{top}"), encode_rows([(0, 5)]));
    server.put(
        &format!("shards/0/{INDEX}"),
        trends(vec![day(0, 3_600, 5), day(1, 7_200, 1)]),
    );
    server.put(&format!("shards/1/{level0}"), encode_rows([(5, 7)]));
    server.put(&format!("shards/1/{top}"), encode_rows([(0, 7)]));
    server.put(&format!("shards/1/{INDEX}"), trends(vec![day(0, 1_800, 7)]));

    server.merge(dir.path()).unwrap();
    let stored = server.take_stored();
    assert_ordered(&stored);
    let bucket = server.contents(merged);
    let root: Manifest = serde_json::from_slice(&bucket[MANIFEST]).unwrap();
    assert_eq!(root.start_ms, start);
    assert_eq!(root.end_ms, start + 900_000);
    assert_eq!(
        root.tiles,
        TileBounds {
            x: [10, 1600],
            y: [5, 1200]
        }
    );
    assert_eq!(root.activity.counts, [1, 2, 13, 20]);
    // A span either shard missed is incomplete.
    assert_eq!(
        root.unwatched,
        [
            [start + 100_000, start + 250_000],
            [start + 600_000, start + 700_000]
        ]
    );
    assert_eq!(root.journal_offset, 0);
    assert_eq!(
        decode_rows(&bucket[level0]).unwrap(),
        [(3, 2), (5, 7), (9, 3)]
    );
    assert_eq!(decode_rows(&bucket[top]).unwrap(), [(0, 12)]);
    let index: TrendIndex = serde_json::from_slice(&bucket[INDEX]).unwrap();
    // The canvas was only wholly watched while both shards were, and not at all on a day
    // shard 1 didn't watch.
    assert_eq!(index.periods(Grain::Day), [day(0, 1_800, 12), day(1, 0, 1)]);

    // One shard's block and index change: only those are downloaded, and only the root's
    // block and index go up again.
    server.put(&format!("shards/1/{level0}"), encode_rows([(5, 7), (6, 1)]));
    server.put(&format!("shards/1/{INDEX}"), trends(vec![day(0, 1_800, 8)]));
    server.take_gets();
    server.merge(dir.path()).unwrap();
    assert_eq!(server.take_gets(), 2);
    assert_eq!(server.take_stored(), [level0, INDEX]);
    let bucket = server.contents(merged);
    assert_eq!(
        decode_rows(&bucket[level0]).unwrap(),
        [(3, 2), (5, 7), (6, 1), (9, 3)]
    );

    // Shards that disagree on the palette can't make one timelapse.
    let mut palette = PALETTE.to_vec();
    palette[1] = [1, 2, 3, 255];
    server.put("shards/1/manifest.json", json(&Manifest { palette, ..one }));
    let error = server.merge(dir.path()).unwrap_err();
    assert!(
        format!("{error:#}").contains("palettes differ"),
        "{error:#}"
    );
}
