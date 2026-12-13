//! What the counts before a cutoff say about each tile, as shrunk rate [`Estimates`], and the
//! [`Predictor`]s that turn them into one expected rate.
//!
//! Every estimate is a Gamma–Poisson posterior mean, `(changes + k · parent) / (watched + k)`:
//! a bucket with little watched time leans on a coarser parent, and the coarsest, the tile's
//! mean, leans on the longitude band's prior from `wpa-temporal`, fitted to the same counts
//! and spread over the tiles the archive watches in that band.
//! The parents are estimated from the data, which makes this empirical Bayes. Buckets are in
//! UTC: each tile has its own, so a fixed time zone shift only relabels them.

use std::collections::HashMap;

use chrono::{DateTime, Datelike};
use wpa_contracts::TileId;
use wpa_temporal::{MAX_OBSERVATION_GAP_SECS, TemporalModel};

use crate::{BandTiles, Counts, DAY_HOURS, HOUR_SECS, Hour, WEEK_HOURS, mid_hour_unix};

const DAY_SECS: f64 = 86_400.0;
const WEEK_SECS: f64 = 7.0 * DAY_SECS;
const FOUR_WEEKS_SECS: f64 = 4.0 * WEEK_SECS;
const YEAR_SECS: f64 = 365.2425 * DAY_SECS;
const FOUR_WEEKS_HOURS: u32 = 4 * WEEK_HOURS;
/// Weeks of the year; the last absorbs the year's trailing day or two.
const WEEKS_PER_YEAR: usize = 52;
/// The epoch began on a Thursday; shifting by three days starts week buckets on Monday.
const EPOCH_WEEKDAY_HOURS: u32 = 3 * DAY_HOURS;

/// Watched time the band prior is worth before a tile's own mean outweighs it.
const MEAN_PSEUDO_SECS: f64 = HOUR_SECS as f64;
/// Watched time a bucket is worth before it outweighs its coarser parent: hour of day leans
/// on the mean through its first day, hour of week on hour of day through its first week, and
/// hour of 4 weeks on hour of week through its first 4 weeks.
const BUCKET_PSEUDO_SECS: f64 = HOUR_SECS as f64;
/// Decayed watched time the recent level is worth before it outweighs the long-run mean.
const TREND_PSEUDO_SECS: f64 = DAY_SECS;
/// Half-life of the trend's exponential weighting: a tile that starts or stops shows within days.
const TREND_HALF_LIFE_HOURS: f64 = 3.0 * DAY_HOURS as f64;
/// Changes a week-of-year bucket is worth before it outweighs the tile's average week.
const SEASON_PSEUDO_CHANGES: f64 = 1.0;

/// Shrunk estimates for one tile in one hour, from [`History::estimates`]. Rates are changes
/// per second watched; multipliers are 1 when there is no evidence either way.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Estimates {
    /// The longitude band's rate per tile.
    pub prior: f64,
    /// The tile's mean rate.
    pub mean: f64,
    pub hour_of_day: f64,
    /// Equal to `hour_of_day` until the tile has a week of watched time.
    pub hour_of_week: f64,
    /// Equal to `hour_of_week` until the tile has 4 weeks of watched time.
    pub hour_of_4_weeks: f64,
    /// The week of the year's level against the tile's average week, once it has a year.
    pub season: f64,
    /// The tile's recent level (exponentially weighted) against its long-run mean.
    pub trend: f64,
}

/// Turns a tile's [`Estimates`] for an hour into its expected changes per second.
pub trait Predictor: Sync {
    fn name(&self) -> &str;
    /// Always positive when every rate in `estimates` is.
    fn rate(&self, estimates: &Estimates) -> f64;
}

/// A predictor defined by a formula over the estimates.
pub struct Formula {
    pub name: &'static str,
    pub rate: fn(&Estimates) -> f64,
}

impl Predictor for Formula {
    fn name(&self) -> &str {
        self.name
    }

    fn rate(&self, estimates: &Estimates) -> f64 {
        (self.rate)(estimates)
    }
}

/// The tile's mean rate, ignoring time: the baseline every rhythm has to beat.
pub const FLAT: Formula = Formula { name: "flat", rate: |e| e.mean };
pub const HOUR_OF_DAY: Formula = Formula { name: "hour-of-day", rate: |e| e.hour_of_day };
pub const HOUR_OF_DAY_TREND: Formula =
    Formula { name: "hour-of-day+trend", rate: |e| e.hour_of_day * e.trend };
pub const HOUR_OF_WEEK: Formula = Formula { name: "hour-of-week", rate: |e| e.hour_of_week };
pub const HOUR_OF_WEEK_TREND: Formula =
    Formula { name: "hour-of-week+trend", rate: |e| e.hour_of_week * e.trend };
pub const HOUR_OF_4_WEEKS: Formula =
    Formula { name: "hour-of-4-weeks", rate: |e| e.hour_of_4_weeks };
pub const WEEK_OF_YEAR: Formula =
    Formula { name: "week-of-year", rate: |e| e.hour_of_week * e.season };

