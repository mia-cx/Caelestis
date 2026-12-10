//! Behaviour of the activity model through its public interface, fed synthetic journals with
//! known rhythms.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, RwLock};

use tempfile::TempDir;
use wpa_activity::{
    ACTIVITY_DIR, Activity, ActivityPrior, BacktestConfig, BandTiles, CountStore, Counts, FLAT,
    HOUR_OF_DAY,
    HOUR_OF_WEEK, History, HourlyRates, Predictor, RETAIN_HOURS, backtest,
};
use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_schedule::ActivityModel;

/// 2024-01-01T00:00Z, a Monday, in hours since the epoch.
const START_HOUR: u32 = 473_352;
const HOUR_MS: u64 = 3_600_000;
const DAY: u32 = 24;
const WEEK: u32 = 7 * DAY;
const SATURDAY: u32 = 5;
const EVENING: std::ops::Range<u32> = 18..22;
const MORNING: std::ops::Range<u32> = 6..10;
const BUSY: u32 = 6;

struct Line {
    seen_ms: u64,
    json: String,
}

/// Unix milliseconds at the start of `hour`, counted from `START_HOUR`.
fn ms(hour: u32) -> u64 {
    u64::from(START_HOUR + hour) * HOUR_MS
}

/// Unix seconds in the middle of `hour`, counted from `START_HOUR`.
fn mid_hour(hour: u32) -> u64 {
    ms(hour) / 1_000 + 1_800
}

fn sighting(tile: TileId, seen_ms: u64) -> Line {
    let json = format!(r#"{{"tile":{},"seen_ms":{seen_ms},"hash":"00","etag":"e"}}"#, tile.index());
    Line { seen_ms, json }
}

fn change(tile: TileId, modified_ms: u64, seen_ms: u64) -> Line {
    let json = format!(
        r#"{{"tile":{},"seen_ms":{seen_ms},"modified_ms":{modified_ms},"hash":"00","etag":"e"}}"#,
        tile.index()
    );
    Line { seen_ms, json }
}

/// Every tile is seen at the start, then changes `pattern(tile index, hour)` times in each of
/// `hours` hours, spread through the hour and seen a second later. Ends with a sighting in
/// the next hour, so the last hour of changes is finished.
fn journal(tiles: &[TileId], hours: u32, pattern: impl Fn(usize, u32) -> u32) -> Vec<Line> {
    let mut lines: Vec<_> =
        tiles.iter().enumerate().map(|(i, &tile)| sighting(tile, ms(0) + i as u64)).collect();
    for hour in 0..hours {
        for (i, &tile) in tiles.iter().enumerate() {
            let n = u64::from(pattern(i, hour));
            for k in 1..=n {
                let at = ms(hour) + k * HOUR_MS / (n + 1);
                lines.push(change(tile, at, at + 1_000));
            }
        }
    }
    lines.push(sighting(TileId::new(0, 0), ms(hours)));
    lines.sort_by_key(|line| line.seen_ms);
    lines
}

fn append(store: &Path, lines: &[Line]) {
    let mut file = OpenOptions::new().create(true).append(true).open(store.join("revisions.jsonl")).unwrap();
    for line in lines {
        writeln!(file, "{}", line.json).unwrap();
    }
}

/// Record a run's checkpoint: watched from `from` to `to`, in hours from the start.
fn watch(store: &Path, from: u32, to: u32) {
    let mut file = OpenOptions::new().create(true).append(true).open(store.join("watched.jsonl")).unwrap();
    writeln!(file, r#"{{"from_ms":{},"to_ms":{}}}"#, ms(from), ms(to)).unwrap();
}

/// A store watched throughout `hours` hours of `journal(tiles, hours, pattern)`.
fn store(tiles: &[TileId], hours: u32, pattern: impl Fn(usize, u32) -> u32) -> TempDir {
    let store = TempDir::new().unwrap();
    append(store.path(), &journal(tiles, hours, pattern));
    watch(store.path(), 0, hours);
    store
}

/// The `hours` segments by name, then `watched.bin`.
fn activity_files(store: &Path) -> Vec<(String, Vec<u8>)> {
    let dir = store.join(ACTIVITY_DIR);
    let mut files: Vec<_> = fs::read_dir(dir.join("hours"))
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            (path.file_name().unwrap().to_string_lossy().into_owned(), fs::read(&path).unwrap())
        })
        .collect();
    files.sort();
    files.push(("watched.bin".to_owned(), fs::read(dir.join("watched.bin")).unwrap()));
    files
}

