use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use wpa_backfill::eralyon::{Week, hour_ms, replay};
use wpa_backfill::{convert, provenance};
use wpa_codec::Decoder;
use wpa_codec::manifest::{MANIFEST, Manifest, PageIndex, index_path, segment_path};
use wpa_contracts::TileId;
use wpa_encode::PALETTE;
use wpa_publish::mock::{MockBucket, Op};
use wpa_publish::{Bucket, Remote, Uploader, unpack};
use wpa_pyramid::{PAGE, PageId, TILE, TOP};

const PIXELS: usize = (TILE * TILE) as usize;
const UNCHANGED: u8 = 254;
const PREFIX: &str = "eralyon";

/// A tile's state: `base` with the rectangle `x × y` painted `colour` (0 erases).
fn paint(base: &[u8], x: std::ops::Range<u32>, y: std::ops::Range<u32>, colour: u8) -> Vec<u8> {
    let mut state = base.to_vec();
    for row in y {
        for column in x.clone() {
            state[(row * PAGE + column) as usize] = colour;
        }
    }
    state
}

/// One tile's snapshots in one week: its hour and whole state each time it was archived.
type Snapshots = Vec<(u32, Vec<u8>)>;
/// A week's name, snapshot hours, and each tile's snapshots.
type WeekFile = (&'static str, Vec<u32>, Vec<((u16, u16), Snapshots)>);

/// A week's file as Eralyon writes it: `<dir>/<name>/<name>.db`, each tile's first snapshot
/// whole and every later one as a delta, [`UNCHANGED`] where a pixel stayed.
fn write_week(dir: &Path, name: &str, versions: &[u32], tiles: &[((u16, u16), Snapshots)]) {
    let folder = dir.join(name);
    fs::create_dir_all(&folder).unwrap();
    let path = folder.join(format!("{name}.db"));
    let _ = fs::remove_file(&path);
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE versions(date INTEGER PRIMARY KEY, original_file TEXT);
         CREATE TABLE tiles(z INTEGER, x INTEGER, y INTEGER, data BLOB, PRIMARY KEY(z, x, y));",
    )
    .unwrap();
    for hour in versions {
        db.execute("INSERT INTO versions VALUES (?1, 'snapshot.zip')", [hour])
            .unwrap();
    }
    for ((x, y), snapshots) in tiles {
        let mut blob = Vec::new();
        let mut previous: Option<&[u8]> = None;
        for (hour, state) in snapshots {
            let pixels: Vec<u8> = match previous {
                None => state.clone(),
                Some(before) => before
                    .iter()
                    .zip(state)
                    .map(|(a, b)| if a == b { UNCHANGED } else { *b })
                    .collect(),
            };
            let image = [TILE.to_le_bytes().as_slice(), &TILE.to_le_bytes(), &pixels].concat();
            let frame = zstd::bulk::compress(&image, 3).unwrap();
            blob.extend(hour.to_le_bytes());
            blob.extend((frame.len() as u32).to_le_bytes());
            blob.extend(frame);
            previous = Some(state);
        }
        db.execute("INSERT INTO tiles VALUES (11, ?1, ?2, ?3)", (x, y, blob))
            .unwrap();
        // Eralyon's own downsample of the same spot, which the converter ignores.
        db.execute("INSERT INTO tiles VALUES (10, ?1, ?2, x'00')", (x, y))
            .unwrap();
    }
}

#[test]
fn replay_reports_the_first_invalid_colour_before_emitting_the_snapshot() {
    for (hour, bad) in [(100, UNCHANGED), (124, 64)] {
        let archive = tempfile::tempdir().unwrap();
        let mut invalid = vec![0; PIXELS];
        invalid[1] = bad;
        invalid[2] = 255;
        let mut snapshots = vec![(hour, invalid)];
        if hour == 124 {
            snapshots.insert(0, (100, vec![0; PIXELS]));
        }
        write_week(
            archive.path(),
            "w01_100",
            &[100, 124],
            &[((0, 0), snapshots)],
        );
        let week = Week::open(&archive.path().join("w01_100/w01_100.db")).unwrap();
        let history = week.history(TileId::new(0, 0)).unwrap();
        let error = replay(&history, |at, _| {
            assert!(at < hour);
            Ok(())
        })
        .unwrap_err();
        assert!(
            error
                .to_string()
                .contains(&format!("hour {hour} holds {bad}"))
        );
    }
}

/// Three weeks of three tiles. Tile A changes, then stays the same for a snapshot and across
/// a week's boundary; B appears mid-week and skips a week; C has pixels erased.
struct Archive {
    weeks: Vec<WeekFile>,
}

