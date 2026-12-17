//! The publisher against a real S3 server in-process ([`MockBucket`]), counting every request
//! the bucket serves. Timelapse directories come from the real encoder, an archive of one
//! shard, or are written directly where only their files matter to the uploader.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use tempfile::{TempDir, tempdir};
use wpa_activity::{CountStore, RETAIN_HOURS, read_trend_index};
use wpa_codec::manifest::{
    self, Activity, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::pack::{
    self, Chunk, ChunkId, Location, PackedManifest, PackedSegment, TrendChunk, decode_chunk,
};
use wpa_codec::trends::{Grain, INDEX, decode_rows};
use wpa_codec::{Decoder, PAGE_SAMPLES, SegmentWriter, Split};
use wpa_contracts::{ETag, TileId, TileStore};
use wpa_publish::mock::{MockBucket, Op};
use wpa_publish::{Bucket, Publisher, Remote, Report, Shard, Uploader, unpack};
use wpa_pyramid::{PageId, SHARD_LEVEL, TOP};
use wpa_store::BlobStore;

const TILE: u32 = 1000;

/// A bucket, and an archive of one shard: its store and timelapse directory, and the
/// publisher's own directory.
struct Harness {
    mock: MockBucket,
    store: TempDir,
    shard: TempDir,
    timelapse: TempDir,
}

impl Harness {
    fn new() -> Self {
        Self {
            mock: MockBucket::new(),
            store: tempdir().unwrap(),
            shard: tempdir().unwrap(),
            timelapse: tempdir().unwrap(),
        }
    }

    fn publisher(&self) -> Publisher {
        self.publisher_to(self.mock.bucket.clone())
    }

    fn publisher_to(&self, bucket: Bucket) -> Publisher {
        let shard = Shard {
            store: self.store.path().to_owned(),
            dir: self.shard.path().to_owned(),
        };
        Publisher::new(self.timelapse.path().to_owned(), vec![shard], bucket).unwrap()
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
        append(
            &self.store.path().join("revisions.jsonl"),
            &format!("{line}\n"),
        );
    }

    /// Record that one archiver run, begun at `from_ms`, has watched until `to_ms`.
    fn watch(&self, from_ms: u64, to_ms: u64) {
        let line = format!(r#"{{"from_ms":{from_ms},"to_ms":{to_ms}}}"#);
        append(
            &self.store.path().join("watched.jsonl"),
            &format!("{line}\n"),
        );
    }

    /// Sync the store's activity counts, as the archiver does every hour.
    fn sync_counts(&self) {
        CountStore::open(self.store.path()).unwrap().sync().unwrap();
    }

    /// The pages and trend files a viewer reads: the shard's pages up to its level, the
    /// publisher's above it, and the publisher's trends.
    fn local_contents(&self) -> BTreeMap<String, Vec<u8>> {
        let mut files = local_files(self.timelapse.path());
        files.retain(|key, _| level_of(key).is_none_or(|level| level > SHARD_LEVEL));
        let shard = local_files(self.shard.path());
        files.extend(shard.into_iter().filter(|(key, _)| level_of(key).is_some()));
        files
    }

    /// The pages and trend files as a destination whose top level is `top` publishes them.
    fn as_published(&self, top: u8) -> BTreeMap<String, Vec<u8>> {
        as_published(self.local_contents(), top)
    }

    /// The destination at `prefix` as files, checking its manifest is the directory's.
    fn published(&self, prefix: &str) -> BTreeMap<String, Vec<u8>> {
        published(&self.mock, prefix, self.timelapse.path())
    }
}

fn append(path: &Path, text: &str) {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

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

/// The pages and trend files under `root`, by path: what a destination unpacks to.
fn local_files(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut contents = BTreeMap::new();
    let mut dirs = vec![root.join("pages"), root.join("trends")];
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_str().unwrap();
            if path.is_dir() {
                dirs.push(path);
            } else if name == "index.json" || name.ends_with(".seg") || name.ends_with(".bin") {
                let parts: Vec<_> = path
                    .strip_prefix(root)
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

/// The level of the page a file `pages/<level>/…` belongs to.
fn level_of(key: &str) -> Option<u8> {
    key.strip_prefix("pages/")?.split('/').next()?.parse().ok()
}

/// Local `files` as a destination whose top level is `top` holds them: segments of the
/// levels between 0 and the top with their keyframes lossy, the rest byte for byte.
fn as_published(mut files: BTreeMap<String, Vec<u8>>, top: u8) -> BTreeMap<String, Vec<u8>> {
    for (key, bytes) in &mut files {
        if key.ends_with(".seg") && level_of(key).is_some_and(|level| (1..top).contains(&level)) {
            *bytes = wpa_codec::with_lossy_keyframe(bytes).unwrap();
        }
    }
    files
}

/// The destination at `prefix` as files; its manifest must be `dir`'s, in format 4.
fn published(mock: &MockBucket, prefix: &str, dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let manifest = mock.manifest(prefix).expect("a manifest");
    let local: Manifest = serde_json::from_slice(&fs::read(dir.join(MANIFEST)).unwrap()).unwrap();
    assert_eq!(
        manifest.timelapse,
        Manifest {
            format: pack::FORMAT,
            ..local
        }
    );
    mock.unpack(prefix, &manifest).unwrap()
}

/// The writes among `requests`, as `(op, key)`.
fn writes(requests: &[(Op, String)]) -> Vec<(Op, String)> {
    requests
        .iter()
        .filter(|(op, _)| op.class_a())
        .cloned()
        .collect()
}

/// One pack in one PUT, then the manifest, in the destination at `prefix`.
fn one_pack_then_the_manifest(prefix: &str, upload: u64) -> Vec<(Op, String)> {
    vec![
        (Op::Put, format!("{prefix}packs/{upload}.pack")),
        (Op::Put, format!("{prefix}manifest.json")),
    ]
}

const RED: [u8; 3] = [237, 28, 36];
const GREEN: [u8; 3] = [14, 185, 104];
const BLUE: [u8; 3] = [64, 147, 228];

#[test]
fn an_upload_writes_one_pack_of_what_changed_then_the_manifest() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    let (a, b) = (TileId::new(2, 3), TileId::new(900, 1400));
    harness.capture(a, 60_000, RED);
    harness.capture(b, 61_000, BLUE);

    let first = publisher.publish().unwrap();
    let requests = harness.mock.take_requests();
    assert_eq!(writes(&requests), one_pack_then_the_manifest("", 1));
    assert_eq!(harness.published(""), harness.as_published(TOP));
    let segments = harness
        .local_contents()
        .keys()
        .filter(|key| key.ends_with(".seg"))
        .count();
    assert_eq!(first.files, segments);

    // Nothing new: the encoder rewrites the manifest, but with the same bytes.
    let idle = publisher.publish().unwrap();
    assert_eq!(writes(&harness.mock.take_requests()), []);
    assert_eq!((idle.changes, idle.files, idle.bytes), (0, 0, 0));
    assert_eq!(idle.sustainable_rate(), None);

    let before = harness.local_contents();
    harness.capture(a, 120_000, BLUE);
    let second = publisher.publish().unwrap();
    let after = harness.local_contents();
    let changed_files = |keep: fn(&str) -> bool| {
        after
            .iter()
            .filter(|(key, bytes)| keep(key) && before.get(*key) != Some(bytes))
            .count()
    };
    let changed = changed_files(|key| key.ends_with(".seg"));
    assert_eq!(
        writes(&harness.mock.take_requests()),
        one_pack_then_the_manifest("", 2)
    );
    // The changed segments, and the trend files the change's pixel counts rolled up into.
    assert_eq!(
        second.files,
        changed_files(|key| key.ends_with(".seg") || key.starts_with("trends/"))
    );
    assert!(
        changed < segments,
        "only {a:?}'s pages changed, not {b:?}'s"
    );
    assert_eq!(harness.published(""), as_published(after, TOP));
    assert!(second.sustainable_rate().is_some_and(|rate| rate > 0.0));
}

/// A timelapse directory written directly: pages with segments whose keyframes are blank and
/// whose events carry noise ([`segment`]), so their sizes are what a test asks.
struct Synthetic(TempDir);

impl Synthetic {
    fn new() -> Self {
        let synthetic = Self(tempdir().unwrap());
        synthetic.manifest(0);
        synthetic
    }

    fn path(&self) -> &Path {
        self.0.path()
    }

    /// Write the manifest's `version`th edition. It ends after every segment, so the
    /// uploader never cuts one: they aren't real segments.
    fn manifest(&self, version: u64) {
        self.ending_at(1 << 40 | version);
    }

    /// Write a manifest ending at `end_ms`: the uploader publishes nothing after it.
    fn ending_at(&self, end_ms: u64) {
        let manifest = Manifest {
            format: manifest::FORMAT,
            palette: vec![[0; 4]],
            start_ms: 0,
            end_ms,
            tiles: TileBounds {
                x: [0, 2047],
                y: [0, 2047],
            },
            activity: Activity {
                bucket_ms: 60_000,
                counts: Vec::new(),
            },
            unwatched: Vec::new(),
            journal_offset: end_ms + 1,
            source: None,
        };
        fs::write(
            self.path().join(MANIFEST),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
    }

    /// Give `page` a segment per entry of `lens`, each of one event of that many samples,
    /// filled from `seed`.
    fn page(&self, page: PageId, lens: &[usize], seed: &str) {
        let events: Vec<Vec<usize>> = lens.iter().map(|&len| vec![len]).collect();
        self.page_events(page, &events, seed);
    }

    /// Give `page` a segment per entry of `events`, each with an event per entry of that, of
    /// that many samples, filled from `seed`. Segment `n` runs from `1000 n` to `1000 n + 999`.
    fn page_events(&self, page: PageId, events: &[Vec<usize>], seed: &str) {
        let segments = (0..events.len() as u64)
            .map(|n| [n * 1000, n * 1000 + 999])
            .collect();
        self.write(
            &index_path(page),
            &serde_json::to_vec(&PageIndex { segments }).unwrap(),
        );
        for (n, events) in events.iter().enumerate() {
            self.segment(page, n, events, seed);
        }
    }

    /// Write segment `n` of `page`, as [`Synthetic::page_events`] does.
    fn segment(&self, page: PageId, n: usize, events: &[usize], seed: &str) {
        let bytes = segment(
            page,
            n as u64 * 1000,
            events,
            &format!("{seed} {page:?} {n}"),
        );
        self.write(&segment_path(page, n), &bytes);
    }

    fn write(&self, key: &str, bytes: &[u8]) {
        let path = self.path().join(key);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
}

/// A segment of `page`, as the encoder writes one: a blank keyframe at `start_ms`, then an
/// event per entry of `events` rewriting that many samples with noise from `seed` and its
/// number, a millisecond apart. A segment with more events is this one with events added, as
/// the encoder appends them.
fn segment(page: PageId, start_ms: u64, events: &[usize], seed: &str) -> Vec<u8> {
    static HEADS: std::sync::OnceLock<[Vec<u8>; 2]> = std::sync::OnceLock::new();
    let heads = HEADS.get_or_init(|| {
        [1, 4].map(|sample| {
            let blank = SegmentWriter::new(0, &vec![0; PAGE_SAMPLES * sample], &[[0; 4]]);
            let bytes = blank.unwrap().encode().unwrap();
            bytes[..wpa_codec::head_len(&bytes).unwrap()].to_vec()
        })
    });
    let sample = wpa_pyramid::sample_bytes(page.level);
    let mut payload = Vec::new();
    let varint = |mut value: u64, out: &mut Vec<u8>| {
        while value >= 0x80 {
            out.push(value as u8 | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    };
    varint(start_ms, &mut payload);
    varint(events.len() as u64, &mut payload);
    for (i, &len) in events.iter().enumerate() {
        // A millisecond on, one run of `len` samples from the page's start.
        for value in [1, 1, 0, len as u64] {
            varint(value, &mut payload);
        }
        payload.extend(noise(&format!("{seed} {i}"), len * sample));
    }
    let mut bytes = heads[usize::from(sample == 4)].clone();
    bytes.extend(zstd::bulk::compress(&payload, 1).unwrap());
    // As the encoder compresses it.
    Split::new(&bytes).unwrap().in_one_frame().unwrap()
}

/// `len` bytes no compressor shrinks, from `seed`.
fn noise(seed: &str, len: usize) -> Vec<u8> {
    let mut bytes = vec![0; len];
    blake3::Hasher::new()
        .update(seed.as_bytes())
        .finalize_xof()
        .fill(&mut bytes);
    bytes
}

/// Pages of level 0 spread over several chunks.
fn spread(count: u16) -> Vec<PageId> {
    (0..count)
        .map(|i| PageId::new(0, i % 75 * 4, i / 75 * 5))
        .collect()
}

#[test]
fn indexes_precede_pages_and_world_pages_come_first() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let pages = [TOP, 4, 0].map(|level| PageId::new(level, 0, 0));
    for page in pages {
        dir.page(page, &[700], "level");
    }
    dir.write("trends/day/2026-06-01/0/0/0.bin", &[1, 2]);
    Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .upload()
        .unwrap();
    let manifest = mock.manifest("").unwrap();
    let indexes = pages.map(|page| manifest.chunk(page).unwrap());
    let copies = segments(&mock);
    let data = pages.map(|page| copies[&(page, 0)].at);
    assert_eq!(indexes[0].offset, 0);
    assert!(
        indexes
            .into_iter()
            .chain(manifest.trends.values().copied())
            .chain(data)
            .is_sorted()
    );
    assert_eq!(
        published(&mock, "", dir.path()),
        as_published(local_files(dir.path()), TOP)
    );
}

/// Every pack in the bucket holds at most `max` bytes.
fn assert_capped(mock: &MockBucket, max: u64) {
    for (key, size) in mock.sizes("") {
        if key.contains("packs/") {
            assert!(size <= max, "{key}: {size} bytes");
        }
    }
}

/// The packs the upload after manifest `before` wrote to the destination at `prefix`, now
/// its manifest is up.
fn new_packs(mock: &MockBucket, prefix: &str, before: u64) -> Vec<pack::Pack> {
    let manifest = mock.manifest(prefix).unwrap();
    let new: Vec<pack::Pack> = manifest
        .packs
        .into_iter()
        .filter(|pack| pack.pack > before)
        .collect();
    assert_eq!(
        Some(manifest.upload),
        new.last().map(|pack| pack.pack),
        "packs and manifests share their numbers"
    );
    new
}

/// Criterion: thousands of changed files across many pages and chunks cost a PUT per pack,
/// each pack as full as the limit allows, and one PUT for the manifest: no multipart upload,
/// and never a listing.
#[test]
fn thousands_of_changed_files_cost_a_put_per_full_pack_and_one_for_the_manifest() {
    const MAX: u64 = 1 << 20;
    // Comfortably more than the largest segment or index chunk.
    const LARGEST: u64 = 16 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let pages = spread(3000);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    for &page in &pages {
        dir.page(page, &[2000, 1500], "first");
    }
    dir.write("trends/day/2026-06-01/0/0/0.bin", &noise("trends", 120));
    dir.write(INDEX, b"{}");

    // A PUT per pack, every pack but the last full, then the manifest's.
    let check = |before: u64, bytes: u64, requests: &[(Op, String)]| {
        let new = new_packs(&mock, "", before);
        let mut expected: Vec<(Op, String)> = new
            .iter()
            .map(|pack| (Op::Put, format!("packs/{}.pack", pack.pack)))
            .collect();
        expected.push((Op::Put, "manifest.json".to_owned()));
        assert_eq!(writes(requests), expected);
        assert!(requests.iter().all(|(op, _)| *op != Op::List));
        assert_eq!(new.iter().map(|pack| pack.size).sum::<u64>(), bytes);
        let (last, full) = new.split_last().unwrap();
        assert!(last.size <= MAX);
        assert!(
            full.iter()
                .all(|pack| MAX - LARGEST < pack.size && pack.size <= MAX),
            "{new:?}"
        );
        new.len()
    };
    let sent = uploader.upload().unwrap();
    assert_eq!(sent.files, pages.len() * 2 + 2);
    let packs = check(0, sent.bytes, &mock.take_requests());
    assert!(packs > 5, "{} bytes in {packs} packs", sent.bytes);
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));

    // Change one segment of two pages in three, and start a segment on every third.
    for (i, &page) in pages.iter().enumerate() {
        match i % 3 {
            0 => dir.page(page, &[2000, 1500, 900], "first"),
            _ => dir.segment(page, 1, &[1700], "again"),
        }
    }
    dir.manifest(5_000);
    let before = mock.manifest("").unwrap().upload;
    let sent = uploader.upload().unwrap();
    // A third gained a segment, the rest changed one; rewriting the same bytes sends none.
    assert_eq!(sent.files, pages.len());
    check(before, sent.bytes, &mock.take_requests());
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
    assert_capped(&mock, MAX);
}

/// The bytes at `at` among the bucket's `objects`.
fn bytes_at(objects: &BTreeMap<String, Vec<u8>>, at: Location) -> &[u8] {
    let pack = &objects[&format!("packs/{}.pack", at.pack)];
    &pack[at.offset as usize..at.range().end as usize]
}

/// Every segment the root destination's manifest names, by page and number.
fn segments(mock: &MockBucket) -> BTreeMap<(PageId, usize), PackedSegment> {
    let (manifest, objects) = (mock.manifest("").unwrap(), mock.objects());
    let mut segments = BTreeMap::new();
    for (key, &at) in &manifest.chunks {
        let id = ChunkId::parse(key).unwrap();
        let chunk: Chunk = decode_chunk(bytes_at(&objects, at)).unwrap();
        for page in chunk.pages {
            let id = PageId::new(id.level, page.x, page.y);
            segments.extend(
                page.segments
                    .into_iter()
                    .enumerate()
                    .map(|(n, s)| ((id, n), s)),
            );
        }
    }
    segments
}

/// Whether `copy`, a segment of `page` joined from its parts, plays as the encoder's `file`
/// after every event, `file`'s keyframe made lossy as a mip's goes up.
fn plays_as(page: PageId, copy: &[u8], file: &[u8]) -> bool {
    let file = match page.level {
        0 => file.to_vec(),
        _ => wpa_codec::with_lossy_keyframe(file).unwrap(),
    };
    let palette = [[0; 4]];
    let (mut copy, mut file) = (
        Decoder::new(copy, &palette).unwrap(),
        Decoder::new(&file, &palette).unwrap(),
    );
    let events = file.event_times().len();
    copy.event_times().eq(file.event_times())
        && (0..=events).all(|count| {
            copy.seek_events(count);
            file.seek_events(count);
            copy.state() == file.state()
        })
}

/// Criteria: once a page's open segment is up, an upload that only finds events added to it
/// sends a frame of those events and nothing of its keyframe, a mip's included, even after the
/// encoder re-encodes that keyframe lossy as it closes the segment. The pack holds exactly the
/// frames and the chunks naming them, then the manifest goes up. Joined from its parts in
/// their packs, each segment plays as the encoder's file after every event.
#[test]
fn an_upload_of_events_added_to_open_segments_sends_only_their_frames() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let mut pages = spread(40);
    pages.extend((0..4).map(|i| PageId::new(1, i * 3, 2)));
    let closing = *pages.last().unwrap();
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    let mut open = vec![300, 200];
    for &page in &pages {
        dir.page_events(page, &[vec![500], open.clone()], "open");
    }
    uploader.upload().unwrap();
    mock.take_requests();

    for (upload, added) in [(1, 150), (2, 90)] {
        let before = segments(&mock);
        open.push(added);
        for &page in &pages {
            dir.segment(page, 1, &open, "open");
        }
        if upload == 2 {
            let path = dir.path().join(segment_path(closing, 1));
            let lossy = wpa_codec::with_lossy_keyframe(&fs::read(&path).unwrap()).unwrap();
            fs::write(&path, lossy).unwrap();
        }
        dir.manifest(upload);
        let sent = uploader.upload().unwrap();
        assert_eq!(
            writes(&mock.take_requests()),
            one_pack_then_the_manifest("", upload + 1)
        );
        assert_eq!(sent.files, pages.len());

        let (objects, after) = (mock.objects(), segments(&mock));
        let mut frames = 0;
        for &page in &pages {
            let (old, new) = (&before[&(page, 1)], &after[&(page, 1)]);
            assert_eq!(
                after[&(page, 0)],
                before[&(page, 0)],
                "a closed segment stays"
            );
            assert_eq!(new.at, old.at, "{page:?}: its keyframe stays where it is");
            assert_eq!(new.frames[..old.frames.len()], old.frames[..]);
            let [frame] = new.frames[old.frames.len()..] else {
                panic!("{page:?}: one frame added, not {:?}", new.frames);
            };
            let file = fs::read(dir.path().join(segment_path(page, 1))).unwrap();
            let expected = Split::new(&file).unwrap().frame(open.len() - 1, open.len());
            assert_eq!(bytes_at(&objects, frame), expected.unwrap(), "{page:?}");
            frames += frame.len;
            let copy: Vec<u8> = new
                .parts()
                .flat_map(|at| bytes_at(&objects, at).to_vec())
                .collect();
            assert!(plays_as(page, &copy, &file), "{page:?}");
        }
        let manifest = mock.manifest("").unwrap();
        let chunks: u64 = manifest
            .chunks
            .values()
            .filter(|at| at.pack == manifest.upload)
            .map(|at| at.len)
            .sum();
        assert_eq!(
            new_packs(&mock, "", upload)[0].live,
            frames + chunks,
            "only the frames and chunks are live, excluding any index padding"
        );
    }
    assert_eq!(
        published(&mock, "", dir.path()),
        as_published(local_files(dir.path()), TOP)
    );
}

/// Records written before segments went up in parts don't say what each copy holds. The next
/// upload reads each file still as it went up to learn it, sending nothing; a file changed
/// since goes up whole once. After that, added events go up as frames.
#[test]
fn records_from_before_frames_learn_what_each_copy_holds_without_sending_it() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let (still, changed) = (PageId::new(0, 1, 1), PageId::new(1, 2, 1));
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    for page in [still, changed] {
        dir.page_events(page, &[vec![300]], "old");
    }
    // Keeps the first pack live, so no merge moves what this test follows.
    dir.page(PageId::new(0, 9, 9), &[20_000], "filler");
    uploader.upload().unwrap();
    // The records as the uploader before frames wrote them.
    let state = fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with(".publish-")
        })
        .unwrap();
    for entry in fs::read_dir(state.join("chunks")).unwrap() {
        let path = entry.unwrap().path();
        let mut record: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(
            strip(&mut record, "published"),
            "the record says what the copy holds"
        );
        fs::write(&path, record.to_string()).unwrap();
    }
    dir.segment(changed, 0, &[300, 50], "old");
    dir.manifest(1);
    let sent = uploader.upload().unwrap();
    assert_eq!(sent.files, 1, "only the changed file, whole");
    let whole = segments(&mock)[&(changed, 0)].clone();
    assert_eq!((whole.at.pack, whole.frames.len()), (2, 0));

    for page in [still, changed] {
        dir.segment(page, 0, &[300, 50, 20], "old");
    }
    dir.manifest(2);
    let before = segments(&mock);
    uploader.upload().unwrap();
    let after = segments(&mock);
    for page in [still, changed] {
        let (old, new) = (&before[&(page, 0)], &after[&(page, 0)]);
        assert_eq!(new.at, old.at, "{page:?}");
        assert_eq!(new.frames.len(), 1, "{page:?}: a frame added");
    }
    assert_eq!(
        published(&mock, "", dir.path()),
        as_published(local_files(dir.path()), TOP)
    );
}

/// Remove every object member named `key` anywhere in `value`; whether there was one.
fn strip(value: &mut serde_json::Value, key: &str) -> bool {
    match value {
        serde_json::Value::Object(members) => {
            let removed = members.remove(key).is_some();
            members
                .values_mut()
                .fold(removed, |found, value| strip(value, key) | found)
        }
        serde_json::Value::Array(items) => items
            .iter_mut()
            .fold(false, |found, value| strip(value, key) | found),
        _ => false,
    }
}

/// A level-zero refill keeps its head in place. A mip refill reunites the whole segment.
#[test]
fn refills_keep_level_zero_heads_but_reunite_fragmented_mips() {
    const MAX: u64 = 64 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(0, 5, 5);
    let mip = PageId::new(4, 5, 5);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    // A new page each upload keeps every pack more than half live, so none merges and the
    // busy page's frames stay where each upload put them.
    let filler = |upload: u16| dir.page(PageId::new(0, 40 + upload, 40), &[40_000], "filler");
    let mut events = vec![400];
    dir.page_events(page, &[events.clone()], "busy");
    dir.page_events(mip, &[events.clone()], "busy");
    filler(0);
    uploader.upload().unwrap();
    let first = segments(&mock)[&(page, 0)].clone();
    let (mut most, mut refilled) = (0, false);
    for upload in 1..=12 {
        events.push(60);
        dir.segment(page, 0, &events, "busy");
        dir.segment(mip, 0, &events, "busy");
        filler(upload);
        dir.manifest(upload.into());
        uploader.upload().unwrap();
        let copies = segments(&mock);
        let copy = &copies[&(page, 0)];
        let coarse = &copies[&(mip, 0)];
        assert_eq!(coarse.parts().count(), 1 + usize::from(upload % 5));
        if upload == 5 {
            let file = fs::read(dir.path().join(segment_path(mip, 0))).unwrap();
            assert_eq!(
                bytes_at(&mock.objects(), coarse.at),
                wpa_codec::with_lossy_keyframe(&file).unwrap()
            );
        }
        most = most.max(copy.frames.len());
        if copy.at != first.at {
            assert_eq!(
                (copy.at.pack, copy.at.offset),
                (first.at.pack, first.at.offset)
            );
            assert!(copy.at.len < first.at.len, "only the head stays");
            if !refilled {
                assert_eq!(copy.frames.len(), 1, "every event in one frame");
            }
            refilled = true;
        }
        let objects = mock.objects();
        let bytes: Vec<u8> = copy
            .parts()
            .flat_map(|at| bytes_at(&objects, at).to_vec())
            .collect();
        let file = fs::read(dir.path().join(segment_path(page, 0))).unwrap();
        assert!(plays_as(page, &bytes, &file), "upload {upload}");
    }
    assert!(refilled, "the copy was refilled");
    assert!((2..=8).contains(&most), "{most} frames at most");
}

#[test]
fn merging_one_fragment_reunites_the_published_bytes_and_retires_the_old_parts() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(4, 0, 0);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(64 << 10);
    // Keep each pack above half full, then supersede just the first pack's filler.
    for cycle in 0..5 {
        dir.page_events(page, &[vec![100; cycle + 1]], "open");
        dir.page(PageId::new(0, cycle as u16, 0), &[40_000], "filler");
        uploader.upload().unwrap();
    }
    dir.page(PageId::new(0, 0, 0), &[41_000], "replacement");
    uploader.upload().unwrap();
    let before = mock.manifest("").unwrap();
    let old = segments(&mock)[&(page, 0)].clone();
    assert_eq!(old.parts().count(), 5);
    let objects = mock.objects();
    let bytes: Vec<_> = old
        .parts()
        .flat_map(|at| bytes_at(&objects, at).iter().copied())
        .collect();
    fs::remove_file(dir.path().join(segment_path(page, 0))).unwrap();
    assert_eq!(uploader.upload().unwrap().merged, 1);
    let after = mock.manifest("").unwrap();
    let copy = segments(&mock)[&(page, 0)].clone();
    assert!(copy.frames.is_empty());
    assert_eq!(bytes_at(&mock.objects(), copy.at), bytes);
    assert!(after.retired.iter().any(|r| r.pack == old.at.pack));
    for frame in old.frames {
        let live = |m: &PackedManifest| m.packs.iter().find(|p| p.pack == frame.pack).unwrap().live;
        let index = before.chunk(page).filter(|at| at.pack == frame.pack);
        assert_eq!(
            live(&before) - live(&after),
            frame.len + index.map_or(0, |at| at.len)
        );
    }
    assert_eq!(
        mock.unpack("", &before).unwrap(),
        mock.unpack("", &after).unwrap()
    );
    uploader.upload().unwrap();
    assert!(!mock.objects().contains_key(&pack::pack_key(old.at.pack)));
}