/// Changes per `(hour, tile index)`, summing repeated records.
fn changes(counts: &Counts) -> BTreeMap<(u32, u32), u32> {
    let mut changes = BTreeMap::new();
    for count in counts.records.iter().filter(|count| count.changes > 0) {
        *changes.entry((count.hour, count.tile.index())).or_default() += count.changes;
    }
    changes
}

fn tiles(n: u16) -> Vec<TileId> {
    (0..n).map(|i| TileId::new(1_000 + i, 700)).collect()
}

fn evening(hour: u32) -> bool {
    EVENING.contains(&(hour % DAY))
}

fn ranking(counts: &Counts, predictors: &[&dyn Predictor], tiles: usize) -> Vec<String> {
    let config = BacktestConfig::for_history(&counts.watched, tiles as f64 / 3_600.0);
    let result = backtest(counts, &BandTiles::canvas(), predictors, &config);
    result.ranking().into_iter().map(|p| predictors[p].name().to_owned()).collect()
}

struct Constant(f64);

impl ActivityModel for Constant {
    fn expected_rate(&self, _: TileId, _: u64) -> f64 {
        self.0
    }
}

#[test]
fn counts_append_across_a_restart_and_rebuild_byte_identically() {
    let tiles = [TileId::new(10, 10), TileId::new(11, 10), TileId::new(500, 900)];
    let pattern = |i: usize, hour: u32| (hour + i as u32) % 3;
    let mut lines = journal(&tiles, 20, pattern);
    // Seen in hour 12, changed in hour 3: it counts in hour 3.
    lines.push(change(tiles[0], ms(3) + 60_000, ms(12) + 1_800_000));
    lines.sort_by_key(|line| line.seen_ms);
    // Restart mid-hour, so one hour's lines arrive in two syncs.
    let restart = ms(10) + HOUR_MS / 2;
    let (early, late) = lines.split_at(lines.partition_point(|line| line.seen_ms < restart));

    let store = TempDir::new().unwrap();
    append(store.path(), early);
    watch(store.path(), 0, 10);
    CountStore::open(store.path()).unwrap().sync().unwrap();
    append(store.path(), late);
    watch(store.path(), 0, 21);
    let mut restarted = CountStore::open(store.path()).unwrap();
    restarted.sync().unwrap();

    let mut expected = BTreeMap::new();
    for hour in 0..20 {
        for (i, tile) in tiles.iter().enumerate() {
            if pattern(i, hour) > 0 {
                expected.insert((START_HOUR + hour, tile.index()), pattern(i, hour));
            }
        }
    }
    *expected.entry((START_HOUR + 3, tiles[0].index())).or_default() += 1;
    let counts = restarted.load().unwrap();
    assert_eq!(changes(&counts), expected);
    assert_eq!(counts.watched.secs(START_HOUR + 20), 3_600);
    assert_eq!(counts.watched.secs(START_HOUR + 21), 0);

    let appended = activity_files(store.path());
    fs::remove_dir_all(store.path().join(ACTIVITY_DIR)).unwrap();
    CountStore::open(store.path()).unwrap().sync().unwrap();
    assert_eq!(activity_files(store.path()), appended);
}

#[test]
fn a_torn_append_is_trimmed_and_counted_again() {
    let store = store(&tiles(3), 6, |i, hour| (hour + i as u32) % 2);
    CountStore::open(store.path()).unwrap().sync().unwrap();
    let synced = activity_files(store.path());

    // A crash mid-append leaves the last block without its whole trailer.
    let (name, bytes) = &synced[synced.len() - 2];
    let segment = store.path().join(ACTIVITY_DIR).join("hours").join(name);
    OpenOptions::new().write(true).open(segment).unwrap().set_len(bytes.len() as u64 - 5).unwrap();
    CountStore::open(store.path()).unwrap().sync().unwrap();

    assert_eq!(activity_files(store.path()), synced);
}

