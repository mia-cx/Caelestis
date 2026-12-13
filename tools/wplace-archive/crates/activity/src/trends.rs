//! Roll the hourly counts up into the trend dataset of a timelapse directory; the format is
//! [`wpa_codec::trends`].

use std::collections::{BTreeMap, BTreeSet};
use std::collections::btree_map::Entry;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, ensure};
use chrono::{Datelike, Days, Months, NaiveDate};
use serde::de::DeserializeOwned;
use wpa_codec::trends::{
    FORMAT, Grain, HOURLY_HOURS, INDEX, Measure, PIXEL_COUNTS, Period, TrendIndex, area_at, area_index,
    area_path, block_path, blocks_per_side, decode_pixel_counts, decode_rows, encode_rows,
};
use wpa_contracts::TileId;
use wpa_pyramid::{PageId, TOP};

use crate::counts::{sync_dir, write_atomically};
use crate::{CountStore, DAY_HOURS, HOUR_MS, HOUR_SECS, Hour, Watched};

/// Days since the Unix epoch.
type Day = u32;

const DAY_MS: u64 = DAY_HOURS as u64 * HOUR_SECS * 1_000;
/// 1970-01-01 in days from 0001-01-01, chrono's day count.
const EPOCH_CE: i32 = 719_163;
/// Day–tile totals held in memory before they are written out: about 50 MB, so a first
/// rollup over a long history writes as it goes.
const FLUSH_DAY_TILES: usize = 1 << 20;
/// The list of a batch being installed, so a crash part-way is finished by the next rollup.
/// No extension, so the publisher never uploads it.
const PENDING: &str = "trends/.pending";
/// Appended to a staged file's name; the publisher uploads only `.bin` and `.json`.
const STAGED: &str = ".trends-tmp";

/// Bring `out`'s trend dataset up to date with `store`'s synced activity counts
/// ([`CountStore::read_blocks`]) and the pixel counts the encoder left in `out`
/// ([`PIXEL_COUNTS`]): add what is new since the last rollup to its periods, rewriting only
/// the block files that gained counts, then refresh every period's watched time and rewrite
/// the index if it changed. Writes nothing when there is nothing to count. Writes are staged
/// and installed as a batch, index last, so an interrupted rollup is finished by the next one
/// and never counted twice; pixel count files already counted are then deleted.
pub fn roll_up_trends(store: &Path, out: &Path) -> anyhow::Result<()> {
    finish_trends(out)?;
    let mut index = read_trend_index(out)?.unwrap_or_default();
    ensure!(
        index.format == FORMAT,
        "{} holds format {} trends; delete them to roll up again",
        out.display(),
        index.format
    );
    let watched = Watched::load(store)?;
    let (mut days, mut hours, mut held) = (DayTiles::new(), HourTiles::new(), 0);
    // The hourly periods may lag the rest (a dataset from before they existed): the counts
    // between go to them alone.
    let from = index.counts_offset.min(index.hours_offset);
    let keeps_counts = CountStore::read_blocks(store, from, |block, after| {
        let (to_days, to_hours) = (after > index.counts_offset, after > index.hours_offset);
        for count in block.iter().filter(|count| count.changes > 0) {
            let changes = u64::from(count.changes);
            let mut add = |tiles: &mut BTreeMap<u32, u64>| match tiles.entry(count.tile.index()) {
                Entry::Occupied(mut total) => *total.get_mut() += changes,
                Entry::Vacant(total) => {
                    total.insert(changes);
                    held += 1;
                }
            };
            if to_days {
                add(days.entry(count.hour / DAY_HOURS).or_default());
            }
            if to_hours {
                add(hours.entry(count.hour).or_default());
            }
        }
        index.counts_offset = index.counts_offset.max(after);
        index.hours_offset = index.hours_offset.max(after);
        if held >= FLUSH_DAY_TILES {
            let days = [(Measure::Changes, std::mem::take(&mut days))];
            commit(out, &mut index, &days, &std::mem::take(&mut hours), &watched)?;
            held = 0;
        }
        Ok(())
    })?;
    let pixel_files = pixel_count_files(out)?;
    let (mut pixels, mut overpaints) = (DayTiles::new(), DayTiles::new());
    let counted = index.pixels_offset;
    for (n, path) in pixel_files.iter().filter(|(n, _)| *n > counted) {
        let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
        for count in decode_pixel_counts(&bytes).with_context(|| format!("reading {}", path.display()))? {
            *pixels.entry(count.day).or_default().entry(count.tile).or_default() += u64::from(count.pixels);
            *overpaints.entry(count.day).or_default().entry(count.tile).or_default() += u64::from(count.overpaints);
        }
        index.pixels_offset = *n;
    }
    if let Some(&first) = pixels.keys().next() {
        let from = u64::from(first) * DAY_MS;
        index.pixels_from_ms = Some(index.pixels_from_ms.map_or(from, |known| known.min(from)));
    }
    if keeps_counts || !pixel_files.is_empty() {
        let measures = [(Measure::Changes, days), (Measure::Pixels, pixels), (Measure::Overpaints, overpaints)];
        commit(out, &mut index, &measures, &hours, &watched)?;
    }
    for (_, path) in pixel_files.iter().filter(|(n, _)| *n <= index.pixels_offset) {
        fs::remove_file(path).with_context(|| format!("deleting {}", path.display()))?;
    }
    Ok(())
}

