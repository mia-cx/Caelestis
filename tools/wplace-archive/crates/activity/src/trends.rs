//! Roll the hourly counts up into the trend dataset of a timelapse directory; the format is
//! [`wpa_codec::trends`].

use std::collections::BTreeMap;
use std::collections::btree_map::Entry;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use anyhow::{Context, ensure};
use chrono::{Datelike, Days, Months, NaiveDate};
use serde::de::DeserializeOwned;
use wpa_codec::trends::{
    FORMAT, Grain, INDEX, Period, TrendIndex, area_at, area_index, area_path, block_path,
    blocks_per_side, decode_rows, encode_rows,
};
use wpa_contracts::TileId;
use wpa_pyramid::{PageId, TOP};

use crate::counts::write_atomically;
use crate::{CountStore, DAY_HOURS, HOUR_SECS, Watched};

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
/// ([`CountStore::read_blocks`]): add the hourly counts since the last rollup to their
/// periods, rewriting only the block files that gained changes, then refresh every period's
/// watched time and rewrite the index if it changed. Writes nothing when the store keeps no
/// counts. Writes are staged and installed as a batch, index last, so an interrupted rollup
/// is finished by the next one and never counted twice.
pub fn roll_up_trends(store: &Path, out: &Path) -> anyhow::Result<()> {
    finish(out)?;
    let mut index = read_trend_index(out)?.unwrap_or_default();
    ensure!(
        index.format == FORMAT,
        "{} holds format {} trends; delete them to roll up again",
        out.display(),
        index.format
    );
    let watched = Watched::load(store)?;
    let (mut days, mut held, mut offset) = (DayTiles::new(), 0, index.counts_offset);
    let keeps_counts = CountStore::read_blocks(store, offset, |block, after| {
        for count in block.iter().filter(|count| count.changes > 0) {
            let changes = u64::from(count.changes);
            match days.entry(count.hour / DAY_HOURS).or_default().entry(count.tile.index()) {
                Entry::Occupied(mut total) => *total.get_mut() += changes,
                Entry::Vacant(total) => {
                    total.insert(changes);
                    held += 1;
                }
            }
        }
        offset = after;
        if held >= FLUSH_DAY_TILES {
            commit(out, &mut index, &std::mem::take(&mut days), offset, &watched)?;
            held = 0;
        }
        Ok(())
    })?;
    if !keeps_counts {
        return Ok(());
    }
    commit(out, &mut index, &days, offset, &watched)
}

/// `out`'s trend index, if it has one.
pub fn read_trend_index(out: &Path) -> anyhow::Result<Option<TrendIndex>> {
    read_json(&out.join(INDEX))
}

/// Every area with changes at `level` in one period of `out`'s trend dataset.
pub fn read_trend_level(
    out: &Path,
    grain: Grain,
    period: &str,
    level: u8,
) -> anyhow::Result<BTreeMap<PageId, u64>> {
    let side = blocks_per_side(level);
    let mut areas = BTreeMap::new();
    for by in 0..side {
        for bx in 0..side {
            let rows = read_rows(&out.join(block_path(grain, period, level, bx, by)))?;
            areas.extend(rows.into_iter().map(|(area, changes)| (area_at(level, area), changes)));
        }
    }
    Ok(areas)
}

/// Changes per day, then per tile index.
type DayTiles = BTreeMap<Day, BTreeMap<u32, u64>>;