/// Synced weekly for a year and a half, the counts keep only what the forecast reads: a
/// segment a week, those older than the retention dropped, and the watched time the kept
/// counts cover, so dropped weeks don't read as quiet ones.
#[test]
fn counts_older_than_the_retention_are_dropped_with_their_watched_time() {
    const WEEKS: u32 = 80;
    let tile = TileId::new(10, 10);
    let store = TempDir::new().unwrap();
    let mut counts = None;
    for week in 0..WEEKS {
        let at = ms(week * WEEK);
        append(store.path(), &[change(tile, at, at + 1_000)]);
        watch(store.path(), 0, week * WEEK + 1);
        counts.get_or_insert_with(|| CountStore::open(store.path()).unwrap()).sync().unwrap();
    }

    let loaded = counts.unwrap().load().unwrap();
    // Watching ends in the hour after the last change's.
    let end = START_HOUR + (WEEKS - 1) * WEEK + 2;
    assert_eq!(loaded.watched.hours(), end - RETAIN_HOURS..end);
    // Whole segments go, a week each, so the oldest kept count is within a week of the cutoff.
    let (oldest, cutoff) = (loaded.records.iter().map(|count| count.hour).min().unwrap(), end - RETAIN_HOURS);
    assert!((cutoff - WEEK..cutoff + WEEK).contains(&oldest), "{oldest} against {cutoff}");
    let segments = fs::read_dir(store.path().join(ACTIVITY_DIR).join("hours")).unwrap().count() as u32;
    assert!(segments <= RETAIN_HOURS / WEEK + 2, "{segments} segments");
}

#[test]
fn hour_of_day_learns_a_daily_rhythm_and_hour_of_week_waits_for_a_week() {
    let [busy, steady] = [TileId::new(1_000, 700), TileId::new(1_001, 700)];
    let store = store(&[busy, steady], 3 * DAY, |i, hour| match i {
        0 if evening(hour) => BUSY,
        0 => 0,
        _ => 1,
    });
    let counts = Counts::read_journal(store.path()).unwrap();
    let history = History::fit(&counts, START_HOUR + 3 * DAY, &BandTiles::canvas());

    let at_evening = history.estimates(busy, START_HOUR + 3 * DAY + 19);
    let at_morning = history.estimates(busy, START_HOUR + 3 * DAY + 7);
    assert!(at_evening.hour_of_day > 10.0 * at_morning.hour_of_day);
    assert_eq!(at_evening.hour_of_week, at_evening.hour_of_day);
}

#[test]
fn a_region_spreads_its_bands_changes_over_the_tiles_it_watches() {
    // 64 tiles of the band east of Greenwich (x 1024..1088), 8 of them changing hourly.
    let region: Vec<_> = (1_024..1_032).flat_map(|x| (700..708).map(move |y| TileId::new(x, y))).collect();
    let store = store(&region[..8], WEEK, |_, _| 1);
    let counts = Counts::read_journal(store.path()).unwrap();
    let history = History::fit(&counts, START_HOUR + WEEK, &BandTiles::of(region.iter().copied()));

    // A watched tile never seen painted is expected to change like the region's average tile.
    let per_watched_tile = 8.0 / region.len() as f64 / 3_600.0;
    let unseen = history.estimates(region[63], START_HOUR + WEEK + 12).prior;
    assert!((0.8..1.25).contains(&(unseen / per_watched_tile)), "{unseen} vs {per_watched_tile}");
}

#[test]
fn the_backtest_ranks_hour_of_day_first_for_a_daily_rhythm() {
    let tiles = tiles(5);
    let store = store(&tiles, 4 * DAY, |i, hour| match i {
        0 | 1 if evening(hour) => BUSY,
        2 | 3 if MORNING.contains(&(hour % DAY)) => BUSY,
        4 => 1,
        _ => 0,
    });
    let counts = Counts::read_journal(store.path()).unwrap();

    let ranking = ranking(&counts, &[&FLAT, &HOUR_OF_DAY], tiles.len());
    assert_eq!(ranking, ["hour-of-day", "flat"]);
}

#[test]
fn hour_of_week_overtakes_hour_of_day_once_a_week_is_watched() {
    let tiles = tiles(4);
    let store = store(&tiles, 3 * WEEK, |i, hour| match i {
        0 | 1 if hour / DAY % 7 >= SATURDAY && evening(hour) => BUSY,
        2 | 3 => 1,
        _ => 0,
    });
    let counts = Counts::read_journal(store.path()).unwrap();

    let ranking = ranking(&counts, &[&FLAT, &HOUR_OF_DAY, &HOUR_OF_WEEK], tiles.len());
    assert_eq!(ranking, ["hour-of-week", "hour-of-day", "flat"]);
}