/// `out`'s trend index, if it has one.
pub fn read_trend_index(out: &Path) -> anyhow::Result<Option<TrendIndex>> {
    read_json(&out.join(INDEX))
}

/// Every area counting more than zero of `measure` at `level` in one period of `out`'s trend
/// dataset.
pub fn read_trend_level(
    out: &Path,
    measure: Measure,
    grain: Grain,
    period: &str,
    level: u8,
) -> anyhow::Result<BTreeMap<PageId, u64>> {
    let side = blocks_per_side(level);
    let mut areas = BTreeMap::new();
    for by in 0..side {
        for bx in 0..side {
            let rows = read_rows(&out.join(block_path(measure, grain, period, level, bx, by)))?;
            areas.extend(rows.into_iter().map(|(area, count)| (area_at(level, area), count)));
        }
    }
    Ok(areas)
}

/// A measure per day, then per tile index.
type DayTiles = BTreeMap<Day, BTreeMap<u32, u64>>;
/// Changes per hour, then per tile index.
type HourTiles = BTreeMap<Hour, BTreeMap<u32, u64>>;

/// The pixel count files in `out`, by number, ascending.
fn pixel_count_files(out: &Path) -> anyhow::Result<Vec<(u64, PathBuf)>> {
    let dir = out.join(PIXEL_COUNTS);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("listing {}", dir.display())),
    };
    let mut files = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if let Some(n) = path.file_name().and_then(|name| name.to_str()?.strip_suffix(".bin")?.parse().ok()) {
            files.push((n, path));
        }
    }
    files.sort();
    Ok(files)
}

/// Add each measure's days, and the changes of each hour, to every period and level they fall
/// in, refresh the watched time, drop the hours past the horizon ([`HOURLY_HOURS`]), and
/// install the result with the index as it stands.
fn commit(
    out: &Path,
    index: &mut TrendIndex,
    measures: &[(Measure, DayTiles)],
    hours: &HourTiles,
    watched: &Watched,
) -> anyhow::Result<()> {
    let mut batch = Batch::default();
    for (measure, days) in measures {
        for grain in Grain::DAYS {
            let mut periods = BTreeMap::<Day, (Span, BTreeMap<u32, u64>)>::new();
            for (&day, tiles) in days {
                let span = Span::of(grain, day);
                let (_, sum) = periods.entry(span.start).or_insert_with(|| (span, BTreeMap::new()));
                for (&tile, &count) in tiles {
                    *sum.entry(tile).or_default() += count;
                }
            }
            for (span, tiles) in periods.into_values() {
                stage_period(out, &mut batch, *measure, grain, &span.key, &tiles)?;
                *span.period(index.periods_mut(grain)).total_mut(*measure) += tiles.values().sum::<u64>();
            }
        }
    }
    let latest = hours.keys().last().copied().into_iter().chain(watched.hours().last()).max();
    let horizon = latest.map_or(0, |latest| (latest + 1).saturating_sub(HOURLY_HOURS));
    for (&hour, tiles) in hours.range(horizon..) {
        let key = hour_key(hour);
        stage_period(out, &mut batch, Measure::Changes, Grain::Hour, &key, tiles)?;
        let start_ms = u64::from(hour) * HOUR_MS;
        period_at(&mut index.hour, &key, start_ms, start_ms + HOUR_MS).changes += tiles.values().sum::<u64>();
    }
    set_watched(index, watched, horizon);
    let horizon_ms = u64::from(horizon) * HOUR_MS;
    index.hour.retain(|period| period.start_ms >= horizon_ms);
    let bytes = serde_json::to_vec(index)?;
    if !batch.paths.is_empty() || fs::read(out.join(INDEX)).ok().as_deref() != Some(&bytes[..]) {
        batch.stage(out, INDEX.to_owned(), &bytes)?;
        batch.install(out)?;
    }
    delete_hours_before(out, horizon)
}