/// The built-in predictors, simplest first, so a tie goes to the simpler one.
pub static CANDIDATES: [&dyn Predictor; 7] = [
    &FLAT,
    &HOUR_OF_DAY,
    &HOUR_OF_DAY_TREND,
    &HOUR_OF_WEEK,
    &HOUR_OF_WEEK_TREND,
    &HOUR_OF_4_WEEKS,
    &WEEK_OF_YEAR,
];

/// Watched time per cyclic bucket.
#[derive(Clone)]
struct Buckets {
    day: [f64; DAY_HOURS as usize],
    week: [f64; WEEK_HOURS as usize],
    four_weeks: [f64; FOUR_WEEKS_HOURS as usize],
    year: [f64; WEEKS_PER_YEAR],
}

impl Buckets {
    fn new() -> Box<Self> {
        Box::new(Self {
            day: [0.0; _],
            week: [0.0; _],
            four_weeks: [0.0; _],
            year: [0.0; _],
        })
    }

    fn add(&mut self, slots: &Slots, secs: f64) {
        self.day[slots.day] += secs;
        self.week[slots.week] += secs;
        self.four_weeks[slots.four_weeks] += secs;
        self.year[slots.year] += secs;
    }
}

/// Where an hour falls in each cycle.
struct Slots {
    day: usize,
    week: usize,
    four_weeks: usize,
    year: usize,
}

impl Slots {
    fn of(hour: Hour) -> Self {
        let shifted = hour + EPOCH_WEEKDAY_HOURS;
        let date = DateTime::from_timestamp(mid_hour_unix(hour) as i64, 0).expect("hour within chrono's range");
        Self {
            day: (hour % DAY_HOURS) as usize,
            week: (shifted % WEEK_HOURS) as usize,
            four_weeks: (shifted % FOUR_WEEKS_HOURS) as usize,
            year: (date.ordinal0() as usize / 7).min(WEEKS_PER_YEAR - 1),
        }
    }

    /// The hour's bucket in each cycle, numbered across all four: day, week, 4 weeks, year.
    fn keys(&self) -> [u16; 4] {
        const WEEK: usize = DAY_HOURS as usize;
        const FOUR_WEEKS: usize = WEEK + WEEK_HOURS as usize;
        const YEAR: usize = FOUR_WEEKS + FOUR_WEEKS_HOURS as usize;
        [self.day, WEEK + self.week, FOUR_WEEKS + self.four_weeks, YEAR + self.year].map(|key| key as u16)
    }
}

/// A tile's changes per cyclic bucket ([`Slots::keys`]), holding only the buckets with any,
/// in key order: most tiles change in a few hours, and all 916 buckets would cost 3.7 KB a
/// tile, gigabytes over a shard's million painted tiles.
#[derive(Default)]
struct Changes(Vec<(u16, u32)>);

impl Changes {
    fn add(&mut self, slots: &Slots, changes: u32) {
        for key in slots.keys() {
            match self.0.binary_search_by_key(&key, |&(key, _)| key) {
                Ok(at) => self.0[at].1 += changes,
                Err(at) => self.0.insert(at, (key, changes)),
            }
        }
    }

    fn get(&self, key: u16) -> u32 {
        self.0.binary_search_by_key(&key, |&(key, _)| key).map_or(0, |at| self.0[at].1)
    }
}

/// One tile's changes before the cutoff.
struct TileHistory {
    /// The hour the tile was first seen: it is watched from then on.
    first: Hour,
    changes: Changes,
    total: u64,
    /// Changes weighted by `decay`.
    recent: f64,
}

/// Every tile's counts before a cutoff hour, from [`fit`](Self::fit).
///
/// Holds about 60 bytes per tile seen, and 8 per bucket a tile changed in.
pub struct History {
    cutoff: Hour,
    /// The first watched hour.
    first: Hour,
    exposure: Box<Buckets>,
    /// For each hour from `first` to the cutoff: the seconds watched from then on, plain and
    /// weighted by `decay`, so a tile seen late is only exposed from its first hour.
    exposure_from: Vec<(f64, f64)>,
    tiles: HashMap<TileId, TileHistory>,
    prior: TemporalModel,
    bands: BandTiles,
}

