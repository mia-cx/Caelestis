//! The publisher against a real S3 server in-process ([`MockBucket`]), counting every request
//! the bucket serves. Timelapse directories come from the real encoder, or are written
//! directly where only their files matter to the uploader.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use tempfile::{TempDir, tempdir};
use wpa_activity::{CountStore, RETAIN_HOURS, read_trend_index};
use wpa_codec::manifest::{
    self, Activity, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::pack::{self, PackedManifest, TrendChunk};
use wpa_codec::trends::{Grain, INDEX};
use wpa_contracts::{ETag, TileId, TileStore};
use wpa_publish::mock::{MockBucket, Op};
use wpa_publish::{Bucket, Migration, Publisher, Remote, Report, unpack};
use wpa_pyramid::{PageId, SHARD_LEVEL, TOP};
use wpa_store::BlobStore;

const TILE: u32 = 1000;

/// A bucket, an archive store and a timelapse directory.
struct Harness {
    mock: MockBucket,
    store: TempDir,
    timelapse: TempDir,
}

impl Harness {
    fn new() -> Self {
        Self {
            mock: MockBucket::new(),
            store: tempdir().unwrap(),
            timelapse: tempdir().unwrap(),
        }
    }

    fn publisher(&self) -> Publisher {
        Publisher::new(
            self.store.path().to_owned(),
            self.timelapse.path().to_owned(),
            self.mock.bucket.clone(),
        )
        .unwrap()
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

    /// The pages and trend files a viewer reads.
    fn local_contents(&self) -> BTreeMap<String, Vec<u8>> {
        local_files(self.timelapse.path())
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

/// A timelapse directory written directly: pages with segments of arbitrary bytes, which the
/// uploader never decodes.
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

    fn manifest(&self, end_ms: u64) {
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

    /// Give `page` segments of `lens` bytes, filled from `seed`.
    fn page(&self, page: PageId, lens: &[usize], seed: &str) {
        let segments = (0..lens.len() as u64)
            .map(|n| [n * 1000, n * 1000 + 999])
            .collect();
        self.write(
            &index_path(page),
            &serde_json::to_vec(&PageIndex { segments }).unwrap(),
        );
        for (n, &len) in lens.iter().enumerate() {
            self.write(
                &segment_path(page, n),
                &noise(&format!("{seed} {page:?} {n}"), len),
            );
        }
    }

    fn write(&self, key: &str, bytes: &[u8]) {
        let path = self.path().join(key);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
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
/// each pack as full as the limit allows, and one PUT for the manifest per destination: no
/// multipart upload, and never a listing.
#[test]
fn thousands_of_changed_files_cost_a_put_per_full_pack_and_one_for_the_manifest() {
    const MAX: u64 = 1 << 20;
    // Comfortably more than the largest segment or index chunk.
    const LARGEST: u64 = 16 << 10;
    let mock = MockBucket::new();
    let shards = [Synthetic::new(), Synthetic::new()];
    let pages = spread(3000);
    let store = tempdir().unwrap();
    let publisher = |k: usize| {
        let dir = shards[k].path().to_owned();
        Publisher::new(store.path().to_owned(), dir, mock.bucket.clone())
            .unwrap()
            .for_shard(k as u32)
            .pack_size(MAX)
    };
    for (k, shard) in shards.iter().enumerate() {
        for &page in &pages {
            shard.page(page, &[2000, 1500], &format!("shard {k}"));
        }
        shard.write("trends/day/2026-06-01/0/0/0.bin", &noise("trends", 120));
        shard.write(INDEX, b"{}");
    }

    let upload = |k: usize| {
        let mut report = Report::default();
        publisher(k).upload(&mut report).unwrap();
        report
    };
    // A PUT per pack, every pack but the last full, then the manifest's.
    let check = |prefix: &str, before: u64, bytes: u64, requests: &[(Op, String)]| {
        let new = new_packs(&mock, prefix, before);
        let mut expected: Vec<(Op, String)> = new
            .iter()
            .map(|pack| (Op::Put, format!("{prefix}packs/{}.pack", pack.pack)))
            .collect();
        expected.push((Op::Put, format!("{prefix}manifest.json")));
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
    for (k, shard) in shards.iter().enumerate() {
        let report = upload(k);
        assert_eq!(report.files, pages.len() * 2 + 2);
        let requests = mock.take_requests();
        let prefix = format!("shards/{k}/");
        let packs = check(&prefix, 0, report.bytes, &requests);
        assert!(packs > 5, "{} bytes in {packs} packs", report.bytes);
        assert_eq!(
            published(&mock, &prefix, shard.path()),
            local_files(shard.path())
        );
    }

    // Change one segment of two pages in three, and start a segment on every third.
    for (k, shard) in shards.iter().enumerate() {
        for (i, &page) in pages.iter().enumerate() {
            match i % 3 {
                0 => shard.page(page, &[2000, 1500, 900], &format!("shard {k}")),
                _ => shard.write(
                    &segment_path(page, 1),
                    &noise(&format!("again {page:?}"), 1700),
                ),
            }
        }
        shard.manifest(5_000);
    }
    for (k, shard) in shards.iter().enumerate() {
        let prefix = format!("shards/{k}/");
        let before = mock.manifest(&prefix).unwrap().upload;
        let report = upload(k);
        // A third gained a segment, the rest changed one; rewriting the same bytes sends none.
        assert_eq!(report.files, pages.len(), "{prefix}");
        let requests = mock.take_requests();
        check(&prefix, before, report.bytes, &requests);
        assert_eq!(
            published(&mock, &prefix, shard.path()),
            local_files(shard.path())
        );
    }
    assert_capped(&mock, MAX);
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
    let store = tempdir().unwrap();
    let publisher = || {
        Publisher::new(
            store.path().to_owned(),
            dir.path().to_owned(),
            mock.bucket.clone(),
        )
        .unwrap()
    };
    publisher().upload(&mut Report::default()).unwrap();
    let large = mock.manifest("").unwrap();
    assert!(large.packs[0].size > 4 * MAX, "{:?}", large.packs);
    let before = local_files(dir.path());

    dir.write(&segment_path(spread(1)[0], 1), b"changed");
    dir.manifest(1);
    publisher()
        .pack_size(MAX)
        .upload(&mut Report::default())
        .unwrap();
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
    let store = tempdir().unwrap();
    let publisher = || {
        Publisher::new(
            store.path().to_owned(),
            dir.path().to_owned(),
            mock.bucket.clone(),
        )
        .unwrap()
        .freeing()
    };
    let all = local_files(dir.path());
    let mut report = Report::default();
    publisher().upload(&mut report).unwrap();
    assert_eq!(report.segments, pages.len() * 2, "all but each page's last");
    assert!(!dir.path().join(segment_path(pages[0], 0)).exists());
    assert!(dir.path().join(segment_path(pages[0], 2)).exists());
    // Rewriting the pruned segments as they were sends nothing; only the new one goes up.
    dir.page(pages[1], &[300, 200, 100, 50], "first");
    dir.write(&segment_path(pages[1], 3), b"changed");
    mock.take_requests();

    let mut report = Report::default();
    publisher().upload(&mut report).unwrap();
    assert_eq!(report.files, 1, "{report:?}");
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
    let mut report = Report::default();
    publisher().upload(&mut report).unwrap();
    let left = local_files(dir.path())
        .keys()
        .filter(|key| key.ends_with(".seg"))
        .count();
    assert_eq!(report.files, left, "only the files still here go up again");
    assert_eq!(published(&mock, "", dir.path()), expected);
}

/// A shard writes everything, its pages up to level 6 included, into its own destination
/// `shards/<k>/`.
#[test]
fn a_shard_publishes_everything_under_its_own_destination() {
    let harness = Harness::new();
    let publisher = harness.publisher().for_shard(1);
    let tile = TileId::new(900, 1400);
    harness.capture(tile, JUNE_1 + 10 * HOUR_MS, RED);
    harness.capture(tile, JUNE_1 + 11 * HOUR_MS, BLUE);
    harness.sync_counts();
    publisher.publish().unwrap();

    assert_eq!(
        writes(&harness.mock.take_requests()),
        one_pack_then_the_manifest("shards/1/", 1)
    );
    let keys: Vec<String> = harness.mock.objects().into_keys().collect();
    assert_eq!(keys, ["shards/1/manifest.json", "shards/1/packs/1.pack"]);
    let published = harness.published("shards/1/");
    let levels: BTreeSet<&str> = published
        .keys()
        .filter_map(|key| key.strip_prefix("pages/")?.split('/').next())
        .collect();
    assert_eq!(levels, ["0", "1", "2", "3", "4", "5", "6"].into());
    assert!(published.contains_key(INDEX));
    assert_eq!(published, harness.as_published(SHARD_LEVEL));
}

/// Whether a segment's keyframe is lossy: re-encoding keeps only a lossy one as it is.
fn lossy(segment: &[u8]) -> bool {
    wpa_codec::with_lossy_keyframe(segment).unwrap() == segment
}

/// Criterion: a shard's open mip segments below its top level go up with the very lossy
/// keyframe the encoder gives a closed one, so they decode to the same samples, while the
/// directory keeps the lossless copy the next encode appends to; level 0 and the top level go
/// up as they are.
#[test]
fn open_mip_segments_go_up_lossy_and_the_encoder_keeps_appending_to_its_lossless_copy() {
    let harness = Harness::new();
    let publisher = harness.publisher().for_shard(0);
    let tile = TileId::new(2, 3);
    harness.capture(tile, 60_000, RED);
    publisher.encode(&mut Report::default()).unwrap();
    for round in 0..2 {
        let local = harness.local_contents();
        publisher.upload(&mut Report::default()).unwrap();
        assert_eq!(
            harness.local_contents(),
            local,
            "the upload leaves the directory"
        );
        let published = harness.published("shards/0/");
        let levels: BTreeSet<u8> = local.keys().filter_map(|key| level_of(key)).collect();
        assert_eq!(levels, (0..=SHARD_LEVEL).collect(), "round {round}");
        for (key, bytes) in local.iter().filter(|(key, _)| key.ends_with(".seg")) {
            match level_of(key).unwrap() {
                0 | SHARD_LEVEL => assert_eq!(&published[key], bytes, "{key}"),
                _ => {
                    assert!(!lossy(bytes), "{key}: the encoder's copy stays lossless");
                    assert!(lossy(&published[key]), "{key}");
                    assert_eq!(
                        published[key],
                        wpa_codec::with_lossy_keyframe(bytes).unwrap(),
                        "{key}: as the encoder closes it"
                    );
                }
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
    // June 1's day and week are done; June 10's day and week, the month and the year gained
    // a change.
    assert_eq!(
        sent,
        [
            "day/2026-06-10",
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

    let into_directory = Publisher::new(
        harness.store.path().to_owned(),
        harness.timelapse.path().to_owned(),
        directory.clone(),
    )
    .unwrap();
    let report = into_directory.publish().unwrap();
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
    let encoded = || wpa_archive::encoded_offset(harness.timelapse.path()).unwrap();
    assert_eq!(encoded(), None, "nothing to free before the first encode");
    let publisher = harness.publisher();
    publisher.encode(&mut Report::default()).unwrap();
    let blue = tile_png(BLUE);
    let put = store.put(b, &blue, ETag("\"e\"".to_owned()), None);
    assert!(harness.mock.runtime.block_on(put).unwrap());

    let first = encoded().unwrap();
    assert_eq!(wpa_archive::free_encoded(&store, first).unwrap(), 2);
    assert_eq!(objects(), 1, "the capture after the encode stays");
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
    // As shard 0, to build the pyramid only to level 6: the levels above add time, not cases.
    let publisher = |harness: &Harness| harness.publisher().for_shard(0);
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
        let encoded = wpa_archive::encoded_offset(freed.timelapse.path())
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
    assert_eq!(freed.local_contents(), kept.local_contents());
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
    let store = tempdir().unwrap();
    let pages = spread(64);
    let uploader = Publisher::new(
        store.path().to_owned(),
        dir.path().to_owned(),
        mock.bucket.clone(),
    )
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
        uploader.upload(&mut Report::default()).unwrap();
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
}

/// Format-3 objects of a sharded bucket: `pages/…` at the root for every shard and the
/// merge, each destination's manifest and trends in its folder.
struct Format3 {
    /// Every object written, by key.
    objects: BTreeMap<String, Vec<u8>>,
}

impl Format3 {
    fn write(mock: &MockBucket, pages: &[PageId], prefixes: &[&str]) -> Self {
        let mut objects = BTreeMap::new();
        for (i, &page) in pages.iter().enumerate() {
            let count = 1 + i % 3;
            let segments = (0..count as u64)
                .map(|n| [n * 1000, n * 1000 + 500])
                .collect();
            objects.insert(
                index_path(page),
                serde_json::to_vec(&PageIndex { segments }).unwrap(),
            );
            for n in 0..count {
                objects.insert(
                    segment_path(page, n),
                    noise(&format!("{page:?} {n}"), 3000 + 1000 * n),
                );
            }
        }
        for prefix in prefixes {
            let manifest = Manifest {
                format: manifest::FORMAT,
                palette: vec![[0; 4], [1, 2, 3, 255]],
                start_ms: 0,
                end_ms: 2500,
                tiles: TileBounds {
                    x: [0, 2047],
                    y: [0, 2047],
                },
                activity: Activity {
                    bucket_ms: 60_000,
                    counts: vec![3],
                },
                unwatched: Vec::new(),
                journal_offset: 7,
                source: None,
            };
            objects.insert(
                format!("{prefix}{MANIFEST}"),
                serde_json::to_vec(&manifest).unwrap(),
            );
            for period in ["day/2026-06-01", "day/2026-06-02", "year/2026"] {
                for block in ["0/0/0.bin", "11/0/0.bin"] {
                    objects.insert(
                        format!("{prefix}trends/{period}/{block}"),
                        noise(&format!("{prefix}{period}{block}"), 24),
                    );
                }
            }
            objects.insert(
                format!("{prefix}{INDEX}"),
                format!("{{\"of\":\"{prefix}\"}}").into_bytes(),
            );
        }
        for (key, bytes) in &objects {
            mock.put(key, bytes.clone());
        }
        Self { objects }
    }

    /// The files a destination should unpack to: its pages, by `owns`, and its trends.
    fn files(&self, prefix: &str, owns: impl Fn(PageId) -> bool) -> BTreeMap<String, Vec<u8>> {
        let mut files = BTreeMap::new();
        for (key, bytes) in &self.objects {
            if let Some(page) = key.strip_prefix("pages/") {
                let parts: Vec<u16> = page
                    .split('/')
                    .take(3)
                    .map(|part| part.parse().unwrap())
                    .collect();
                if owns(PageId::new(parts[0] as u8, parts[2], parts[1])) {
                    files.insert(key.clone(), bytes.clone());
                }
            } else if let Some(trend) = key
                .strip_prefix(prefix)
                .filter(|key| key.starts_with("trends/"))
            {
                files.insert(trend.to_owned(), bytes.clone());
            }
        }
        files
    }
}

/// Criterion: a format-3 sharded bucket migrates into a format-4 destination per shard and the
/// root, every segment byte for byte; a migration interrupted part-way resumes without
/// reading again what it finished; the format-3 objects go only when asked; and a shard's
/// uploader then takes its destination over, the closed segments only the bucket had included.
#[test]
fn a_format_3_bucket_migrates_resumably_and_the_uploaders_take_over() {
    let mock = MockBucket::new();
    let tiles = [
        (5, 5),
        (6, 5),
        (70, 9),
        (130, 900),
        (1500, 1500),
        (1501, 1500),
        (40, 1300),
    ];
    let mut pages = BTreeSet::new();
    for (x, y) in tiles {
        for level in [0, 1, 3, 6, 7, 11] {
            pages.insert(PageId::of_tile(TileId::new(x, y)).ancestor(level));
        }
    }
    let pages: Vec<PageId> = pages.into_iter().collect();
    let format3 = Format3::write(&mock, &pages, &["shards/0/", "shards/1/", ""]);
    // Smaller than the largest page, 12 kB in three segments.
    const PACK: u64 = 10_000;
    let state = tempdir().unwrap();
    let migration = || {
        Migration::new(mock.bucket.clone(), state.path().to_owned())
            .sharded(2)
            .pack_size(PACK)
    };
    let page_gets = |requests: &[(Op, String)]| {
        requests
            .iter()
            .filter(|(op, key)| *op == Op::Get && key.starts_with("pages/"))
            .count()
    };

    // Interrupted once some packs are up.
    mock.accept_writes(Some(8));
    assert!(migration().run().is_err());
    let interrupted = page_gets(&mock.take_requests());
    let progress: String = fs::read_dir(state.path())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.to_string_lossy().ends_with("progress.json"))
        .map(|path| fs::read_to_string(path).unwrap())
        .collect();
    assert!(
        progress.contains("\"pending\""),
        "a pack ended part-way into a chunk: {progress}"
    );
    mock.accept_writes(None);
    let migrated = migration().run().unwrap();
    let requests = mock.take_requests();
    let resumed = page_gets(&requests);
    assert!(
        requests
            .iter()
            .all(|(op, key)| *op != Op::List || !key.starts_with("pages/")),
        "the listing is kept"
    );
    assert_capped(&mock, PACK);
    let objects = pages.len()
        + format3
            .objects
            .keys()
            .filter(|key| key.ends_with(".seg"))
            .count();
    assert!(
        interrupted > 0 && resumed < objects,
        "resumed after {interrupted} of {objects} reads: {resumed}"
    );
    assert_eq!(migrated.destinations, 3);

    let owner = |page: PageId| match page.level {
        level if level > wpa_pyramid::SHARD_LEVEL => None,
        _ => Some(wpa_pyramid::shard_of_page(page, 2)),
    };
    let check = |mock: &MockBucket| {
        for (prefix, shard) in [("shards/0/", Some(0)), ("shards/1/", Some(1)), ("", None)] {
            let manifest = mock.manifest(prefix).unwrap();
            assert_eq!(manifest.timelapse.format, pack::FORMAT);
            assert_eq!(manifest.shards, shard.is_none().then_some(2));
            let expected = format3.files(prefix, |page| owner(page) == shard);
            assert_eq!(
                mock.unpack(prefix, &manifest).unwrap(),
                expected,
                "{prefix:?}"
            );
        }
    };
    check(&mock);
    assert!(
        mock.objects().keys().any(|key| key.starts_with("pages/")),
        "format 3 stays unless asked"
    );

    // Deleting is its own run, once everything is migrated.
    let deleted = migration().deleting().run().unwrap();
    let left: Vec<String> = mock
        .objects()
        .into_keys()
        .filter(|key| !key.contains("packs/"))
        .collect();
    assert_eq!(
        left,
        [
            "manifest.json",
            "shards/0/manifest.json",
            "shards/1/manifest.json"
        ]
    );
    assert_eq!(deleted.deleted, format3.objects.len() - 3);
    check(&mock);

    // Shard 0's encoder keeps each page's last segment; it changes one and uploads. Only
    // levels 0 and 6 go up as they are, so only they can hold noise; the mips between stay
    // as migrated.
    let dir = Synthetic::new();
    let shard0: Vec<PageId> = pages
        .iter()
        .copied()
        .filter(|&page| owner(page) == Some(0) && [0, SHARD_LEVEL].contains(&page.level))
        .collect();
    for &page in &shard0 {
        let index = &format3.objects[&index_path(page)];
        dir.write(&index_path(page), index);
        let last = serde_json::from_slice::<PageIndex>(index)
            .unwrap()
            .segments
            .len()
            - 1;
        dir.write(
            &segment_path(page, last),
            &format3.objects[&segment_path(page, last)],
        );
    }
    let changed = segment_path(shard0[0], 0);
    dir.write(&changed, b"a new last segment");
    let store = tempdir().unwrap();
    let publisher = Publisher::new(
        store.path().to_owned(),
        dir.path().to_owned(),
        mock.bucket.clone(),
    )
    .unwrap();
    publisher
        .for_shard(0)
        .upload(&mut Report::default())
        .unwrap();
    let mut expected = format3.files("shards/0/", |page| owner(page) == Some(0));
    expected.insert(changed, b"a new last segment".to_vec());
    let manifest = mock.manifest("shards/0/").unwrap();
    assert_eq!(mock.unpack("shards/0/", &manifest).unwrap(), expected);
}