#[test]
fn an_oversized_mip_refills_just_its_events_when_they_fit() {
    const MAX: u64 = 33_683;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(TOP, 0, 0);
    // Keep the keyframe lossless at the top level and leave room beside it for
    // only the first event. All ten events fit together in a fresh pack.
    let mut rgba = vec![0; PAGE_SAMPLES * 4];
    let pixels = noise("busy keyframe", 32_000);
    rgba[..pixels.len()].copy_from_slice(&pixels);
    let mut head = SegmentWriter::new(0, &rgba, &[]).unwrap().encode().unwrap();
    head.truncate(wpa_codec::head_len(&head).unwrap());
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    let path = segment_path(page, 0);
    for cycle in 0..10 {
        dir.page_events(page, &[vec![256; cycle + 1]], "open");
        let bytes = fs::read(dir.path().join(&path)).unwrap();
        let events = &bytes[wpa_codec::head_len(&bytes).unwrap()..];
        dir.write(&path, &[head.as_slice(), events].concat());
        dir.page(PageId::new(0, cycle as u16, 0), &[20_000], "filler");
        uploader.upload().unwrap();
        if cycle == 8 {
            assert_eq!(segments(&mock)[&(page, 0)].parts().count(), 9);
        }
    }
    let copy = segments(&mock)[&(page, 0)].clone();
    assert_eq!(copy.at.pack, 1, "the original head stays in place");
    assert_eq!(copy.at.len, head.len() as u64);
    assert_eq!(copy.frames.len(), 1, "every event refilled as one frame");
    assert_capped(&mock, MAX);
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

#[test]
fn a_mip_larger_than_one_pack_survives_a_partial_merge_and_an_append() {
    const MAX: u64 = 16 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(4, 0, 0);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    for cycle in 0..5 {
        dir.page_events(page, &[vec![1_000; cycle + 1]], "open");
        dir.page(PageId::new(0, cycle as u16, 0), &[10_000], "filler");
        uploader.upload().unwrap();
    }
    let old = segments(&mock)[&(page, 0)].clone();
    assert_eq!(old.parts().count(), 5);
    assert!(old.parts().map(|at| at.len).sum::<u64>() > MAX);
    dir.page(PageId::new(0, 0, 0), &[11_000], "replacement");
    uploader.upload().unwrap();
    assert_eq!(uploader.upload().unwrap().merged, 1);
    let moved = segments(&mock)[&(page, 0)].clone();
    assert_ne!(old.at.pack, moved.at.pack);
    assert_eq!(moved.frames, old.frames);
    // Even the events alone exceed the cap at the refill threshold.
    for cycle in 5..10 {
        dir.segment(page, 0, &vec![1_000; cycle + 1], "open");
        dir.page(PageId::new(0, cycle as u16, 0), &[10_000], "filler");
        uploader.upload().unwrap();
    }
    assert_eq!(segments(&mock)[&(page, 0)].parts().count(), 10);

    // Merge nine consecutive frames while appending another. Each frame fits, but
    // the run needs three ranges.
    for x in 1..10 {
        dir.page(PageId::new(0, x, 0), &[11_000], "replacement");
    }
    uploader.upload().unwrap();
    dir.segment(page, 0, &[1_000; 11], "open");
    assert!(uploader.upload().unwrap().merged >= 9);
    assert_capped(&mock, MAX);
    assert_eq!(
        published(&mock, "", dir.path()),
        as_published(local_files(dir.path()), TOP)
    );
}

/// Criterion: when an upload merges the packs holding a segment's parts, it writes them back
/// to back as one range, and the segment plays as before.
#[test]
fn a_merge_writes_a_segment_in_parts_back_as_one_range() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let (open, other) = (PageId::new(0, 1, 1), PageId::new(0, 2, 1));
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    let mut events = vec![300];
    // The other page, sent again whole each upload, leaves the packs before mostly garbage.
    for upload in 0..3 {
        if upload > 0 {
            events.push(100);
        }
        dir.page_events(open, &[events.clone()], "open");
        dir.page(other, &[20_000], &format!("other {upload}"));
        dir.manifest(upload);
        uploader.upload().unwrap();
    }
    let manifest = mock.manifest("").unwrap();
    let merged: Vec<u64> = manifest
        .retired
        .iter()
        .filter(|retired| retired.upload == manifest.upload)
        .map(|retired| retired.pack)
        .collect();
    assert_eq!(merged, [1, 2], "the last upload merged the packs before it");
    let copy = &segments(&mock)[&(open, 0)];
    assert_eq!(copy.frames, [], "one range");
    let objects = mock.objects();
    let file = fs::read(dir.path().join(segment_path(open, 0))).unwrap();
    assert!(plays_as(open, bytes_at(&objects, copy.at), &file));
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

/// A delete that fails never fails an upload: the manifest goes up first and the upload
/// succeeds, sending each pack once, and the pack waits in the state until the next upload
/// deletes it.
#[test]
fn a_failed_delete_waits_for_the_next_upload_and_never_fails_one() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let (open, other) = (PageId::new(0, 1, 1), PageId::new(0, 2, 1));
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    let mut events = vec![300];
    // As in the merge test: the third upload merges packs 1 and 2, the fourth expires them.
    for upload in 0..4 {
        if upload > 0 {
            events.push(100);
        }
        dir.page_events(open, &[events.clone()], "open");
        dir.page(other, &[20_000], &format!("other {upload}"));
        dir.manifest(upload);
        mock.refuse_deletes(upload == 3);
        mock.take_requests();
        uploader.upload().unwrap();
    }
    let requests = mock.take_requests();
    assert_eq!(writes(&requests), one_pack_then_the_manifest("", 4));
    let manifest = mock.manifest("").unwrap();
    assert!(manifest.retired.iter().all(|retired| retired.pack > 2));
    let packs = mock.sizes("packs/");
    assert!(packs.contains_key("packs/1.pack") && packs.contains_key("packs/2.pack"));

    mock.refuse_deletes(false);
    uploader.upload().unwrap();
    let deleted: Vec<String> = mock
        .take_requests()
        .into_iter()
        .filter(|(op, _)| *op == Op::Delete)
        .map(|(_, key)| key)
        .collect();
    assert!(deleted.contains(&"packs/1.pack".to_owned()), "{deleted:?}");
    let packs = mock.sizes("packs/");
    assert!(!packs.contains_key("packs/1.pack") && !packs.contains_key("packs/2.pack"));
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

/// `page`'s samples at `at` in a timelapse's `files`, as a reader seeking by time plays them:
/// the last segment starting at or before it.
fn state_at(files: &BTreeMap<String, Vec<u8>>, page: PageId, at: u64) -> Vec<u8> {
    let index: PageIndex = serde_json::from_slice(&files[&index_path(page)]).unwrap();
    let n = index.segment_at(at).expect("a segment by then");
    let mut decoder = Decoder::new(&files[&segment_path(page, n)], &[[0; 4]]).unwrap();
    decoder.seek(at);
    decoder.state().to_vec()
}

/// Criterion: a closed mip segment the next starts at the same time as, which playback never
/// reaches, drops out of the destination's index at the next upload, which frees its bytes;
/// the page plays back as before at every time. A directory that lost its records reads the
/// index back without it and goes on.
#[test]
fn a_segment_playback_never_reaches_drops_out_and_frees_its_bytes() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(1, 3, 3);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    let index = |segments: Vec<[u64; 2]>| {
        dir.write(
            &index_path(page),
            &serde_json::to_vec(&PageIndex { segments }).unwrap(),
        );
    };
    // A keyframe at 5 and nothing more, as the encoder left a state per child change.
    dir.write(
        &segment_path(page, 0),
        &segment(page, 5, &[], "unreachable"),
    );
    index(vec![[5, 5]]);
    uploader.upload().unwrap();
    assert_eq!(new_packs(&mock, "", 0).len(), 1);

    dir.write(
        &segment_path(page, 1),
        &segment(page, 5, &[300, 40], "next"),
    );
    index(vec![[5, 5], [5, 7]]);
    dir.manifest(1);
    uploader.upload().unwrap();
    let manifest = mock.manifest("").unwrap();
    assert_eq!(
        manifest.packs[0].live, 0,
        "the first pack named only it and its chunk"
    );
    let published = mock.unpack("", &manifest).unwrap();
    let local = as_published(local_files(dir.path()), TOP);
    let index: PageIndex = serde_json::from_slice(&published[&index_path(page)]).unwrap();
    assert_eq!(index.segments, [[5, 7]]);
    for at in [5, 6, 7, 1_000] {
        assert!(
            state_at(&published, page, at) == state_at(&local, page, at),
            "at {at}"
        );
    }

    for entry in fs::read_dir(dir.path()).unwrap() {
        let path = entry.unwrap().path();
        if path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(".publish-")
        {
            fs::remove_dir_all(path).unwrap();
        }
    }
    dir.write(
        &segment_path(page, 1),
        &segment(page, 5, &[300, 40, 20], "next"),
    );
    dir.manifest(2);
    let sent = uploader.upload().unwrap();
    assert_eq!(
        sent.files, 1,
        "the open segment, once, and not the one never shown"
    );
    let published = mock.unpack("", &mock.manifest("").unwrap()).unwrap();
    let index: PageIndex = serde_json::from_slice(&published[&index_path(page)]).unwrap();
    assert_eq!(index.segments.len(), 1);
    let local = as_published(local_files(dir.path()), TOP);
    for at in [5, 6, 7, 8, 1_000] {
        assert!(
            state_at(&published, page, at) == state_at(&local, page, at),
            "at {at}"
        );
    }
}

