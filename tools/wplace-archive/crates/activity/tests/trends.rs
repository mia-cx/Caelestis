//! The trend rollups through their public interface: synthetic journals synced into counts,
//! rolled up into a timelapse directory, and read back.

use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::Write;

use chrono::NaiveDate;
use tempfile::{TempDir, tempdir};
use wpa_activity::{CountStore, read_trend_index, read_trend_level, roll_up_trends};
use wpa_codec::trends::{Grain, Measure, PixelCount, TrendIndex, encode_pixel_counts, pixel_counts_path};
use wpa_contracts::TileId;
use wpa_pyramid::{PageId, TOP};

const HOUR_MS: u64 = 3_600_000;
const DAY_SECS: u64 = 86_400;

/// Unix milliseconds at `hour`:00 UTC on `y-m-d`.
fn at(y: i32, m: u32, d: u32, hour: u32) -> u64 {
    let time = NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(hour, 0, 0).unwrap();
    time.and_utc().timestamp_millis() as u64
}

/// An archive store and the timelapse directory its trends roll up into.
struct Archive {
    store: TempDir,
    out: TempDir,
}

impl Archive {
    fn new() -> Self {
        Self { store: tempdir().unwrap(), out: tempdir().unwrap() }
    }

    fn append(&self, file: &str, line: String) {
        let path = self.store.path().join(file);
        let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(file, "{line}").unwrap();
    }

