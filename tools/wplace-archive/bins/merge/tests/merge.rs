//! The merge against a real S3 server in-process ([`MockBucket`], as in the publisher's
//! tests), with shards published by the real publisher.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use tempfile::{TempDir, tempdir};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, TileBounds};
use wpa_codec::pack;
use wpa_codec::trends::{Grain, INDEX, Period, TrendIndex, decode_rows, encode_rows};
use wpa_contracts::TileId;
use wpa_encode::PALETTE;
use wpa_publish::mock::{MockBucket, Op};
use wpa_publish::{Publisher, Report};
use wpa_pyramid::{SHARD_LEVEL, TOP, shard_of};

const TILE: u32 = 1000;

/// The writes among `requests`.
fn writes(requests: &[(Op, String)]) -> Vec<(Op, String)> {
    requests
        .iter()
        .filter(|(op, _)| op.class_a())
        .cloned()
        .collect()
}

fn count(requests: &[(Op, String)], op: Op) -> usize {
    requests.iter().filter(|(served, _)| *served == op).count()
}

/// One pack, then the manifest, at the bucket's root.
fn one_pack_then_the_manifest(upload: u64) -> Vec<(Op, String)> {
    vec![
        (Op::Put, format!("packs/{upload}.pack")),
        (Op::Put, MANIFEST.to_owned()),
    ]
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

/// Every file under `dir`'s `pages/`, by path.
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

/// An unsharded directory's pages as a sharded archive publishes them: every destination
/// keeps level 0 and its own top level (6 in a shard, the pyramid's top at the root)
/// lossless, and the mip segments between go up with lossy keyframes.
fn as_published(mut pages: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    for (key, bytes) in &mut pages {
        let level: u8 = key.split('/').nth(1).unwrap().parse().unwrap();
        if key.ends_with(".seg") && ![0, SHARD_LEVEL, TOP].contains(&level) {
            *bytes = wpa_codec::with_lossy_keyframe(bytes).unwrap();
        }
    }
    pages
}

/// One sharded archive: a store and timelapse directory per shard, publishing to one
/// bucket, and the merge's directory.
struct Sharded {
    count: u32,
    mock: MockBucket,
    stores: Vec<Store>,
    dirs: Vec<TempDir>,
    merged: TempDir,
}

impl Sharded {
    fn new(count: u32) -> Self {
        Self {
            count,
            mock: MockBucket::new(),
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
            let publisher = Publisher::new(
                store.0.path().into(),
                dir.path().into(),
                self.mock.bucket.clone(),
            )
            .unwrap();
            publisher.for_shard(k as u32).publish().unwrap();
        }
    }

    fn merge(&self) -> anyhow::Result<wpa_merge::Report> {
        wpa_merge::merge(self.merged.path(), &self.mock.bucket, self.count)
    }

    /// Every page the bucket holds, the shards' and the root's.
    fn pages(&self) -> BTreeMap<String, Vec<u8>> {
        let mut pages = BTreeMap::new();
        let prefixes = (0..self.count)
            .map(|k| format!("shards/{k}/"))
            .chain([String::new()]);
        for prefix in prefixes {
            let Some(manifest) = self.mock.manifest(&prefix) else {
                continue;
            };
            let files = self.mock.unpack(&prefix, &manifest).unwrap();
            pages.extend(
                files
                    .into_iter()
                    .filter(|(key, _)| key.starts_with("pages/")),
            );
        }
        pages
    }
}

const RED: [u8; 3] = [237, 28, 36];
const BLUE: [u8; 3] = [64, 147, 228];
const WHITE: [u8; 3] = [255, 255, 255];

/// The key property: the pyramid above the shards, merged from their level-6 pages, is the
/// one an unsharded encode of the same journal writes, byte for byte, whether the canvas
/// splits in 2 or 4, and still after a second round appends to it. Changes share times
/// within a unit, across units of one level-7 page, and across shards, so the order the
/// merge replays them in shows. The merge reads the shards through their manifests, never
/// listing the bucket, and writes one pack and the root manifest.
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
    for (round, captures) in (1..).zip(rounds) {
        for &(tile, at_ms, png) in captures {
            unsharded.capture(tile, at_ms, png);
            for archive in &sharded {
                archive.capture(tile, at_ms, png);
            }
        }
        wpa_encode::encode(unsharded.0.path(), encoded.path()).unwrap();
        let expected: Manifest =
            serde_json::from_slice(&fs::read(encoded.path().join(MANIFEST)).unwrap()).unwrap();

        let expected_pages = as_published(local_pages(encoded.path()));
        let check = |archive: &Sharded| {
            archive.publish_shards();
            let published = archive.mock.take_requests();
            archive.merge().unwrap();
            let merged = archive.mock.take_requests();
            assert_eq!(count(&published, Op::List) + count(&merged, Op::List), 0);
            assert_eq!(
                writes(&merged),
                one_pack_then_the_manifest(round),
                "{} shards",
                archive.count
            );
            assert!(
                archive.pages() == expected_pages,
                "{} shards' pages differ",
                archive.count
            );
            let manifest = archive.mock.manifest("").unwrap();
            assert_eq!(manifest.shards, Some(archive.count));
            assert_eq!(
                manifest.timelapse,
                Manifest {
                    format: pack::FORMAT,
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

    // Nothing new: the merge reads each shard's manifest and nothing else, and uploads
    // nothing.
    for archive in &sharded {
        let report = archive.merge().unwrap();
        assert_eq!((report.inputs, report.files), (0, 0));
        let requests = archive.mock.take_requests();
        assert_eq!(requests.len(), archive.count as usize, "{requests:?}");
        assert_eq!(count(&requests, Op::Get), archive.count as usize);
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
        pixels: 0,
        overpaints: 0,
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
    let mock = MockBucket::new();
    let dir = tempdir().unwrap();
    let report = wpa_merge::merge(dir.path(), &mock.bucket, 4).unwrap();
    assert_eq!((report.shards, report.files), (0, 0));
    assert_eq!(writes(&mock.take_requests()), []);
}

/// A shard's timelapse directory written directly, uploaded as its encoder would.
struct ShardDir {
    k: u32,
    dir: TempDir,
}

impl ShardDir {
    fn new(k: u32) -> Self {
        Self {
            k,
            dir: tempdir().unwrap(),
        }
    }

    fn write(&self, path: &str, bytes: Vec<u8>) {
        let path = self.dir.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn upload(&self, mock: &MockBucket) {
        let store = tempdir().unwrap();
        let publisher = Publisher::new(
            store.path().into(),
            self.dir.path().into(),
            mock.bucket.clone(),
        )
        .unwrap();
        publisher
            .for_shard(self.k)
            .upload(&mut Report::default())
            .unwrap();
        mock.take_requests();
    }
}

#[test]
fn shard_manifests_and_trends_merge_into_the_roots() {
    let mock = MockBucket::new();
    let dir = tempdir().unwrap();
    let merge = || wpa_merge::merge(dir.path(), &mock.bucket, 4);
    let json = |manifest: &Manifest| serde_json::to_vec(manifest).unwrap();
    let start = JUNE_1;
    let shards: Vec<ShardDir> = (0..3).map(ShardDir::new).collect();
    // Shard 1 starts two activity buckets after shard 0; shard 2 hasn't encoded anything,
    // and shard 3 hasn't published at all.
    shards[0].write(
        MANIFEST,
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
    shards[1].write(MANIFEST, json(&one));
    shards[2].write(
        MANIFEST,
        json(&Manifest {
            journal_offset: 0,
            ..manifest(0, 0, ([0, 0], [0, 0]), &[], &[])
        }),
    );

    let level0 = "trends/day/2026-06-01/0/0/0.bin";
    let top = "trends/day/2026-06-01/11/0/0.bin";
    shards[0].write(level0, encode_rows([(3, 2), (9, 3)]));
    shards[0].write(top, encode_rows([(0, 5)]));
    shards[0].write(INDEX, trends(vec![day(0, 3_600, 5), day(1, 7_200, 1)]));
    shards[1].write(level0, encode_rows([(5, 7)]));
    shards[1].write(top, encode_rows([(0, 7)]));
    shards[1].write(INDEX, trends(vec![day(0, 1_800, 7)]));
    for shard in &shards {
        shard.upload(&mock);
    }

    merge().unwrap();
    assert_eq!(writes(&mock.take_requests()), one_pack_then_the_manifest(1));
    let root = mock.manifest("").unwrap();
    let bucket = mock.unpack("", &root).unwrap();
    let root = root.timelapse;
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

    // One shard's block and index change: the merge reads the four manifests' worth of
    // shards, that shard's changed period and the two files, and the root's pack holds only
    // its block and index again.
    shards[1].write(level0, encode_rows([(5, 7), (6, 1)]));
    shards[1].write(INDEX, trends(vec![day(0, 1_800, 8)]));
    shards[1].upload(&mock);
    let report = merge().unwrap();
    let requests = mock.take_requests();
    assert_eq!(count(&requests, Op::Get), 4 + 1 + 2, "{requests:?}");
    assert_eq!(writes(&requests), one_pack_then_the_manifest(2));
    assert_eq!(report.files, 2);
    let root = mock.manifest("").unwrap();
    let bucket = mock.unpack("", &root).unwrap();
    assert_eq!(
        decode_rows(&bucket[level0]).unwrap(),
        [(3, 2), (5, 7), (6, 1), (9, 3)]
    );

    // Shards that disagree on the palette can't make one timelapse.
    let mut palette = PALETTE.to_vec();
    palette[1] = [1, 2, 3, 255];
    shards[1].write(MANIFEST, json(&Manifest { palette, ..one }));
    shards[1].upload(&mock);
    let error = merge().unwrap_err();
    assert!(
        format!("{error:#}").contains("palettes differ"),
        "{error:#}"
    );
}