/// A segment starting after the archive's end, as a shard ahead of the others holds one,
/// waits, and goes up once the end passes it, though its page hasn't changed since.
#[test]
fn a_segment_after_the_end_goes_up_once_the_end_passes_it() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(0, 3, 3);
    // Segments from 0 to 999 and from 1000 to 1999.
    dir.page(page, &[300, 200], "waiting");
    dir.ending_at(999);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    uploader.upload().unwrap();
    let first = mock.unpack("", &mock.manifest("").unwrap()).unwrap();
    let index: PageIndex = serde_json::from_slice(&first[&index_path(page)]).unwrap();
    assert_eq!(index.segments, [[0, 999]], "the second waits");

    dir.manifest(1);
    uploader.upload().unwrap();
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

/// An encode a failure left installing part-way is finished before the publisher reads the
/// shard, so it publishes one generation of it: here, the end the pending manifest moved on.
#[test]
fn an_upload_finishes_a_shards_install_a_failure_left_part_way() {
    let harness = Harness::new();
    harness.capture(TileId::new(2, 3), 60_000, RED);
    let publisher = harness.publisher();
    publisher.encode(&mut Report::default()).unwrap();
    let shard = harness.shard.path();
    let mut manifest: Manifest =
        serde_json::from_slice(&fs::read(shard.join(MANIFEST)).unwrap()).unwrap();
    manifest.end_ms += 1_000;
    let staged = shard.join(format!("{MANIFEST}.encode-tmp"));
    fs::write(&staged, serde_json::to_vec(&manifest).unwrap()).unwrap();
    fs::write(shard.join(".encode-pending.json"), r#"["manifest.json"]"#).unwrap();

    let mut report = Report::default();
    publisher.upload(&mut report).unwrap();
    assert_eq!(report.end_ms, Some(61_000));
    assert_eq!(harness.mock.manifest("").unwrap().timelapse.end_ms, 61_000);
}

/// A segment playback never reaches is deleted from its directory once the segment after it
/// is up, though no upload ever sent it.
#[test]
fn a_segment_playback_never_reaches_is_pruned_once_the_next_is_up() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let page = PageId::new(1, 3, 3);
    // Both new at once: a keyframe at 5 and nothing more, then the page's state at 5 on.
    dir.write(
        &segment_path(page, 0),
        &segment(page, 5, &[], "unreachable"),
    );
    dir.write(&segment_path(page, 1), &segment(page, 5, &[300], "next"));
    dir.write(
        &index_path(page),
        &serde_json::to_vec(&PageIndex {
            segments: vec![[5, 5], [5, 6]],
        })
        .unwrap(),
    );
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    uploader.upload().unwrap();
    assert_eq!(uploader.prune_segments().unwrap(), 1);
    assert!(!dir.path().join(segment_path(page, 0)).exists());
    assert!(
        dir.path().join(segment_path(page, 1)).exists(),
        "the page's last"
    );
}