impl Archive {
    fn new() -> Self {
        let blank = vec![0; PIXELS];
        let a1 = paint(&blank, 0..400, 0..300, 7);
        let a2 = paint(&a1, 100..120, 50..900, 19);
        let a3 = paint(&a2, 999..1000, 999..1000, 63);
        let a4 = paint(&a3, 0..1000, 500..501, 1);
        let b1 = paint(&blank, 10..990, 10..990, 5);
        let b2 = paint(&b1, 500..600, 0..1000, 12);
        let c1 = paint(&blank, 0..1000, 0..1000, 32);
        let c2 = paint(&c1, 200..300, 200..300, 0);
        let (a, b, c) = ((0, 0), (1, 0), (5, 3));
        Self {
            weeks: vec![
                (
                    "w01_100",
                    vec![100, 124, 148],
                    vec![
                        (a, vec![(100, a1), (124, a2.clone()), (148, a2.clone())]),
                        (b, vec![(124, b1)]),
                    ],
                ),
                (
                    "w02_268",
                    vec![268, 292],
                    vec![
                        (a, vec![(268, a2), (292, a3)]),
                        (c, vec![(268, c1.clone())]),
                    ],
                ),
                (
                    "w03_436",
                    vec![436, 460],
                    vec![
                        (a, vec![(436, a4)]),
                        (b, vec![(460, b2)]),
                        (c, vec![(436, c1), (460, c2)]),
                    ],
                ),
            ],
        }
    }

    fn write(&self, dir: &Path) {
        for (name, versions, tiles) in &self.weeks {
            write_week(dir, name, versions, tiles);
        }
    }

    fn hours(&self) -> Vec<u32> {
        self.weeks
            .iter()
            .flat_map(|(_, versions, _)| versions.clone())
            .collect()
    }

    /// Each tile's snapshots across all weeks.
    fn tiles(&self) -> BTreeMap<(u16, u16), Snapshots> {
        let mut tiles = BTreeMap::<_, Snapshots>::new();
        for (_, _, week) in &self.weeks {
            for (tile, snapshots) in week {
                tiles
                    .entry(*tile)
                    .or_default()
                    .extend(snapshots.iter().cloned());
            }
        }
        tiles
    }
}

fn uploader(work: &Path, bucket: &Path) -> Uploader {
    let endpoint = format!("{}{}", wpa_publish::FILE_SCHEME, bucket.display());
    Uploader::new(
        work.to_owned(),
        Bucket::with_env_keys(&endpoint, "timelapse").unwrap(),
    )
    .unwrap()
    .under(PREFIX)
}

/// The timelapse as uploaded under the prefix, unpacked into a directory of its files and
/// manifest.
fn published(bucket: &Path) -> tempfile::TempDir {
    let endpoint = format!("{}{}", wpa_publish::FILE_SCHEME, bucket.display());
    let client = Bucket::with_env_keys(&endpoint, "timelapse")
        .unwrap()
        .client()
        .unwrap();
    let remote = Remote::new(&*client, &format!("{PREFIX}/"));
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let manifest = runtime.block_on(remote.manifest()).unwrap().unwrap();
    let dir = tempfile::tempdir().unwrap();
    for (path, bytes) in runtime.block_on(unpack(&remote, &manifest)).unwrap() {
        let path = dir.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    let json = serde_json::to_vec(&manifest.timelapse).unwrap();
    fs::write(dir.path().join(MANIFEST), json).unwrap();
    dir
}

fn files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                files.insert(
                    path.strip_prefix(root).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    files
}

/// The page's segments as published, decoded.
fn segments(timelapse: &Path, page: PageId) -> Vec<Decoder> {
    let Ok(index) = fs::read(timelapse.join(index_path(page))) else {
        return Vec::new();
    };
    let index: PageIndex = serde_json::from_slice(&index).unwrap();
    (0..index.segments.len())
        .map(|n| {
            Decoder::new(
                &fs::read(timelapse.join(segment_path(page, n))).unwrap(),
                &PALETTE,
            )
            .unwrap()
        })
        .collect()
}

/// The page at `at_ms` as published; `None` before its history starts.
fn state_at(timelapse: &Path, page: PageId, at_ms: u64) -> Option<Vec<u8>> {
    let mut decoders = segments(timelapse, page);
    let n = decoders
        .iter()
        .rposition(|decoder| decoder.start_ms() <= at_ms)?;
    decoders[n].seek(at_ms);
    Some(decoders[n].state().to_vec())
}

/// Every snapshot of every tile reads back from the uploaded level 0 at its time, a
/// snapshot equal to the one before adds nothing, the levels above are built, and the
/// manifest credits the archive.
#[test]
fn a_converted_archive_plays_back_every_snapshot_with_its_credit() {
    let (archive, work, bucket) = (
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
    );
    let source = Archive::new();
    source.write(archive.path());
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), bucket.path()),
        |_| {},
    )
    .unwrap();

    let unpacked = published(bucket.path());
    let timelapse = unpacked.path().to_owned();
    for ((x, y), snapshots) in source.tiles() {
        let page = PageId::new(0, x, y);
        for hour in source.hours() {
            let expected = snapshots
                .iter()
                .rev()
                .find(|(at, _)| *at <= hour)
                .map(|(_, state)| state.clone());
            assert!(
                state_at(&timelapse, page, hour_ms(hour)) == expected,
                "tile {x},{y} at hour {hour} doesn't match its snapshot"
            );
        }
        let distinct = snapshots
            .windows(2)
            .filter(|pair| pair[0].1 != pair[1].1)
            .count()
            + 1;
        let states: usize = segments(&timelapse, page)
            .iter()
            .map(|segment| 1 + segment.event_times().len())
            .sum();
        assert_eq!(states, distinct, "tile {x},{y} keeps one state per change");
        for level in 1..=TOP {
            let ancestor = page.ancestor(level);
            assert!(
                !segments(&timelapse, ancestor).is_empty(),
                "level {level} above tile {x},{y} is built"
            );
        }
    }

    let manifest: Manifest =
        serde_json::from_slice(&fs::read(timelapse.join(MANIFEST)).unwrap()).unwrap();
    assert_eq!(manifest.source, Some(provenance().into()));
    assert_eq!(
        (manifest.start_ms, manifest.end_ms),
        (hour_ms(100), hour_ms(460))
    );
    assert_eq!((manifest.tiles.x, manifest.tiles.y), ([0, 5], [0, 3]));
}