    /// A journal line: `tile` seen at `seen_ms`, last modified at `modified_ms`.
    fn revision(&self, tile: TileId, modified_ms: u64, seen_ms: u64) {
        let index = tile.index();
        self.append(
            "revisions.jsonl",
            format!(r#"{{"tile":{index},"seen_ms":{seen_ms},"modified_ms":{modified_ms},"hash":"00","etag":"e"}}"#),
        );
    }

    /// `tile` changes `n` times during the hour starting at `hour_ms`.
    fn changes(&self, tile: TileId, hour_ms: u64, n: u64) {
        for k in 1..=n {
            let modified = hour_ms + k * HOUR_MS / (n + 1);
            self.revision(tile, modified, modified + 1_000);
        }
    }

    /// The archive watched from `from_ms` to `to_ms`.
    fn watched(&self, from_ms: u64, to_ms: u64) {
        self.append("watched.jsonl", format!(r#"{{"from_ms":{from_ms},"to_ms":{to_ms}}}"#));
    }

    /// Sync the counts as the archiver does each hour, then roll them up.
    fn roll_up(&self) -> TrendIndex {
        CountStore::open(self.store.path()).unwrap().sync().unwrap();
        roll_up_trends(self.store.path(), self.out.path()).unwrap();
        read_trend_index(self.out.path()).unwrap().unwrap()
    }

    fn level(&self, grain: Grain, period: &str, level: u8) -> BTreeMap<PageId, u64> {
        read_trend_level(self.out.path(), Measure::Changes, grain, period, level).unwrap()
    }
}

fn changes(index: &TrendIndex, grain: Grain) -> Vec<(&str, u64)> {
    index.periods(grain).iter().map(|period| (period.key.as_str(), period.changes)).collect()
}

/// Weeks are ISO weeks, which straddle months and years: 2027-01-01 is a Friday in
/// 2026-W53, and 2027-W01 starts on Monday 2027-01-04.
#[test]
fn changes_roll_up_into_days_iso_weeks_months_and_years() {
    let archive = Archive::new();
    let (tile, closer) = (TileId::new(1000, 700), TileId::new(3, 4));
    archive.revision(tile, at(2026, 11, 30, 0), at(2026, 11, 30, 0));
    let days = [((2026, 11, 30), 1), ((2026, 12, 1), 2), ((2026, 12, 31), 4), ((2027, 1, 1), 8), ((2027, 1, 4), 16)];
    for ((y, m, d), n) in days {
        archive.changes(tile, at(y, m, d, 12), n);
    }
    // A later hour finishes the last hour of changes.
    archive.revision(closer, at(2027, 1, 5, 0), at(2027, 1, 5, 0));

    let index = archive.roll_up();
    assert_eq!(
        changes(&index, Grain::Day),
        [("2026-11-30", 1), ("2026-12-01", 2), ("2026-12-31", 4), ("2027-01-01", 8), ("2027-01-04", 16)]
    );
    assert_eq!(changes(&index, Grain::Week), [("2026-W49", 3), ("2026-W53", 12), ("2027-W01", 16)]);
    assert_eq!(changes(&index, Grain::Month), [("2026-11", 1), ("2026-12", 6), ("2027-01", 24)]);
    assert_eq!(changes(&index, Grain::Year), [("2026", 7), ("2027", 24)]);
    let week = &index.week[1];
    assert_eq!([week.start_ms, week.end_ms], [at(2026, 12, 28, 0), at(2027, 1, 4, 0)]);
    assert_eq!(
        archive.level(Grain::Week, "2026-W53", 0),
        BTreeMap::from([(PageId::of_tile(tile), 12)])
    );
}

/// Half a day of downtime halves the day's watched time along with its changes, so its rate
/// matches the fully watched day's.
#[test]
fn watched_time_rolls_up_with_the_changes() {
    let archive = Archive::new();
    let (tile, closer) = (TileId::new(20, 30), TileId::new(21, 30));
    let (monday, tuesday) = (at(2026, 3, 2, 0), at(2026, 3, 3, 0));
    archive.watched(monday, at(2026, 3, 3, 12));
    archive.revision(tile, monday, monday);
    for hour in 0..36 {
        archive.changes(tile, monday + hour * HOUR_MS, 2);
    }
    archive.revision(closer, tuesday + 13 * HOUR_MS, tuesday + 13 * HOUR_MS);

    let index = archive.roll_up();
    let days: Vec<_> = index.day.iter().map(|day| (day.key.as_str(), day.watched_secs, day.changes)).collect();
    assert_eq!(days, [("2026-03-02", DAY_SECS, 48), ("2026-03-03", DAY_SECS / 2, 24)]);
    let rate = |i: usize| index.day[i].changes as f64 / index.day[i].watched_secs as f64;
    assert_eq!(rate(0), rate(1));
    let week = &index.week[0];
    assert_eq!((week.key.as_str(), week.watched_secs, week.changes), ("2026-W10", DAY_SECS * 3 / 2, 72));
}

/// Every level's areas, including ones split across block files, hold the sum of their
/// tiles, up to the whole canvas.
#[test]
fn area_totals_are_the_sum_of_their_tiles() {
    let archive = Archive::new();
    let day = at(2026, 6, 10, 0);
    let tiles = [(0, 0), (1, 0), (255, 255), (256, 256), (700, 1300), (2046, 2047), (2047, 2047)]
        .map(|(x, y)| TileId::new(x, y));
    for (i, &tile) in tiles.iter().enumerate() {
        archive.revision(tile, day, day);
        archive.changes(tile, day + 9 * HOUR_MS, i as u64 + 1);
    }
    archive.revision(tiles[0], day + 10 * HOUR_MS, day + 10 * HOUR_MS);
    let index = archive.roll_up();
    let total: u64 = (1..=tiles.len() as u64).sum();
    assert_eq!(changes(&index, Grain::Day), [("2026-06-10", total)]);

    for level in 0..=TOP {
        let mut expected = BTreeMap::new();
        for (i, tile) in tiles.iter().enumerate() {
            let area = PageId::new(level, tile.x >> level, tile.y >> level);
            *expected.entry(area).or_default() += i as u64 + 1;
        }
        assert_eq!(archive.level(Grain::Day, "2026-06-10", level), expected, "level {level}");
    }
}

/// The encoder's pixel counts roll up beside the changes, from the first day they cover,
/// each file counted once and then deleted; a store that keeps no activity counts still
/// gets them.
#[test]
fn pixel_counts_from_the_encoder_roll_up_once() {
    let archive = Archive::new();
    let day = (at(2026, 12, 13, 0) / (24 * HOUR_MS)) as u32;
    let (tile, other) = (TileId::new(1000, 700), TileId::new(1001, 700));
    let write = |n: u64, counts: &[PixelCount]| {
        let path = archive.out.path().join(pixel_counts_path(n));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, encode_pixel_counts(counts)).unwrap();
    };
    let count = |day, tile: TileId, pixels, overpaints| PixelCount { day, tile: tile.index(), pixels, overpaints };
    write(10, &[count(day, tile, 500, 120), count(day, other, 40, 0)]);
    write(11, &[count(day, tile, 100, 80), count(day + 1, tile, 7, 1)]);

    let index = archive.roll_up();
    assert_eq!(index.pixels_from_ms, Some(at(2026, 12, 13, 0)));
    let totals: Vec<_> = index.day.iter().map(|d| (d.key.as_str(), d.changes, d.pixels, d.overpaints)).collect();
    assert_eq!(totals, [("2026-12-13", 0, 640, 200), ("2026-12-14", 0, 7, 1)]);
    let level = |measure| read_trend_level(archive.out.path(), measure, Grain::Month, "2026-12", 1).unwrap();
    let area = PageId::new(1, 500, 350);
    assert_eq!(level(Measure::Pixels), BTreeMap::from([(area, 647)]));
    assert_eq!(level(Measure::Overpaints), BTreeMap::from([(area, 201)]));
    assert!(level(Measure::Changes).is_empty());

    let again = archive.roll_up();
    assert_eq!(again, index, "a second rollup counts nothing twice");
    assert!(!archive.out.path().join(pixel_counts_path(10)).exists());
}
