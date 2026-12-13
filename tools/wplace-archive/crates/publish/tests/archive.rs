//! One archive from two shards, through the real encoder and publisher into a real S3 server
//! in-process ([`MockBucket`]): what it publishes against an unsharded encode of the same
//! captures, whatever order the shards encode in, and the rebuild from the layout before it.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use tempfile::{TempDir, tempdir};
use wpa_activity::CountStore;
use wpa_codec::Decoder;
use wpa_codec::manifest::{PageIndex, index_path, segment_path};
use wpa_codec::trends::{INDEX, TrendIndex};
use wpa_contracts::TileId;
use wpa_encode::PALETTE;
use wpa_publish::mock::MockBucket;
use wpa_publish::{Publisher, Report, Shard, Uploader};
use wpa_pyramid::{PAGE, PageId, SHARD_LEVEL, TOP};

const TILE: u32 = 1000;
const RED: [u8; 3] = [237, 28, 36];
const GREEN: [u8; 3] = [14, 185, 104];
const BLUE: [u8; 3] = [64, 147, 228];
/// A time in the archive's era; captures are offsets from it.
const T: u64 = 1_797_000_000_000;
/// Shard 0 holds the canvas's top half, shard 1 the bottom.
const A: TileId = TileId { x: 2, y: 3 };
const B: TileId = TileId { x: 70, y: 9 };
const C: TileId = TileId { x: 900, y: 1400 };

/// A tile all of `color`, as Wplace serves one.
fn tile_png(color: [u8; 3]) -> Vec<u8> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&color.repeat((TILE * TILE) as usize))
        .unwrap();
    writer.finish().unwrap();
    png
}

/// Record in `store` that `tile` became `color` when seen at `seen_ms`, changed at
/// `modified_ms` if known.
fn capture(store: &Path, tile: TileId, seen_ms: u64, modified_ms: Option<u64>, color: [u8; 3]) {
    let png = tile_png(color);
    let hash = blake3::hash(&png).to_hex().to_string();
    let objects = store.join("objects").join(&hash[..2]);
    fs::create_dir_all(&objects).unwrap();
    fs::write(objects.join(&hash), png).unwrap();
    let line = serde_json::json!({
        "tile": tile.index(), "seen_ms": seen_ms, "modified_ms": modified_ms, "hash": hash,
        "etag": "etag",
    });
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(store.join("revisions.jsonl"))
        .unwrap()
        .write_all(format!("{line}\n").as_bytes())
        .unwrap();
}

/// A bucket and an archive of two shards, plus one store holding every capture, which an
/// unsharded encode reads for reference.
struct Archive {
    mock: MockBucket,
    stores: [TempDir; 2],
    shards: [TempDir; 2],
    own: TempDir,
    whole: TempDir,
}

impl Archive {
    fn new() -> Self {
        Self {
            mock: MockBucket::new(),
            stores: [tempdir().unwrap(), tempdir().unwrap()],
            shards: [tempdir().unwrap(), tempdir().unwrap()],
            own: tempdir().unwrap(),
            whole: tempdir().unwrap(),
        }
    }

    fn shard(&self, k: usize) -> Shard {
        Shard {
            store: self.stores[k].path().to_owned(),
            dir: self.shards[k].path().to_owned(),
        }
    }

    fn publisher(&self) -> Publisher {
        let shards = vec![self.shard(0), self.shard(1)];
        Publisher::new(self.own.path().to_owned(), shards, self.mock.bucket.clone()).unwrap()
    }

    /// Capture into the store of `tile`'s shard, and into the whole store.
    fn capture(&self, tile: TileId, seen_ms: u64, modified_ms: Option<u64>, color: [u8; 3]) {
        let k = usize::from(tile.y >= 1024);
        capture(self.stores[k].path(), tile, seen_ms, modified_ms, color);
        capture(self.whole.path(), tile, seen_ms, modified_ms, color);
    }

    fn encode(&self, k: usize) {
        self.shard(k).encode(usize::MAX).unwrap();
    }

    fn upload(&self) {
        self.publisher().upload(&mut Report::default()).unwrap();
    }

    /// The published destination as files, by path.
    fn published(&self) -> BTreeMap<String, Vec<u8>> {
        let manifest = self.mock.manifest("").expect("a manifest");
        self.mock.unpack("", &manifest).unwrap()
    }