/// A resumed backfill reuses the saved index even when older packs qualify for merging.
#[test]
fn resuming_a_backfill_never_downloads_packs() {
    let archive = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let bucket = MockBucket::new();
    let uploader = Uploader::new(work.path().to_owned(), bucket.bucket.clone())
        .unwrap()
        .under(PREFIX);
    let source = Archive::new();
    let (name, times, tiles) = &source.weeks[0];
    write_week(archive.path(), name, times, tiles);
    convert(archive.path(), work.path(), &uploader, |_| {}).unwrap();
    bucket.take_requests();

    // Lower the limit so even a single old pack would trigger compaction.
    let first = bucket.manifest("eralyon/").unwrap();
    let uploader = uploader.pack_size(first.packs[0].size - 1);
    source.write(archive.path());
    convert(archive.path(), work.path(), &uploader, |_| {}).unwrap();
    for (op, key) in bucket.take_requests() {
        assert!(!matches!(op, Op::Get | Op::Head | Op::List), "{op:?} {key}");
    }
    let manifest = bucket.manifest("eralyon/").unwrap();
    assert_eq!(manifest.timelapse.end_ms, hour_ms(460));
    bucket.unpack("eralyon/", &manifest).unwrap();
}

#[test]
fn a_fresh_backfill_refuses_an_existing_destination_without_reading_its_packs() {
    let archive = tempfile::tempdir().unwrap();
    let bucket = MockBucket::new();
    let source = Archive::new();
    let (name, times, tiles) = &source.weeks[0];
    write_week(archive.path(), name, times, tiles);
    let run = |work: &Path| {
        let uploader = Uploader::new(work.to_owned(), bucket.bucket.clone())
            .unwrap()
            .under(PREFIX);
        convert(archive.path(), work, &uploader, |_| {})
    };
    let original = tempfile::tempdir().unwrap();
    run(original.path()).unwrap();
    bucket.take_requests();

    let empty = tempfile::tempdir().unwrap();
    let error = run(empty.path()).unwrap_err();
    assert!(format!("{error:#}").contains(".publish-"));
    assert!(!empty.path().join(".backfill.json").exists());
    assert!(!empty.path().join("pages").exists());
    assert_eq!(
        bucket.take_requests(),
        [(Op::Get, format!("{PREFIX}/{MANIFEST}"))]
    );
}