/// Delete the hourly periods before `hour`, which the installed index no longer lists. They
/// are found by listing, so the ones a crash left after an earlier index dropped them go too.
fn delete_hours_before(out: &Path, hour: Hour) -> anyhow::Result<()> {
    let dir = out.join("trends").join(Grain::Hour.name());
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).with_context(|| format!("listing {}", dir.display())),
    };
    // Keys are fixed-width UTC times, so they order as the hours do.
    let horizon = hour_key(hour);
    for entry in entries {
        let path = entry?.path();
        if path.file_name().and_then(|name| name.to_str()).is_some_and(|key| key < horizon.as_str()) {
            fs::remove_dir_all(&path).with_context(|| format!("deleting {}", path.display()))?;
        }
    }
    Ok(())
}

/// Stage `measure`'s `tiles` added to every level's blocks of one period.
fn stage_period(
    out: &Path,
    batch: &mut Batch,
    measure: Measure,
    grain: Grain,
    key: &str,
    tiles: &BTreeMap<u32, u64>,
) -> anyhow::Result<()> {
    for level in 0..=TOP {
        let mut blocks = BTreeMap::<String, BTreeMap<u32, u64>>::new();
        for (&tile, &count) in tiles.iter().filter(|(_, count)| **count > 0) {
            let tile = TileId::from_index(tile);
            let area = PageId::new(level, tile.x >> level, tile.y >> level);
            let block = blocks.entry(area_path(measure, grain, key, area)).or_default();
            *block.entry(area_index(area)).or_default() += count;
        }
        for (path, added) in blocks {
            let mut rows = read_rows(&out.join(&path))?;
            for (area, count) in added {
                *rows.entry(area).or_default() += count;
            }
            batch.stage(out, path, &encode_rows(rows))?;
        }
    }
    Ok(())
}

/// An hour's period key: `2026-12-09T14`, in UTC.
fn hour_key(hour: Hour) -> String {
    let day = Span::of(Grain::Day, hour / DAY_HOURS).key;
    format!("{day}T{:02}", hour % DAY_HOURS)
}

/// The period of `periods` (ascending by start) starting at `start_ms`, added if missing.
fn period_at<'a>(periods: &'a mut Vec<Period>, key: &str, start_ms: u64, end_ms: u64) -> &'a mut Period {
    let at = periods.binary_search_by_key(&start_ms, |period| period.start_ms).unwrap_or_else(|at| {
        let period = Period {
            key: key.to_owned(),
            start_ms,
            end_ms,
            watched_secs: 0,
            changes: 0,
            pixels: 0,
            overpaints: 0,
        };
        periods.insert(at, period);
        at
    });
    &mut periods[at]
}

/// Set every period's watched seconds from `watched`, adding the periods it covers: hours from
/// `horizon` on.
fn set_watched(index: &mut TrendIndex, watched: &Watched, horizon: Hour) {
    for period in &mut index.hour {
        period.watched_secs = 0;
    }
    for hour in watched.hours().filter(|&hour| hour >= horizon) {
        let secs = u64::from(watched.secs(hour));
        if secs > 0 {
            let start_ms = u64::from(hour) * HOUR_MS;
            period_at(&mut index.hour, &hour_key(hour), start_ms, start_ms + HOUR_MS).watched_secs = secs;
        }
    }
    let mut daily = BTreeMap::<Day, u64>::new();
    for hour in watched.hours() {
        *daily.entry(hour / DAY_HOURS).or_default() += u64::from(watched.secs(hour));
    }
    for grain in Grain::DAYS {
        let mut spans = BTreeMap::<Day, (Span, u64)>::new();
        for (&day, &secs) in daily.iter().filter(|(_, secs)| **secs > 0) {
            let span = Span::of(grain, day);
            spans.entry(span.start).or_insert((span, 0)).1 += secs;
        }
        let periods = index.periods_mut(grain);
        for period in periods.iter_mut() {
            period.watched_secs = 0;
        }
        for (span, secs) in spans.into_values() {
            span.period(periods).watched_secs = secs;
        }
    }
}

/// One period of a grain: days `start..end`, named `key`.
struct Span {
    start: Day,
    end: Day,
    key: String,
}

impl Span {
    /// The period of `grain`, one of [`Grain::DAYS`], holding `day`, in UTC; weeks are ISO
    /// weeks.
    fn of(grain: Grain, day: Day) -> Self {
        let date = NaiveDate::from_num_days_from_ce_opt(EPOCH_CE + day as i32)
            .expect("days since the epoch within chrono's range");
        let (year, month) = (date.year(), date.month());
        let (start, end, key) = match grain {
            Grain::Hour => unreachable!("hours aren't whole days"),
            Grain::Day =>(date, date + Days::new(1), format!("{year:04}-{month:02}-{:02}", date.day())),
            Grain::Week => {
                let monday = date - Days::new(date.weekday().num_days_from_monday().into());
                let week = date.iso_week();
                (monday, monday + Days::new(7), format!("{:04}-W{:02}", week.year(), week.week()))
            }
            Grain::Month => {
                let first = date.with_day(1).expect("every month has a first");
                (first, first + Months::new(1), format!("{year:04}-{month:02}"))
            }
            Grain::Year => {
                let first = NaiveDate::from_ymd_opt(year, 1, 1).expect("every year has a first");
                (first, first + Months::new(12), format!("{year:04}"))
            }
        };
        let day = |date: NaiveDate| (date.num_days_from_ce() - EPOCH_CE) as Day;
        Self { start: day(start), end: day(end), key }
    }