/// A busy evening tile and a steady one, watched for 8 days.
fn evening_store() -> (TempDir, TileId) {
    let tiles = tiles(2);
    let store = store(&tiles, 8 * DAY, |i, hour| match i {
        0 if evening(hour) => BUSY,
        0 => 0,
        _ => 1,
    });
    (store, tiles[0])
}

#[test]
fn the_hourly_reload_follows_a_daily_rhythm() {
    let (store, busy) = evening_store();
    let mut activity = Activity::open(store.path(), BandTiles::canvas(), 1.0).unwrap();
    let rates = Arc::new(RwLock::new(HourlyRates::empty()));
    let prior = ActivityPrior { rates: rates.clone(), fallback: Constant(1.0) };

    let (loaded, refit) = activity.hourly(mid_hour(8 * DAY + 19)).unwrap();
    assert!(refit.is_some(), "the first call fits a forecast");
    *rates.write().unwrap() = loaded;
    let at_evening = prior.expected_rate(busy, mid_hour(8 * DAY + 19));

    let (loaded, refit) = activity.hourly(mid_hour(9 * DAY + 7)).unwrap();
    assert!(refit.is_none(), "within the day the reload reads the same forecast");
    *rates.write().unwrap() = loaded;
    let at_morning = prior.expected_rate(busy, mid_hour(9 * DAY + 7));

    assert!(at_evening > 10.0 * at_morning, "{at_evening} vs {at_morning}");
    let unseen = TileId::new(2_000, 2_000);
    assert_eq!(prior.expected_rate(unseen, mid_hour(9 * DAY + 7)), 1.0);
}

/// The expected rate follows a line between hour midpoints, so it is continuous across the
/// hourly reload and starts rising the half hour before a busy hour.
#[test]
fn the_rate_blends_between_hours_instead_of_stepping() {
    let (store, busy) = evening_store();
    let mut activity = Activity::open(store.path(), BandTiles::canvas(), 1.0).unwrap();
    let first_evening = (8 * DAY..9 * DAY).find(|&hour| evening(hour)).unwrap();
    activity.hourly(mid_hour(first_evening - 2)).unwrap(); // fits the forecast before the evening
    let unix = |hour: u32, minutes: u64| ms(hour) / 1_000 + minutes * 60;
    let rate = |rates: &HourlyRates, hour, minutes| rates.rate(busy, unix(hour, minutes)).unwrap();

    let (before, _) = activity.hourly(unix(first_evening - 1, 0)).unwrap();
    let (evening, _) = activity.hourly(unix(first_evening, 0)).unwrap();
    let quiet = rate(&before, first_evening - 1, 30);
    let busy_rate = rate(&evening, first_evening, 30);
    assert!(busy_rate > 10.0 * quiet, "{busy_rate} vs {quiet}");

    // Rising through the half hour before the busy hour, halfway there at the boundary.
    let rising = [35, 45, 59].map(|minutes| rate(&before, first_evening - 1, minutes));
    assert!(quiet < rising[0] && rising[0] < rising[1] && rising[1] < rising[2], "{quiet} {rising:?}");
    let at_boundary = rate(&evening, first_evening, 0);
    let tolerance = 1e-3 * busy_rate;
    assert!((at_boundary - (quiet + busy_rate) / 2.0).abs() < tolerance, "{at_boundary}");
    assert!((rate(&before, first_evening - 1, 60) - at_boundary).abs() < tolerance);
}

#[test]
fn the_runtime_holds_three_hours_of_rates_per_tile() {
    let (store, _) = evening_store();
    let mut activity = Activity::open(store.path(), BandTiles::canvas(), 1.0).unwrap();
    activity.hourly(mid_hour(8 * DAY)).unwrap();
    let (rates, _) = activity.hourly(mid_hour(8 * DAY + 1)).unwrap();

    let canvas = usize::from(CANVAS_TILES).pow(2);
    assert_eq!(rates.heap_bytes(), 3 * canvas * size_of::<f32>());
}