/// A failed region leaves the last full week published. A retry skips the region already
/// installed and produces the same activity, coarse views and tiles as a clean run.
#[test]
fn a_run_cut_short_resumes_after_the_last_finished_region() {
    let mut source = Archive::new();
    // Put C in another region so its missing bytes fail after A and B have committed.
    for (_, _, tiles) in &mut source.weeks {
        for (tile, _) in tiles {
            if *tile == (5, 3) {
                *tile = (260, 3);
            }
        }
    }
    // D belongs to a later region but sorts before B in the SQLite index.
    // It arrives with the repair and must not invalidate B's checkpoint.
    let d = paint(&vec![0; PIXELS], 0..10, 0..10, 8);
    source.weeks[2].2.push(((0, 130), vec![(436, d)]));
    let clean = tempfile::tempdir().unwrap();
    let (archive, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    source.write(archive.path());
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), clean.path()),
        |_| {},
    )
    .unwrap();

    let resumed = tempfile::tempdir().unwrap();
    let (archive, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    source.write(archive.path());
    let db = archive.path().join("w03_436/w03_436.db");
    let original = fs::read(&db).unwrap();
    Connection::open(&db)
        .unwrap()
        .execute_batch(
            "DELETE FROM tiles WHERE x=0 AND y=130;
             UPDATE tiles SET data = x'00' WHERE z=11 AND x=260;",
        )
        .unwrap();
    let mut finished = Vec::new();
    let failed = convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |week| finished.push(week.path.clone()),
    );
    assert!(failed.is_err(), "the incomplete tile fails its week");
    assert_eq!(finished.len(), 2);

    let published_before = files(resumed.path());
    fs::remove_file(&db).unwrap();
    let missing = convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |_| {},
    );
    assert!(missing.is_err());
    assert!(
        files(resumed.path()) == published_before,
        "no partial upload on restart"
    );

    // Same hours, different pixels in an already installed region.
    fs::write(&db, &original).unwrap();
    Connection::open(&db)
        .unwrap()
        .execute(
            "UPDATE tiles SET data = (SELECT data FROM tiles WHERE z=11 AND x=1 AND y=0)
             WHERE z=11 AND x=0 AND y=0",
            [],
        )
        .unwrap();
    let changed = convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |_| {},
    );
    assert!(
        changed.is_err(),
        "must not combine two revisions of one week"
    );
    assert!(files(resumed.path()) == published_before);

    fs::write(&db, original).unwrap();
    // A second write to A would fail. Its checkpoint must be sufficient.
    let index = index_path(PageId::of_tile(TileId::new(0, 0)));
    fs::create_dir(work.path().join(format!("{index}.encode-tmp"))).unwrap();
    let mut finished = Vec::new();
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |week| finished.push(week.path.file_name().unwrap().to_owned()),
    )
    .unwrap();
    assert_eq!(finished, ["w03_436.db"]);
    assert!(files(published(resumed.path()).path()) == files(published(clean.path()).path()));
}

#[test]
fn restart_installs_pending_files_and_reclaims_abandoned_staging() {
    let archive = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let bucket = tempfile::tempdir().unwrap();
    let root = work.path();
    fs::write(root.join(".encode-pending.json"), br#"[".backfill.json"]"#).unwrap();
    fs::write(
        root.join(".backfill.json.encode-tmp"),
        br#"{"through":124}"#,
    )
    .unwrap();
    let page = root.join("pages/0/100/800");
    fs::create_dir_all(&page).unwrap();
    fs::write(page.join("0.seg.encode-tmp"), b"abandoned").unwrap();
    fs::write(page.join("0.seg"), b"installed").unwrap();

    convert(archive.path(), root, &uploader(root, bucket.path()), |_| {}).unwrap();
    assert_eq!(
        fs::read(root.join(".backfill.json")).unwrap(),
        br#"{"through":124}"#
    );
    assert!(!page.join("0.seg.encode-tmp").exists());
    assert_eq!(fs::read(page.join("0.seg")).unwrap(), b"installed");
}

/// A week still downloading (preallocated, full of zeros) ends the run before it rather than
/// failing it, and a later run picks it up once it's whole: the bucket ends up as one clean
/// run leaves it.
#[test]
fn a_week_still_downloading_waits_for_a_later_run() {
    let source = Archive::new();
    let clean = tempfile::tempdir().unwrap();
    let (archive, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    source.write(archive.path());
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), clean.path()),
        |_| {},
    )
    .unwrap();

    let resumed = tempfile::tempdir().unwrap();
    let (archive, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    source.write(archive.path());
    let last = archive.path().join("w03_436");
    let downloading = std::fs::read(last.join("w03_436.db")).unwrap().len();
    std::fs::remove_dir_all(&last).unwrap();
    std::fs::write(archive.path().join("w03_436.db"), vec![0; downloading]).unwrap();
    let mut finished = Vec::new();
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |week| finished.push(week.path.file_name().unwrap().to_owned()),
    )
    .unwrap();
    assert_eq!(finished, ["w01_100.db", "w02_268.db"]);

    std::fs::remove_file(archive.path().join("w03_436.db")).unwrap();
    source.write(archive.path());
    let mut finished = Vec::new();
    convert(
        archive.path(),
        work.path(),
        &uploader(work.path(), resumed.path()),
        |week| finished.push(week.path.file_name().unwrap().to_owned()),
    )
    .unwrap();
    assert_eq!(finished, ["w03_436.db"]);
    assert!(files(published(resumed.path()).path()) == files(published(clean.path()).path()));
}