/// A trend file gone from its period while the rest stay as they were, as when deleting an
/// expired hour stops part-way, goes from the period's chunk.
#[test]
fn a_trend_file_gone_from_a_period_goes_from_its_chunk() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let hour = "trends/hour/2026-12-10T14";
    dir.write(&format!("{hour}/0/0/0.bin"), &noise("kept", 64));
    dir.write(&format!("{hour}/0/0/1.bin"), &noise("gone", 64));
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    uploader.upload().unwrap();

    fs::remove_file(dir.path().join(format!("{hour}/0/0/1.bin"))).unwrap();
    uploader.upload().unwrap();
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

#[test]
fn spilling_trend_indexes_leaves_an_unchanged_upload_idle() {
    // Include 30 small indexes at 1 KiB and a first index too large to share
    // the 280-byte data pack with 80 + 30 blocks.
    let mock = MockBucket::new();
    let fixtures: &[&[u8]] = &[&[1; 30], &[80, 30], &[6, 48, 4, 17], &[40; 7]];
    for (case, &periods) in fixtures.iter().enumerate() {
        let dir = Synthetic::new();
        for (day, &blocks) in (1..).zip(periods) {
            for block in 0..blocks {
                dir.write(
                    &format!("trends/day/2026-06-{day:02}/0/0/{block}.bin"),
                    &[block],
                );
            }
        }
        let expected = local_files(dir.path());
        for max in [256, 280, 320, 384, 512, 768, 1024] {
            let prefix = format!("{case}/{max}/");
            let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
                .unwrap()
                .under(&prefix)
                .pack_size(max);
            let first = uploader.upload().unwrap();
            if max == 1024 && periods.len() == 30 {
                assert_eq!(first.packs, 2, "leading indexes share the data pack");
            }
            mock.take_requests();
            for attempt in 1..=2 {
                let idle = uploader.upload().unwrap();
                assert_eq!(idle.packs, 0, "{max} bytes, {periods:?}, attempt {attempt}");
                assert_eq!(
                    writes(&mock.take_requests()),
                    [],
                    "{max} bytes, {periods:?}"
                );
            }
            let manifest = mock.manifest(&prefix).unwrap();
            assert!(manifest.packs.iter().all(|pack| pack.size <= max));
            assert_eq!(published(&mock, &prefix, dir.path()), expected);
        }
    }
}