    /// An unsharded encode of every capture, every level, as published: each mip segment
    /// below the top with its keyframe lossy.
    fn reference(&self) -> BTreeMap<String, Vec<u8>> {
        let out = tempdir().unwrap();
        wpa_encode::encode(self.whole.path(), out.path()).unwrap();
        let mut files = pages(out.path());
        for (key, bytes) in &mut files {
            if key.ends_with(".seg") && level_of(key).is_some_and(|level| (1..TOP).contains(&level))
            {
                *bytes = wpa_codec::with_lossy_keyframe(bytes).unwrap();
            }
        }
        files
    }
}

/// The page files under `root`'s `pages/`, by path.
fn pages(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut dirs = vec![root.join("pages")];
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_str().unwrap().to_owned();
            if path.is_dir() {
                dirs.push(path);
            } else if name == "index.json" || name.ends_with(".seg") {
                let key = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_owned();
                files.insert(key, fs::read(&path).unwrap());
            }
        }
    }
    files
}

fn level_of(key: &str) -> Option<u8> {
    key.strip_prefix("pages/")?.split('/').next()?.parse().ok()
}

/// Every page with an index among `files`.
fn page_ids(files: &BTreeMap<String, Vec<u8>>) -> BTreeSet<PageId> {
    files
        .keys()
        .filter_map(|key| {
            let parts: Vec<u16> = key
                .strip_prefix("pages/")?
                .strip_suffix("/index.json")?
                .split('/')
                .map(|part| part.parse().unwrap())
                .collect();
            Some(PageId::new(parts[0] as u8, parts[2], parts[1]))
        })
        .collect()
}

/// `page`'s samples at `at_ms` as `files` hold it; `None` while it has no history.
fn state_at(files: &BTreeMap<String, Vec<u8>>, page: PageId, at_ms: u64) -> Option<Vec<u8>> {
    let index: PageIndex = serde_json::from_slice(files.get(&index_path(page))?).unwrap();
    let n = index.segment_at(at_ms)?;
    let mut decoder = Decoder::new(&files[&segment_path(page, n)], &PALETTE).unwrap();
    decoder.seek(at_ms);
    Some(decoder.state().to_vec())
}

/// Every page of either decodes the same in both at each of `times`.
fn assert_same_states(
    published: &BTreeMap<String, Vec<u8>>,
    reference: &BTreeMap<String, Vec<u8>>,
    times: &[u64],
) {
    let pages: BTreeSet<PageId> = page_ids(published)
        .union(&page_ids(reference))
        .copied()
        .collect();
    let levels: BTreeSet<u8> = pages.iter().map(|page| page.level).collect();
    assert_eq!(levels, (0..=TOP).collect());
    for page in pages {
        for &at in times {
            assert!(
                state_at(published, page, at) == state_at(reference, page, at),
                "{page:?} at {at}"
            );
        }
    }
}

/// Whether `page`'s samples at `at_ms` cover any of `tile`'s area: an RGBA mip with alpha
/// there, or a level-0 page with history.
fn shows(files: &BTreeMap<String, Vec<u8>>, page: PageId, tile: TileId, at_ms: u64) -> bool {
    let Some(state) = state_at(files, page, at_ms) else {
        return false;
    };
    // A page at level n spans 2ⁿ tiles a side; the sample at the tile's top-left corner.
    let tiles = 1u32 << page.level;
    let sample = |tile: u16, page: u16| {
        ((u32::from(tile) - u32::from(page) * tiles) * PAGE / tiles) as usize
    };
    let (x, y) = (sample(tile.x, page.x), sample(tile.y, page.y));
    page.level == 0 || state[(y * PAGE as usize + x) * 4 + 3] > 0
}

/// Criterion: two shards publish one destination whose every level decodes as an unsharded
/// encode of the same captures, up to one end, the earlier of the shards' ends; and a tile
/// first captured after the start shows at the start at every level above 0, so the top
/// level is dense from the first frame.
#[test]
fn two_shards_publish_one_archive_that_decodes_as_an_unsharded_encode() {
    let archive = Archive::new();
    archive.capture(A, T + 1_000, None, RED);
    archive.capture(C, T + 1_500, None, RED);
    archive.capture(A, T + 2_000, None, BLUE);
    archive.capture(C, T + 2_500, None, GREEN);
    // B's first capture comes an hour after the start.
    archive.capture(B, T + 3_600_000, None, GREEN);
    // Past shard 0's end: not published yet.
    archive.capture(C, T + 9_000_000, None, BLUE);
    let publisher = archive.publisher();
    publisher.encode(&mut Report::default()).unwrap();
    let mut report = Report::default();
    publisher.upload(&mut report).unwrap();

    let manifest = archive.mock.manifest("").unwrap();
    let (start, end) = (T + 1_500, T + 3_600_000);
    assert_eq!(report.end_ms, Some(end));
    assert_eq!(
        (manifest.timelapse.start_ms, manifest.timelapse.end_ms),
        (start, end)
    );
    let published = archive.published();
    let times = [start, T + 2_000, T + 2_500, end - 1, end];
    assert_same_states(&published, &archive.reference(), &times);

    let b = PageId::of_tile(B);
    assert!(
        !shows(&published, b, B, start),
        "level 0 records B's first capture as it came"
    );
    for level in 1..=TOP {
        assert!(
            shows(&published, b.ancestor(level), B, start),
            "level {level} shows B at the start"
        );
    }
    let c = PageId::of_tile(C);
    let last: PageIndex = serde_json::from_slice(&published[&index_path(c)]).unwrap();
    assert!(
        last.segments.iter().all(|&[_, end_ms]| end_ms <= end),
        "nothing past the end"
    );
}