/// Add `days` to every period and level they fall in, refresh the watched time, and install
/// the result with the index recording `offset`.
fn commit(
    out: &Path,
    index: &mut TrendIndex,
    days: &DayTiles,
    offset: u64,
    watched: &Watched,
) -> anyhow::Result<()> {
    let mut batch = Batch::default();
    for grain in Grain::ALL {
        let mut periods = BTreeMap::<Day, (Span, BTreeMap<u32, u64>)>::new();
        for (&day, tiles) in days {
            let span = Span::of(grain, day);
            let (_, sum) = periods.entry(span.start).or_insert_with(|| (span, BTreeMap::new()));
            for (&tile, &changes) in tiles {
                *sum.entry(tile).or_default() += changes;
            }
        }
        for (span, tiles) in periods.into_values() {
            for level in 0..=TOP {
                let mut blocks = BTreeMap::<String, BTreeMap<u32, u64>>::new();
                for (&tile, &changes) in &tiles {
                    let tile = TileId::from_index(tile);
                    let area = PageId::new(level, tile.x >> level, tile.y >> level);
                    let block = blocks.entry(area_path(grain, &span.key, area)).or_default();
                    *block.entry(area_index(area)).or_default() += changes;
                }
                for (path, added) in blocks {
                    let mut rows = read_rows(&out.join(&path))?;
                    for (area, changes) in added {
                        *rows.entry(area).or_default() += changes;
                    }
                    batch.stage(out, path, &encode_rows(rows))?;
                }
            }
            span.period(index.periods_mut(grain)).changes += tiles.values().sum::<u64>();
        }
    }
    set_watched(index, watched);
    index.counts_offset = offset;
    let bytes = serde_json::to_vec(index)?;
    if batch.paths.is_empty() && fs::read(out.join(INDEX)).ok().as_deref() == Some(&bytes[..]) {
        return Ok(());
    }
    batch.stage(out, INDEX.to_owned(), &bytes)?;
    batch.install(out)
}

/// Set every period's watched seconds from `watched`, adding the periods it covers.
fn set_watched(index: &mut TrendIndex, watched: &Watched) {
    let mut daily = BTreeMap::<Day, u64>::new();
    for hour in watched.hours() {
        *daily.entry(hour / DAY_HOURS).or_default() += u64::from(watched.secs(hour));
    }
    for grain in Grain::ALL {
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
    /// The period of `grain` holding `day`, in UTC; weeks are ISO weeks.
    fn of(grain: Grain, day: Day) -> Self {
        let date = NaiveDate::from_num_days_from_ce_opt(EPOCH_CE + day as i32)
            .expect("days since the epoch within chrono's range");
        let (year, month) = (date.year(), date.month());
        let (start, end, key) = match grain {
            Grain::Day => (date, date + Days::new(1), format!("{year:04}-{month:02}-{:02}", date.day())),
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
        let start_ms = u64::from(self.start) * DAY_MS;
        let at = periods.binary_search_by_key(&start_ms, |period| period.start_ms).unwrap_or_else(|at| {
            let period = Period {
                key: self.key.clone(),
                start_ms,
                end_ms: u64::from(self.end) * DAY_MS,
                watched_secs: 0,
                changes: 0,
            };
            periods.insert(at, period);
            at
        });
        &mut periods[at]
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
        fs::write(&staged, bytes).with_context(|| format!("staging {}", staged.display()))?;
        self.paths.push(path);
        Ok(())
    }

    /// Record what is staged, then install it in staging order.
    fn install(self, out: &Path) -> anyhow::Result<()> {
        write_atomically(&out.join(PENDING), &serde_json::to_vec(&self.paths)?)?;
        finish(out)
    }
}

fn staged(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(STAGED);
    name.into()
}

/// Install the batch a rollup recorded, if one was left part-way.
fn finish(out: &Path) -> anyhow::Result<()> {
    let pending = out.join(PENDING);
    let Some(paths) = read_json::<Vec<String>>(&pending)? else {
        return Ok(());
    };
    for path in paths {
        let path = out.join(path);
        match fs::rename(staged(&path), &path) {
            Ok(()) => {}
            // Installed before the interruption.
            Err(error) if error.kind() == ErrorKind::NotFound && path.is_file() => {}
            Err(error) => return Err(error).with_context(|| format!("installing {}", path.display())),
        }
    }
    fs::remove_file(&pending).with_context(|| format!("clearing {}", pending.display()))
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