/// Uploads that change only the trends, as while a shard holds the archive's end still, merge
/// as any other: the trend files and chunks they replace stay a bounded share of the packs.
#[test]
fn uploads_of_trends_alone_keep_their_garbage_bounded() {
    const MAX: u64 = 64 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    for n in 0..20 {
        let block = noise(&format!("day {n}"), 8 << 10);
        dir.write("trends/day/2026-12-10/0/0/0.bin", &block);
        uploader.upload().unwrap();
    }
    let manifest = mock.manifest("").unwrap();
    let size: u64 = manifest.packs.iter().map(|pack| pack.size).sum();
    let live: u64 = manifest.packs.iter().map(|pack| pack.live).sum();
    assert!(
        size <= 2 * live + MAX,
        "{size} bytes of packs for {live} live"
    );
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
}

/// Replacing the sole file in a pack leaves it readable for one more publication.
#[test]
fn reuse_keeps_a_retired_pack_for_readers_of_the_previous_manifest() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .reuse_packs();
    let publish = |bytes: &[u8]| {
        dir.write("trends/day/2026-12-10/0/0/0.bin", bytes);
        uploader.upload().unwrap();
        mock.manifest("").unwrap()
    };
    let first = publish(&[1]);
    let original = local_files(dir.path());
    let key = pack::pack_key(first.packs[0].pack);
    let second = publish(&[2, 3]);
    let updated = local_files(dir.path());
    assert_eq!(mock.unpack("", &first).unwrap(), original);

    publish(&[4, 5, 6]);
    assert!(!mock.sizes("").contains_key(&key));
    assert_eq!(mock.unpack("", &second).unwrap(), updated);
}