/// Criterion: whatever order the shards encode in, and whenever the publisher runs between,
/// the archive published at a given end is the same, a late change included.
#[test]
fn the_archive_at_an_end_is_the_same_whatever_order_the_shards_encode_in() {
    // Each shard's batches of captures: tile, seen, modified, colour.
    type Batch = Vec<(TileId, u64, Option<u64>, [u8; 3])>;
    let batches: [[Batch; 3]; 2] = [
        [
            vec![(A, T + 1_000, None, RED)],
            vec![(A, T + 2_000, None, BLUE), (B, T + 2_500, None, GREEN)],
            vec![(A, T + 4_000, None, RED)],
        ],
        [
            vec![(C, T + 1_000, None, RED)],
            vec![(C, T + 3_000, None, GREEN)],
            // Late: changed before shard 1's last end, seen after it.
            vec![
                (C, T + 4_500, Some(T + 2_600), BLUE),
                (C, T + 5_000, None, RED),
            ],
        ],
    ];
    // Each step encodes a shard's next batch, or publishes.
    let run = |steps: &[Option<usize>]| {
        let archive = Archive::new();
        let mut next = [0, 0];
        for step in steps {
            match *step {
                Some(k) => {
                    for &(tile, seen, modified, color) in &batches[k][next[k]] {
                        archive.capture(tile, seen, modified, color);
                    }
                    next[k] += 1;
                    archive.encode(k);
                }
                None => archive.upload(),
            }
        }
        let manifest = archive.mock.manifest("").unwrap();
        (manifest.timelapse, archive.published())
    };
    let interleaved = run(&[
        Some(0),
        Some(1),
        None,
        Some(0),
        None,
        Some(1),
        Some(1),
        None,
        Some(0),
        None,
    ]);
    let one_go = run(&[Some(1), Some(1), Some(0), Some(0), Some(0), Some(1), None]);
    assert_eq!(interleaved.0.end_ms, T + 4_000);
    assert_eq!(interleaved.0, one_go.0);
    let differ: Vec<&String> = interleaved
        .1
        .keys()
        .chain(one_go.1.keys())
        .filter(|key| interleaved.1.get(*key) != one_go.1.get(*key))
        .collect();
    assert!(differ.is_empty(), "the same files: {differ:?}");
}

impl Archive {
    /// Sync shard `k`'s activity counts and encode it, then upload its directory as the layout
    /// before the archive did, into its own destination `shards/<k>/`, and delete the
    /// segments it uploaded but each page's last.
    fn encode_old(&self, k: usize) {
        CountStore::open(self.stores[k].path())
            .unwrap()
            .sync()
            .unwrap();
        self.encode(k);
        let uploader = Uploader::new(self.shards[k].path().to_owned(), self.mock.bucket.clone())
            .unwrap()
            .under(&format!("shards/{k}"));
        uploader.upload().unwrap();
        uploader.prune_segments().unwrap();
    }
}