impl History {
    /// Aggregate `counts` before `cutoff`, for an archive watching `bands`. Changes in hours
    /// nobody watched are dropped: they are what the first poll after downtime found, which
    /// says when, not how often.
    pub fn fit(counts: &Counts, cutoff: Hour, bands: &BandTiles) -> Self {
        let watched = &counts.watched;
        let first = watched.hours().start;
        let hours = first..watched.hours().end.min(cutoff).max(first);
        let mut prior = TemporalModel::new();
        let mut exposure = Buckets::new();
        for hour in hours.clone() {
            let secs = watched.secs(hour);
            if secs > 0 {
                exposure.add(&Slots::of(hour), f64::from(secs));
                watch(&mut prior, hour, secs);
            }
        }
        let mut exposure_from = vec![(0.0, 0.0); hours.len() + 1];
        for hour in hours.rev() {
            let (i, secs) = ((hour - first) as usize, f64::from(watched.secs(hour)));
            let (plain, decayed) = exposure_from[i + 1];
            exposure_from[i] = (plain + secs, decayed + secs * decay(cutoff, hour));
        }

        let mut tiles = HashMap::<TileId, TileHistory>::new();
        for count in counts.records.iter().filter(|count| count.hour < cutoff) {
            let tile = tiles.entry(count.tile).or_insert_with(|| TileHistory {
                first: count.hour,
                changes: Changes::default(),
                total: 0,
                recent: 0.0,
            });
            tile.first = tile.first.min(count.hour);
            if count.changes == 0 || watched.secs(count.hour) == 0 {
                continue;
            }
            tile.changes.add(&Slots::of(count.hour), count.changes);
            tile.total += u64::from(count.changes);
            tile.recent += f64::from(count.changes) * decay(cutoff, count.hour);
            for _ in 0..count.changes {
                prior.record(count.tile, mid_hour_unix(count.hour));
            }
        }
        for tile in tiles.values_mut() {
            tile.changes.0.shrink_to_fit();
        }
        Self { cutoff, first, exposure, exposure_from, tiles, prior, bands: bands.clone() }
    }

    /// The hour this history ends before.
    pub fn cutoff(&self) -> Hour {
        self.cutoff
    }

    /// Every tile seen before the cutoff, in row-major order.
    pub fn tiles(&self) -> Vec<TileId> {
        let mut tiles: Vec<_> = self.tiles.keys().copied().collect();
        tiles.sort_by_key(|tile| tile.index());
        tiles
    }

    /// What the history says about `tile` during `hour` (at or after the cutoff). A tile never
    /// seen gets the band prior throughout.
    pub fn estimates(&self, tile: TileId, hour: Hour) -> Estimates {
        let prior = self.bands.prior(&self.prior, tile, mid_hour_unix(hour));
        let Some(history) = self.tiles.get(&tile) else {
            return Estimates {
                prior,
                mean: prior,
                hour_of_day: prior,
                hour_of_week: prior,
                hour_of_4_weeks: prior,
                season: 1.0,
                trend: 1.0,
            };
        };
        let since = history.first.saturating_sub(self.first) as usize;
        let (watched, recent_watched) = self.exposure_from.get(since).copied().unwrap_or_default();
        let all_watched = self.exposure_from[0].0;
        // The tile saw this share of every bucket's watched time, assuming even coverage.
        let share = if all_watched > 0.0 { watched / all_watched } else { 0.0 };
        let (slots, exposure) = (Slots::of(hour), &self.exposure);
        let [day, week, four_weeks, year] = slots.keys().map(|key| history.changes.get(key));
        let shrink = |count: u32, secs: f64, parent: f64| {
            (f64::from(count) + BUCKET_PSEUDO_SECS * parent) / (share * secs + BUCKET_PSEUDO_SECS)
        };

        let mean = (history.total as f64 + MEAN_PSEUDO_SECS * prior) / (watched + MEAN_PSEUDO_SECS);
        let hour_of_day = shrink(day, exposure.day[slots.day], mean);
        let hour_of_week = match watched >= WEEK_SECS {
            true => shrink(week, exposure.week[slots.week], hour_of_day),
            false => hour_of_day,
        };
        let hour_of_4_weeks = match watched >= FOUR_WEEKS_SECS {
            true => shrink(four_weeks, exposure.four_weeks[slots.four_weeks], hour_of_week),
            false => hour_of_week,
        };
        let season = match watched >= YEAR_SECS {
            true => {
                let expected = history.total as f64 * exposure.year[slots.year] / all_watched;
                (f64::from(year) + SEASON_PSEUDO_CHANGES)
                    / (expected + SEASON_PSEUDO_CHANGES)
            }
            false => 1.0,
        };
        let recent =
            (history.recent + TREND_PSEUDO_SECS * mean) / (recent_watched + TREND_PSEUDO_SECS);
        Estimates {
            prior,
            mean,
            hour_of_day,
            hour_of_week,
            hour_of_4_weeks,
            season,
            trend: recent / mean,
        }
    }
}

/// The weight of `hour` in the trend at `cutoff`: half every `TREND_HALF_LIFE_HOURS`.
fn decay(cutoff: Hour, hour: Hour) -> f64 {
    let age = f64::from(cutoff - hour) - 0.5;
    0.5_f64.powf(age / TREND_HALF_LIFE_HOURS)
}

/// Tell the band prior that `secs` of `hour` were watched, as polls close enough together
/// to count.
fn watch(prior: &mut TemporalModel, hour: Hour, secs: u32) {
    let start = u64::from(hour) * HOUR_SECS;
    let end = start + u64::from(secs);
    for at in (start..end).step_by(MAX_OBSERVATION_GAP_SECS as usize).chain([end]) {
        prior.observe(at);
    }
}