/// A pack larger than the limit, as an older publisher wrote, is rewritten into packs within
/// it by the next upload with new history.
#[test]
fn a_pack_over_the_limit_is_rewritten_within_it() {
    const MAX: u64 = 64 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    for &page in &spread(200) {
        dir.page(page, &[1500, 900], "large");
    }
    let uploader = || Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    uploader().upload().unwrap();
    let large = mock.manifest("").unwrap();
    assert!(large.packs[0].size > 4 * MAX, "{:?}", large.packs);
    let before = local_files(dir.path());

    dir.segment(spread(1)[0], 1, &[7], "changed");
    dir.manifest(1);
    uploader().pack_size(MAX).upload().unwrap();
    let manifest = mock.manifest("").unwrap();
    assert!(manifest.packs.iter().all(|pack| pack.size <= MAX));
    assert_eq!(manifest.retired[0].pack, large.packs[0].pack);
    assert_eq!(published(&mock, "", dir.path()), local_files(dir.path()));
    assert_eq!(
        mock.unpack("", &large).unwrap(),
        before,
        "the last manifest still reads"
    );
}

/// An upload that fails part-way leaves the bucket's manifest as it was, naming only what is
/// there, and the next upload finishes the job.
#[test]
fn an_interrupted_upload_leaves_the_last_manifest_whole_and_the_next_finishes() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    harness.capture(TileId::new(2, 9), 60_000, RED);
    publisher.publish().unwrap();
    harness.mock.take_requests();
    let first = harness.published("");

    harness.capture(TileId::new(300, 9), 70_000, BLUE);
    harness.mock.accept_writes(Some(1));
    let error = publisher.publish().unwrap_err();
    assert!(format!("{error:#}").contains("uploading"), "{error:#}");
    assert_eq!(
        writes(&harness.mock.take_requests()),
        [(Op::Put, "packs/2.pack".to_owned())]
    );
    let manifest = harness.mock.manifest("").unwrap();
    assert_eq!(
        (manifest.upload, harness.mock.unpack("", &manifest).unwrap()),
        (1, first)
    );

    harness.mock.accept_writes(None);
    publisher.publish().unwrap();
    assert_eq!(
        writes(&harness.mock.take_requests()),
        one_pack_then_the_manifest("", 2)
    );
    assert_eq!(harness.published(""), harness.as_published(TOP));
}