    /// This period's entry in `periods` (ascending by start), added if missing.
    fn period<'a>(&self, periods: &'a mut Vec<Period>) -> &'a mut Period {
        let (start_ms, end_ms) = (u64::from(self.start) * DAY_MS, u64::from(self.end) * DAY_MS);
        period_at(periods, &self.key, start_ms, end_ms)
    }
}

/// Files staged beside their destinations, installed together.
#[derive(Default)]
struct Batch {
    paths: Vec<String>,
}

impl Batch {
    fn stage(&mut self, out: &Path, path: String, bytes: &[u8]) -> anyhow::Result<()> {
        let staged = staged(&out.join(&path));
        fs::create_dir_all(staged.parent().expect("trend files sit in a directory"))?;
        let write = || -> std::io::Result<()> {
            let mut file = File::create(&staged)?;
            file.write_all(bytes)?;
            file.sync_data()
        };
        write().with_context(|| format!("staging {}", staged.display()))?;
        self.paths.push(path);
        Ok(())
    }

    /// Record what is staged, then install it in staging order. The staged files, and every
    /// directory made for them, are durable first, so the record never names a lost one.
    fn install(self, out: &Path) -> anyhow::Result<()> {
        let mut dirs = BTreeSet::new();
        for path in &self.paths {
            let path = out.join(path);
            dirs.extend(path.ancestors().skip(1).take_while(|dir| dir.starts_with(out)).map(Path::to_owned));
        }
        for dir in &dirs {
            sync_dir(dir)?;
        }
        write_atomically(&out.join(PENDING), &serde_json::to_vec(&self.paths)?)?;
        finish_trends(out)
    }
}

fn staged(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(STAGED);
    name.into()
}

/// Install the batch of trend files a rollup into `out` recorded, if one was left part-way,
/// exactly as the next rollup would; with none pending it does nothing. Call it before reading
/// the trend dataset, so a rollup cut short is never read half-installed. The installs are
/// durable before the record goes, and with it whatever the caller then deletes as counted.
pub fn finish_trends(out: &Path) -> anyhow::Result<()> {
    let pending = out.join(PENDING);
    let Some(paths) = read_json::<Vec<String>>(&pending)? else {
        return Ok(());
    };
    let mut dirs = BTreeSet::new();
    for path in paths {
        let path = out.join(path);
        match fs::rename(staged(&path), &path) {
            Ok(()) => {}
            // Installed before the interruption.
            Err(error) if error.kind() == ErrorKind::NotFound && path.is_file() => {}
            Err(error) => return Err(error).with_context(|| format!("installing {}", path.display())),
        }
        dirs.insert(path.parent().expect("trend files sit in a directory").to_owned());
    }
    for dir in &dirs {
        sync_dir(dir)?;
    }
    fs::remove_file(&pending).with_context(|| format!("clearing {}", pending.display()))?;
    // The next rollup reuses the staged names. Its files must never meet this list.
    sync_dir(pending.parent().expect("the pending list is in trends/"))
}

/// A block file's rows by area index; none if it doesn't exist.
fn read_rows(path: &Path) -> anyhow::Result<BTreeMap<u32, u64>> {
    match fs::read(path) {
        Ok(bytes) => Ok(decode_rows(&bytes).with_context(|| format!("reading {}", path.display()))?.into_iter().collect()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

fn read_json<T: DeserializeOwned>(path: &Path) -> anyhow::Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .with_context(|| format!("reading {}", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A batch left part-way, one file installed and one still staged, is finished: both end
    /// up installed and the record cleared. Finishing again, with nothing pending, does nothing.
    #[test]
    fn finishing_installs_a_batch_left_part_way() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path();
        let [installed, staged_only] = ["trends/a.bin", "trends/b.bin"].map(|path| out.join(path));
        fs::create_dir_all(out.join("trends")).unwrap();
        fs::write(&installed, "a").unwrap();
        fs::write(staged(&staged_only), "b").unwrap();
        fs::write(out.join(PENDING), r#"["trends/a.bin","trends/b.bin"]"#).unwrap();

        finish_trends(out).unwrap();
        assert_eq!([fs::read(&installed).unwrap(), fs::read(&staged_only).unwrap()], [b"a", b"b"]);
        assert!(!out.join(PENDING).exists() && !staged(&staged_only).exists());

        finish_trends(out).unwrap();
        assert_eq!(fs::read(&staged_only).unwrap(), b"b");
    }
}
