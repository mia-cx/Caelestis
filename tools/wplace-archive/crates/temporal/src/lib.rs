//! **wpa-temporal** — hour/day/week activity model per region (bonus dataset)
//!
//! Delegate model: opus-5.5
//!
//! Learns when each longitude band of the canvas is active, by hour of day, day of week and
//! week of year in that band's local solar time. Feeds `schedule` through
//! [`TemporalModel::expected_rate`] and exports the learned buckets as the
//! "when is a region active" dataset through [`TemporalModel::snapshot`].
//!
//! Rates are smoothed estimates, never zero: a bucket with little data leans on its region's
//! average, and a region with little data leans on [`PRIOR_RATE_PER_TILE`], so a cold tile is
//! still polled eventually.
//!
//! Rates are changes per second *watched*: the caller reports every poll with
//! [`TemporalModel::observe`], and time between polls counts only when they are at most
//! [`MAX_OBSERVATION_GAP_SECS`] apart. Quiet polling lowers a region's rate, and downtime
//! between runs doesn't dilute it.
//!
//! [`TemporalModel`] implements serde's `Serialize` and `Deserialize`, so a caller can save
//! what it has learned and reload it after a restart.

use chrono::{DateTime, Datelike, Timelike};
use serde::{Deserialize, Serialize};
use wpa_contracts::{CANVAS_TILES, TileId};

/// Longitude bands the canvas is split into. Each spans 11.25° (45 minutes of solar time).
pub const REGIONS: usize = 32;

/// Expected change events per second for a tile the model knows nothing about: one a week.
pub const PRIOR_RATE_PER_TILE: f64 = 1.0 / WEEK_SECS;

const COLUMNS_PER_REGION: usize = CANVAS_TILES as usize / REGIONS;
const TILES_PER_REGION: f64 = (COLUMNS_PER_REGION * CANVAS_TILES as usize) as f64;

const HOUR_SECS: f64 = 3_600.0;
const DAY_SECS: i64 = 86_400;
const WEEK_SECS: f64 = 7.0 * DAY_SECS as f64;
const DAYS_PER_YEAR: f64 = 365.2425;
const YEAR_SECS: f64 = DAYS_PER_YEAR * DAY_SECS as f64;
const HOURS_PER_WEEK: usize = 24 * 7;
/// Weeks of the year; the last one absorbs the year's trailing one or two days.
const WEEKS_PER_YEAR: usize = 52;

/// Observation time a region average is worth before its own data outweighs the prior.
const REGION_PSEUDO_SECS: f64 = DAY_SECS as f64;
/// Observation time a bucket is worth before its own data outweighs the region average.
const BUCKET_PSEUDO_SECS: f64 = HOUR_SECS;
/// The longest gap between two observations that still counts as watched time. A longer gap
/// means the archiver wasn't running.
pub const MAX_OBSERVATION_GAP_SECS: u64 = 5 * 60;

/// Learned change counts per region, bucketed by local time. See the crate docs.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TemporalModel {
    /// Boxed: the counts are about 56 KB, too large to copy around the stack.
    regions: Box<[Region; REGIONS]>,
    /// Seconds watched: the sum of gaps between observations, each at most
    /// `MAX_OBSERVATION_GAP_SECS`.
    watched_secs: u64,
    /// The latest observation.
    last_seen: Option<u64>,
}

/// Change events seen in one region during one local hour of one weekday, summed over all weeks.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct RegionActivity {
    /// Longitude band in `0..REGIONS`, west to east.
    pub region: u16,
    /// Local hour, `0..24`.
    pub hour_of_day: u8,
    /// Local weekday, `0..7` from Monday.
    pub day_of_week: u8,
    pub events: u64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Region {
    /// Indexed by `day_of_week * 24 + hour_of_day`.
    #[serde(with = "counts")]
    hour_of_week: [u64; HOURS_PER_WEEK],
    #[serde(with = "counts")]
    week_of_year: [u64; WEEKS_PER_YEAR],
    total: u64,
}