/// Segments deleted locally once uploaded stay published, and their records stay too: a
/// later upload names them without sending them. A directory that lost its records reads them
/// back from the bucket and only sends its own files again.
#[test]
fn pruned_segments_stay_published_and_a_lost_record_is_read_back() {
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let pages = spread(40);
    for &page in &pages {
        dir.page(page, &[300, 200, 100], "first");
    }
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone()).unwrap();
    let upload = || {
        let sent = uploader.upload().unwrap();
        (sent, uploader.prune_segments().unwrap())
    };
    let all = local_files(dir.path());
    let (_, pruned) = upload();
    assert_eq!(pruned, pages.len() * 2, "all but each page's last");
    assert!(!dir.path().join(segment_path(pages[0], 0)).exists());
    assert!(dir.path().join(segment_path(pages[0], 2)).exists());
    // Rewriting the pruned segments as they were sends nothing; only the new one goes up.
    dir.page(pages[1], &[300, 200, 100, 50], "first");
    dir.segment(pages[1], 3, &[7], "changed");
    mock.take_requests();

    let (sent, _) = upload();
    assert_eq!(sent.files, 1, "{sent:?}");
    let mut expected = all.clone();
    expected.extend(local_files(dir.path()));
    assert_eq!(published(&mock, "", dir.path()), expected);

    // Lose the records: the next upload reads the destination's index back.
    for entry in fs::read_dir(dir.path()).unwrap() {
        let path = entry.unwrap().path();
        if path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(".publish-")
        {
            fs::remove_dir_all(path).unwrap();
        }
    }
    mock.take_requests();
    let left = local_files(dir.path())
        .keys()
        .filter(|key| key.ends_with(".seg"))
        .count();
    let (sent, _) = upload();
    assert_eq!(sent.files, left, "only the files still here go up again");
    assert_eq!(published(&mock, "", dir.path()), expected);
}

/// Criterion: open mip segments below the top level go up with the very keyframe the encoder
/// gives a closed one (lossy, where that is smaller), so they decode to the same samples,
/// while the directories keep the lossless copy the next encode appends to; level 0 and the
/// top level go up as they are.
#[test]
fn open_mip_segments_go_up_lossy_and_the_encoder_keeps_appending_to_its_lossless_copy() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    let tile = TileId::new(2, 3);
    harness.capture(tile, 60_000, RED);
    publisher.encode(&mut Report::default()).unwrap();
    for round in 0..2 {
        publisher.upload(&mut Report::default()).unwrap();
        let local = harness.local_contents();
        publisher.upload(&mut Report::default()).unwrap();
        assert_eq!(
            harness.local_contents(),
            local,
            "the upload leaves the directories"
        );
        let published = harness.published("");
        let levels: BTreeSet<u8> = local.keys().filter_map(|key| level_of(key)).collect();
        assert_eq!(levels, (0..=TOP).collect(), "round {round}");
        for (key, bytes) in local.iter().filter(|(key, _)| key.ends_with(".seg")) {
            match level_of(key).unwrap() {
                0 | TOP => assert_eq!(&published[key], bytes, "{key}"),
                _ => assert_eq!(
                    published[key],
                    wpa_codec::with_lossy_keyframe(bytes).unwrap(),
                    "{key}: as the encoder closes it"
                ),
            }
        }
        // The next encode resumes every page's last segment from the directory.
        harness.capture(tile, 120_000, BLUE);
        publisher.encode(&mut Report::default()).unwrap();
    }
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
    assert!(harness.published("").contains_key(INDEX));
    assert_eq!(harness.published(""), harness.as_published(TOP));

    harness.capture(a, JUNE_10 + 9 * HOUR_MS, RED);
    harness.capture(d, JUNE_10 + 10 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.publish().unwrap();
    assert_eq!(harness.published(""), harness.as_published(TOP));
    // The periods whose blocks went into the second pack.
    let manifest = harness.mock.manifest("").unwrap();
    let remote = Remote::new(&*harness.mock.client, "");
    let mut sent = Vec::new();
    for (period, &at) in &manifest.trends {
        let chunk: TrendChunk = harness.mock.runtime.block_on(remote.chunk(at)).unwrap();
        if chunk.files.values().any(|at| at.pack == 2) {
            sent.push(period.as_str());
        }
    }
    // June 1's hours, day and week are done; June 10's 09:00 hour, day and week, the month
    // and the year gained a change.
    assert_eq!(
        sent,
        [
            "day/2026-06-10",
            "hour/2026-06-10T09",
            "month/2026-06",
            "week/2026-W24",
            "year/2026"
        ]
    );
    let index = read_trend_index(harness.timelapse.path()).unwrap().unwrap();
    let days: Vec<_> = index
        .periods(Grain::Day)
        .iter()
        .map(|day| (day.key.as_str(), day.changes))
        .collect();
    assert_eq!(days, [("2026-06-01", 1), ("2026-06-10", 1)]);
}