/// Criterion: an archive in the layout before, closed level-0 segments only in the shards'
/// old destinations and the open ones in their directories, rebuilds into one destination
/// whose level 0 and every level above decode as an unsharded encode of the same captures,
/// dense at the first frame where the old levels counted a tile only from its encode; its
/// packs land past the old root's and leave every old object as it was; a second run does
/// nothing, and publishing carries on from it.
#[test]
fn a_sharded_archive_in_the_old_layout_rebuilds_into_one() {
    let archive = Archive::new();
    // A changes often enough to close level-0 segments; B is first captured in a later encode.
    for i in 0..20 {
        let color = [RED, BLUE][i % 2];
        archive.capture(A, T + 1_000 + i as u64 * 60_000, None, color);
        if i == 0 {
            archive.capture(C, T + 1_500, None, RED);
        }
        if i == 10 {
            archive.encode_old(0);
            archive.encode_old(1);
            archive.capture(B, T + 700_000, None, GREEN);
        }
    }
    archive.capture(C, T + 1_000 + 19 * 60_000, None, GREEN);
    // The next hour's sightings close the counts' last hour.
    archive.capture(TileId::new(5, 5), T + 3_600_000, None, RED);
    archive.capture(TileId::new(5, 1500), T + 3_600_000, None, RED);
    archive.encode_old(0);
    archive.encode_old(1);
    for shard in &archive.shards {
        // The layout before rolled up no hours.
        fs::remove_dir_all(shard.path().join("trends/hour")).unwrap();
        let path = shard.path().join(INDEX);
        let index: TrendIndex = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let old = TrendIndex {
            hours_offset: 0,
            hour: Vec::new(),
            ..index
        };
        fs::write(path, serde_json::to_vec(&old).unwrap()).unwrap();
    }
    let a = PageId::of_tile(A);
    let index: PageIndex =
        serde_json::from_slice(&fs::read(archive.shards[0].path().join(index_path(a))).unwrap())
            .unwrap();
    assert!(index.segments.len() > 1);
    assert!(
        !archive.shards[0].path().join(segment_path(a, 0)).exists(),
        "a closed segment lives only in the old destination"
    );
    let root = br#"{"format":4,"palette":[[0,0,0,0]],"start_ms":0,"end_ms":0,
        "tiles":{"x":[0,0],"y":[0,0]},"activity":{"bucket_ms":60000,"counts":[]},
        "unwatched":[],"journal_offset":0,"upload":9,"shards":2,"packs":[],"chunks":{}}"#;
    archive.mock.put("manifest.json", root.to_vec());
    archive
        .mock
        .put("packs/9.pack", b"the old merge's levels".to_vec());
    let old = archive.mock.objects();
    let start = T + 1_500;
    let b6 = PageId::of_tile(B).ancestor(SHARD_LEVEL);
    let old_shard0 = {
        let manifest = archive.mock.manifest("shards/0/").unwrap();
        archive.mock.unpack("shards/0/", &manifest).unwrap()
    };
    assert!(
        !shows(&old_shard0, b6, B, start),
        "the old levels lack B at the start"
    );

    let publisher = archive.publisher();
    let rebuilt = publisher.rebuild().unwrap().expect("a first rebuild");
    assert_eq!(rebuilt.replaced, 9);
    assert!(
        rebuilt.segments > 0,
        "closed segments read from the old destination"
    );
    let objects = archive.mock.objects();
    for (key, bytes) in &old {
        if key != "manifest.json" {
            assert_eq!(objects.get(key), Some(bytes), "{key} stays as it was");
        }
    }
    let manifest = archive.mock.manifest("").unwrap();
    assert!(manifest.upload > 9 && manifest.packs.iter().all(|pack| pack.pack > 9));
    let published = archive.published();
    let end = manifest.timelapse.end_ms;
    let times = [start, T + 61_000, T + 600_000, T + 700_000, end];
    assert_same_states(&published, &archive.reference(), &times);
    for level in 1..=TOP {
        let page = PageId::of_tile(B).ancestor(level);
        assert!(
            shows(&published, page, B, start),
            "level {level} shows B at the start"
        );
    }
    // The hourly periods are filled from the counts the stores keep: every change of A and C
    // after its first sighting, hour by hour.
    let trends: TrendIndex = serde_json::from_slice(&published[INDEX]).unwrap();
    let hourly: u64 = trends.hour.iter().map(|hour| hour.changes).sum();
    let daily: u64 = trends.day.iter().map(|day| day.changes).sum();
    assert_eq!((hourly, daily), (19 + 1, 20));
    assert!(published.keys().any(|key| key.starts_with("trends/hour/")));
    assert!(publisher.rebuild().unwrap().is_none(), "rebuilt once");
    // A lost encoder volume forgets the rebuild finished; the root, one archive now, refuses
    // another before it touches anything.
    fs::remove_file(archive.own.path().join(".rebuild.json")).unwrap();
    let before = archive.mock.objects();
    let error = publisher.rebuild().unwrap_err();
    assert!(
        format!("{error:#}").contains("one archive already"),
        "{error:#}"
    );
    assert_eq!(archive.mock.objects(), before);

    archive.capture(A, end + 60_000, None, GREEN);
    archive.capture(C, end + 60_000, None, BLUE);
    publisher.publish().unwrap();
    let after = archive.mock.manifest("").unwrap();
    assert_eq!(after.timelapse.end_ms, end + 60_000);
    assert_same_states(
        &archive.published(),
        &archive.reference(),
        &[start, end, end + 60_000],
    );
}