/// Serde for count arrays longer than the 32 elements serde derives for, as a sequence.
mod counts {
    use serde::de::Error;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer, const N: usize>(
        counts: &[u64; N],
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        counts.as_slice().serialize(serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>, const N: usize>(
        deserializer: D,
    ) -> Result<[u64; N], D::Error> {
        let counts = Vec::<u64>::deserialize(deserializer)?;
        let len = counts.len();
        counts
            .try_into()
            .map_err(|_| D::Error::invalid_length(len, &format!("{N} counts").as_str()))
    }
}

impl Region {
    const EMPTY: Self = Self {
        hour_of_week: [0; HOURS_PER_WEEK],
        week_of_year: [0; WEEKS_PER_YEAR],
        total: 0,
    };
}

/// A region's local wall-clock position.
struct LocalTime {
    hour_of_week: usize,
    week_of_year: usize,
}

impl Default for TemporalModel {
    fn default() -> Self {
        Self::new()
    }
}

impl TemporalModel {
    pub fn new() -> Self {
        Self {
            regions: Box::new([Region::EMPTY; REGIONS]),
            watched_secs: 0,
            last_seen: None,
        }
    }

    /// Note a poll at `at_unix` (seconds since the epoch), whatever it found, so the time
    /// since the previous one counts as watched.
    pub fn observe(&mut self, at_unix: u64) {
        if let Some(last) = self.last_seen {
            let gap = at_unix.saturating_sub(last);
            if gap <= MAX_OBSERVATION_GAP_SECS {
                self.watched_secs += gap;
            }
        }
        self.last_seen = Some(self.last_seen.map_or(at_unix, |last| last.max(at_unix)));
    }

    /// Note that `tile` changed at `at_unix` (seconds since the epoch). Also an observation.
    pub fn record(&mut self, tile: TileId, at_unix: u64) {
        let region = region_of(tile);
        let local = local_time(region, at_unix);
        let counts = &mut self.regions[region];
        counts.hour_of_week[local.hour_of_week] += 1;
        counts.week_of_year[local.week_of_year] += 1;
        counts.total += 1;
        self.observe(at_unix);
    }

    /// Expected change events per second for `tile` around `now_unix`, for a process that
    /// watches every tile of `tile`'s region. See [`expected_rate_watching`](Self::expected_rate_watching).
    pub fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64 {
        self.expected_rate_watching(tile, now_unix, TILES_PER_REGION as u32)
    }

    /// Expected change events per second for `tile` around `now_unix`, for a process that
    /// watches `watched` tiles of `tile`'s region (at least 1), so the region's changes all
    /// happened on those.
    ///
    /// Estimated from the region's count for `now_unix`'s local hour of the week, scaled by its
    /// week of the year once a full year has been watched, and spread evenly over the watched
    /// tiles. Watched time is assumed to cover the hours of the week evenly. Always positive.
    pub fn expected_rate_watching(&self, tile: TileId, now_unix: u64, watched: u32) -> f64 {
        let region = region_of(tile);
        let counts = &self.regions[region];
        let local = local_time(region, now_unix);
        let span = self.watched_secs as f64;
        let tiles = f64::from(watched.max(1));

        let prior = PRIOR_RATE_PER_TILE * tiles;
        let region_rate =
            (counts.total as f64 + prior * REGION_PSEUDO_SECS) / (span + REGION_PSEUDO_SECS);
        let bucket_exposure = span / HOURS_PER_WEEK as f64;
        let hourly = (counts.hour_of_week[local.hour_of_week] as f64
            + region_rate * BUCKET_PSEUDO_SECS)
            / (bucket_exposure + BUCKET_PSEUDO_SECS);

        // Before a full year, week counts only show which weeks happened to be observed.
        let seasonal = if span >= YEAR_SECS {
            let week = local.week_of_year;
            let expected = counts.total as f64 * days_in_week(week) / DAYS_PER_YEAR;
            (counts.week_of_year[week] as f64 + 1.0) / (expected + 1.0)
        } else {
            1.0
        };

        hourly * seasonal / tiles
    }

    /// Export the learned buckets for inspection (the bonus dataset): every non-empty
    /// (region, weekday, hour), ordered by region, then weekday, then hour.
    pub fn snapshot(&self) -> Vec<RegionActivity> {
        self.regions
            .iter()
            .enumerate()
            .flat_map(|(region, counts)| {
                counts
                    .hour_of_week
                    .iter()
                    .enumerate()
                    .filter(|&(_, &events)| events > 0)
                    .map(move |(slot, &events)| RegionActivity {
                        region: region as u16,
                        hour_of_day: (slot % 24) as u8,
                        day_of_week: (slot / 24) as u8,
                        events,
                    })
            })
            .collect()
    }
}

/// The longitude band `tile` falls in, `0..REGIONS`, west to east.
pub fn region_of(tile: TileId) -> usize {
    usize::from(tile.x) / COLUMNS_PER_REGION
}

/// Solar UTC offset of a region's central meridian: column 0 is -180°, column 2048 is +180°.
fn utc_offset_secs(region: usize) -> i64 {
    let center = (region * COLUMNS_PER_REGION + COLUMNS_PER_REGION / 2) as i64;
    center * DAY_SECS / i64::from(CANVAS_TILES) - DAY_SECS / 2
}

fn local_time(region: usize, at_unix: u64) -> LocalTime {
    let local_secs =
        i64::try_from(at_unix).expect("unix time fits in i64") + utc_offset_secs(region);
    let clock = DateTime::from_timestamp(local_secs, 0).expect("unix time within chrono's range");
    let day = clock.weekday().num_days_from_monday() as usize;
    LocalTime {
        hour_of_week: day * 24 + clock.hour() as usize,
        week_of_year: (clock.ordinal0() as usize / 7).min(WEEKS_PER_YEAR - 1),
    }
}

fn days_in_week(week: usize) -> f64 {
    if week == WEEKS_PER_YEAR - 1 {
        DAYS_PER_YEAR - 7.0 * (WEEKS_PER_YEAR - 1) as f64
    } else {
        7.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: u64 = 3_600;
    const DAY: u64 = 24 * HOUR;
    const WEEK: u64 = 7 * DAY;
    /// 2024-01-01T00:00:00Z, a Monday.
    const JAN_1_2024: u64 = 1_704_067_200;
    /// 2025-01-01T00:00:00Z.
    const JAN_1_2025: u64 = 1_735_689_600;
    /// Region 16 sits just east of Greenwich, 22.5 minutes ahead of UTC.
    const GREENWICH: TileId = TileId { x: 1024, y: 700 };
    const ANTIMERIDIAN_WEST: TileId = TileId { x: 0, y: 700 };

    #[test]
    fn rate_is_higher_inside_the_active_local_window() {
        let mut model = TemporalModel::new();
        for day in 0..28 {
            for minute in 0..30 {
                model.record(GREENWICH, JAN_1_2024 + day * DAY + 20 * HOUR + minute * 60);
            }
        }

        let evening = JAN_1_2024 + 29 * DAY + 20 * HOUR + 30 * 60;
        let morning = JAN_1_2024 + 29 * DAY + 8 * HOUR;
        assert!(model.expected_rate(GREENWICH, evening) > model.expected_rate(GREENWICH, morning));
    }

    #[test]
    fn same_instant_falls_in_each_longitudes_own_local_hour() {
        let mut model = TemporalModel::new();
        model.record(GREENWICH, 0);
        model.record(ANTIMERIDIAN_WEST, 0);

        // 1970-01-01T00:00Z was a Thursday: ~00:22 there at Greenwich, ~12:22 the previous
        // day at the western antimeridian.
        assert_eq!(
            model.snapshot(),
            [
                RegionActivity {
                    region: 0,
                    hour_of_day: 12,
                    day_of_week: 2,
                    events: 1
                },
                RegionActivity {
                    region: 16,
                    hour_of_day: 0,
                    day_of_week: 3,
                    events: 1
                },
            ]
        );
    }

    #[test]
    fn cold_model_predicts_the_small_positive_prior() {
        let rate = TemporalModel::new().expected_rate(GREENWICH, JAN_1_2024);
        assert!(rate > 0.0);
        assert!((rate - PRIOR_RATE_PER_TILE).abs() < PRIOR_RATE_PER_TILE * 1e-9);
    }

    #[test]
    fn snapshot_sums_tiles_of_one_region_into_one_bucket() {
        let mut model = TemporalModel::new();
        let neighbour = TileId { x: 1030, y: 12 };
        model.record(GREENWICH, JAN_1_2024 + 9 * HOUR);
        model.record(GREENWICH, JAN_1_2024 + WEEK + 9 * HOUR);
        model.record(neighbour, JAN_1_2024 + 9 * HOUR);

        assert_eq!(
            model.snapshot(),
            [RegionActivity {
                region: 16,
                hour_of_day: 9,
                day_of_week: 0,
                events: 3
            }]
        );
    }

    /// Poll once a minute from `from` to `to`, finding nothing new.
    fn watch(model: &mut TemporalModel, from: u64, to: u64) {
        for at in (from..=to).step_by(60) {
            model.observe(at);
        }
    }

    /// Rates are per second watched: a week of quiet polling after a burst lowers them,
    /// while a week offline leaves them where they were.
    #[test]
    fn quiet_watching_lowers_the_rate_and_downtime_does_not() {
        let mut model = TemporalModel::new();
        let burst = JAN_1_2024 + 20 * HOUR;
        for minute in 0..60 {
            model.record(GREENWICH, burst + minute * 60);
        }
        let after_burst = burst + HOUR;
        let (mut watched, mut offline) = (model.clone(), model.clone());
        watch(&mut watched, after_burst, after_burst + WEEK);
        offline.observe(after_burst + WEEK);

        let at = after_burst + WEEK + 30 * 60;
        assert!(watched.expected_rate(GREENWICH, at) < model.expected_rate(GREENWICH, at));
        assert_eq!(offline.expected_rate(GREENWICH, at), model.expected_rate(GREENWICH, at));
    }

    #[test]
    fn active_week_of_year_raises_the_rate_once_a_year_is_observed() {
        let mut model = TemporalModel::new();
        watch(&mut model, JAN_1_2024, JAN_1_2024 + 2 * 365 * DAY);
        for jan_1 in [JAN_1_2024, JAN_1_2025] {
            for minute in 0..100 {
                model.record(GREENWICH, jan_1 + 70 * DAY + HOUR + minute * 60);
            }
        }

        // Same local hour of the week, in week 10 and week 30.
        let active_week = JAN_1_2025 + 72 * DAY + 12 * HOUR;
        let quiet_week = active_week + 20 * WEEK;
        assert!(
            model.expected_rate(GREENWICH, active_week)
                > model.expected_rate(GREENWICH, quiet_week)
        );
    }

    #[test]
    fn learned_activity_survives_a_bincode_round_trip() {
        let mut model = TemporalModel::new();
        for minute in 0..90 {
            model.record(GREENWICH, JAN_1_2024 + 3 * DAY + 20 * HOUR + minute * 60);
        }
        model.record(ANTIMERIDIAN_WEST, JAN_1_2025);

        let bytes = bincode::serialize(&model).unwrap();
        let restored: TemporalModel = bincode::deserialize(&bytes).unwrap();

        assert_eq!(restored.snapshot(), model.snapshot());
        for tile in [GREENWICH, ANTIMERIDIAN_WEST] {
            for at in [JAN_1_2024 + 10 * DAY + 20 * HOUR, JAN_1_2025 + 5 * HOUR] {
                assert_eq!(
                    restored.expected_rate(tile, at),
                    model.expected_rate(tile, at)
                );
            }
        }
    }
}