/// A shard whose trend rollup stopped part-way through installing publishes the rollup's
/// finished files, not a mix of its old and new ones.
#[test]
fn a_trend_rollup_left_part_way_publishes_finished() {
    let harness = Harness::new();
    let publisher = harness.publisher();
    let trends = |root: &Path| -> BTreeMap<String, Vec<u8>> {
        let mut files = local_files(root);
        files.retain(|key, _| key.starts_with("trends/"));
        files
    };
    let [a, b] = [(2, 3), (900, 1400)].map(|(x, y)| TileId::new(x, y));
    harness.capture(a, JUNE_1 + 10 * HOUR_MS, RED);
    harness.capture(a, JUNE_1 + 11 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.publish().unwrap();
    let before = trends(harness.shard.path());

    harness.capture(a, JUNE_10 + 9 * HOUR_MS, RED);
    // A first sighting, not a change, finishes the hour before it.
    harness.capture(b, JUNE_10 + 10 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.encode(&mut Report::default()).unwrap();
    let after = trends(harness.shard.path());
    // Put back all but the first file the rollup changed, each staged beside its old self.
    let changed: Vec<&String> = after
        .iter()
        .filter(|(path, bytes)| before.get(*path) != Some(*bytes))
        .map(|(path, _)| path)
        .collect();
    assert!(changed.len() > 1, "{changed:?}");
    let shard = harness.shard.path();
    for &path in &changed[1..] {
        fs::write(shard.join(format!("{path}.trends-tmp")), &after[path]).unwrap();
        match before.get(path) {
            Some(old) => fs::write(shard.join(path), old).unwrap(),
            None => fs::remove_file(shard.join(path)).unwrap(),
        }
    }
    fs::write(
        shard.join("trends/.pending"),
        serde_json::to_vec(&changed).unwrap(),
    )
    .unwrap();

    publisher.upload(&mut Report::default()).unwrap();
    for (path, bytes) in after.iter().filter(|(path, _)| path.ends_with(".bin")) {
        let summed = fs::read(harness.timelapse.path().join(path)).unwrap();
        assert_eq!(
            decode_rows(&summed).unwrap(),
            decode_rows(bytes).unwrap(),
            "{path}"
        );
    }
    let index = read_trend_index(harness.timelapse.path()).unwrap().unwrap();
    let days: Vec<_> = index
        .periods(Grain::Day)
        .iter()
        .map(|day| (day.key.as_str(), day.changes))
        .collect();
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
        name: "timelapse".to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    harness.capture(TileId::new(2, 3), 60_000, RED);

    let report = harness.publisher_to(directory.clone()).publish().unwrap();
    let client = directory.client().unwrap();
    let remote = Remote::new(&*client, "");
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let manifest = runtime.block_on(remote.manifest()).unwrap().unwrap();
    assert_eq!(
        runtime.block_on(unpack(&remote, &manifest)).unwrap(),
        harness.as_published(TOP)
    );
    assert!(local.path().join("timelapse/packs/1.pack").exists());

    let to_bucket = harness.publisher().publish().unwrap();
    assert_eq!(
        (to_bucket.files, to_bucket.bytes),
        (report.files, report.bytes),
        "the bucket gets every file"
    );
    assert_eq!(harness.published(""), harness.as_published(TOP));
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
        shards
            .flat_map(|shard| fs::read_dir(shard.unwrap().path()).unwrap())
            .count()
    };
    // Opened after the captures: the harness writes its journal directly.
    let store = BlobStore::open(harness.store.path()).unwrap();
    let encoded = || wpa_archive::encoded_offset(harness.shard.path()).unwrap();
    assert_eq!(encoded(), None, "nothing to free before the first encode");
    let publisher = harness.publisher();
    publisher.encode(&mut Report::default()).unwrap();
    let blue = tile_png(BLUE);
    let put = store.put(b, &blue, ETag("\"e\"".to_owned()), None);
    assert!(harness.mock.runtime.block_on(put).unwrap());

    let first = encoded().unwrap();
    assert_eq!(wpa_archive::free_encoded(&store, first).unwrap(), 2);
    assert_eq!(objects(), 1, "the capture after the encode stays");
    // The encoder reads only through the synced end of the journal.
    store.sync().unwrap();
    publisher.encode(&mut Report::default()).unwrap();
    assert!(encoded().unwrap() > first);
    assert_eq!(
        wpa_archive::free_encoded(&store, encoded().unwrap()).unwrap(),
        1
    );
    assert_eq!(objects(), 0);
    publisher.upload(&mut Report::default()).unwrap();
    assert_eq!(harness.published(""), harness.as_published(TOP));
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
    let journal = |harness: &Harness| {
        fs::metadata(harness.store.path().join("revisions.jsonl"))
            .unwrap()
            .len()
    };
    let segments = || {
        fs::read_dir(freed.store.path().join("activity/hours"))
            .unwrap()
            .count() as u64
    };
    // Encodes only: the shard's directory, up to level 6, is what freeing could change.
    let publisher = |harness: &Harness| harness.publisher();
    let mut journal_lens = Vec::new();
    for cycle in 0..CYCLES {
        let at = JUNE_1 + cycle * STEP_HOURS * HOUR_MS;
        for harness in [&freed, &kept] {
            for (i, &tile) in (0..).zip(&tiles) {
                harness.capture(
                    tile,
                    at + i * HOUR_MS,
                    if (cycle + i) % 2 == 0 { RED } else { BLUE },
                );
            }
            harness.watch(JUNE_1, at + 2 * HOUR_MS);
            harness.sync_counts();
        }
        // Opened after the captures: the harness writes its journal directly.
        let store = BlobStore::open(freed.store.path()).unwrap();
        publisher(&freed).encode(&mut Report::default()).unwrap();
        let encoded = wpa_archive::encoded_offset(freed.shard.path())
            .unwrap()
            .unwrap();
        wpa_archive::free_encoded(&store, encoded).unwrap();
        assert_eq!(
            store.object_count(),
            0,
            "cycle {cycle}: every capture is encoded"
        );
        drop(store);
        publisher(&kept).encode(&mut Report::default()).unwrap();
        journal_lens.push(journal(&freed));
    }

    // It stops growing: the trim header's offset gains digits, nothing else does.
    let (early, late) = journal_lens.split_at(journal_lens.len() / 2);
    let peak = early.iter().max().unwrap() * 11 / 10;
    assert!(late.iter().all(|&len| len <= peak), "{journal_lens:?}");
    assert!(
        journal(&freed) * 2 < journal(&kept),
        "{} of {} bytes",
        journal(&freed),
        journal(&kept)
    );
    assert!(
        wpa_store::journal_span(freed.store.path())
            .unwrap()
            .unwrap()
            .start
            > 0
    );
    let retained_steps = u64::from(RETAIN_HOURS).div_ceil(STEP_HOURS);
    assert!(
        segments() <= retained_steps + 1 && segments() < CYCLES,
        "{} segments",
        segments()
    );
    assert_eq!(
        local_files(freed.shard.path()),
        local_files(kept.shard.path())
    );
}

/// Criterion: uploads that each send every page's open segment again keep every pack within
/// the limit, the packs a manifest reads within about twice their live bytes, and the small
/// packs few, merging packs that aren't the newest along the way; a reader holding the
/// manifest before the last upload still reads everything it names.
#[test]
fn compaction_bounds_garbage_and_small_packs_and_keeps_the_last_manifest_readable() {
    const UPLOADS: usize = 60;
    const MAX: u64 = 64 << 10;
    let mock = MockBucket::new();
    let dir = Synthetic::new();
    let pages = spread(64);
    let uploader = Uploader::new(dir.path().to_owned(), mock.bucket.clone())
        .unwrap()
        .pack_size(MAX);
    let mut lens: Vec<Vec<usize>> = vec![vec![1000]; pages.len()];
    let mut previous: Option<(PackedManifest, BTreeMap<String, Vec<u8>>)> = None;
    let (mut most_packs, mut most_small, mut not_a_suffix) = (0, 0, false);
    for upload in 1..=UPLOADS {
        // Every page's open segment grows and goes up again; every eighth upload closes it.
        for (lens, &page) in lens.iter_mut().zip(&pages) {
            *lens.last_mut().unwrap() += 400;
            if upload % 8 == 0 {
                lens.push(500);
            }
            // The open segment's bytes change with its length; closed ones stay as they were.
            dir.page(page, lens, "compaction");
        }
        dir.manifest(upload as u64);
        uploader.upload().unwrap();
        mock.take_requests();

        let manifest = mock.manifest("").unwrap();
        let files = local_files(dir.path());
        assert_eq!(
            mock.unpack("", &manifest).unwrap(),
            files,
            "upload {upload}"
        );
        let before = previous.as_ref().map_or(0, |(manifest, _)| manifest.upload);
        if let Some((manifest, files)) = previous.take() {
            assert_eq!(
                mock.unpack("", &manifest).unwrap(),
                files,
                "the manifest before upload {upload}"
            );
        }
        let live: u64 = manifest.packs.iter().map(|pack| pack.live).sum();
        let named: u64 = manifest.packs.iter().map(|pack| pack.size).sum();
        // What the bucket stores: the packs named, and those retired but kept for readers.
        let sizes = mock.sizes("packs/");
        let kept: BTreeSet<String> = manifest
            .packs
            .iter()
            .map(|pack| pack.pack)
            .chain(manifest.retired.iter().map(|retired| retired.pack))
            .map(|pack| format!("packs/{pack}.pack"))
            .collect();
        assert_eq!(
            sizes.keys().cloned().collect::<BTreeSet<_>>(),
            kept,
            "upload {upload}: old packs age out"
        );
        assert!(
            named <= 2 * live,
            "upload {upload}: {named} bytes named for {live} live"
        );
        // The packs this upload merged stay one more upload for readers of the last manifest:
        // at most one more copy of the live bytes.
        let stored: u64 = sizes.values().sum();
        assert!(
            stored <= 3 * live,
            "upload {upload}: {stored} bytes stored for {live} live"
        );
        assert!(
            sizes.values().all(|&size| size <= MAX),
            "upload {upload}: {sizes:?}"
        );
        // Packs the last upload superseded are garbage the next rewrites, not small packs.
        let small = manifest
            .packs
            .iter()
            .filter(|pack| pack.size < MAX / 2)
            .count();
        most_small = most_small.max(small);
        most_packs = most_packs.max(manifest.packs.len());
        // A pack merged while a newer one stays: the merge isn't a suffix of the packs.
        let merged = manifest
            .retired
            .iter()
            .filter(|retired| retired.upload == manifest.upload);
        let newest_kept = manifest
            .packs
            .iter()
            .map(|pack| pack.pack)
            .filter(|&pack| pack <= before)
            .max();
        not_a_suffix |= merged
            .into_iter()
            .any(|retired| newest_kept.is_some_and(|kept| kept > retired.pack));
        previous = Some((manifest, files));
    }
    assert!(
        most_packs > 10,
        "{most_packs} packs at most: the test fills several"
    );
    assert!(most_small <= 6, "{most_small} small packs at most");
    assert!(not_a_suffix, "some merge kept a newer pack");

    // With nothing new, a merge the last upload left due goes, then the manifest that stops
    // keeping what it retired, and then uploads stop writing.
    mock.take_requests();
    let idle: Vec<usize> = (0..3)
        .map(|_| {
            uploader.upload().unwrap();
            writes(&mock.take_requests()).len()
        })
        .collect();
    assert_eq!(
        idle.last(),
        Some(&0),
        "writes of each idle upload: {idle:?}"
    );
}
