//! **wpa-activity** — when each tile is busy, learned from the revision journal.
//!
//! Delegate model: opus-5.5
//!
//! The revision journal (`revisions.jsonl`) stays the source of truth. [`CountStore`] keeps
//! two files derived from it in `<store>/activity/`, rebuilt from the journal whenever they
//! are missing:
//!
//! - `hours.bin`: sparse per-tile hourly change counts. Little-endian 12-byte records
//!   `(hour u32, tile u32, changes u32)`, where `hour` counts hours since the Unix epoch,
//!   `tile` is the row-major index, and `changes == 0` marks the hour a tile was first seen.
//!   Records come in blocks, one per hour of the journal's `seen_ms` (its running maximum, so
//!   a line stamped slightly out of order stays in the block it was written in). Each block
//!   holds its records sorted by `(hour, tile)`, then a trailer `(u32::MAX, offset u64)`:
//!   the journal byte offset after the block's last line. A block is written once the
//!   journal holds a line from a later hour, so block boundaries depend only on the journal
//!   and an incremental append is byte-identical to a rebuild. The file only grows; a crash
//!   mid-append leaves bytes after the last trailer, which the next open trims. A change late
//!   to the archive (its `modified_ms` in an earlier hour) adds a second record for that
//!   `(hour, tile)` in a later block; readers sum them.
//! - `watched.bin`: seconds the archive watched in each hour, from the union of the spans in
//!   `watched.jsonl`. `first hour u32`, then one `u16` per hour. Rewritten whole on each sync.
//!
//! A change's time is its `modified_ms` when present (capped at `seen_ms`), else `seen_ms`. A
//! tile's first journal line is a sighting, not a change, as in the encoder and the temporal
//! model.
//!
//! [`History::fit`] aggregates the counts before a cutoff hour into per-tile buckets and
//! derives [`Estimates`] for any tile and hour, each a shrunk rate, the coarsest leaning on the
//! longitude band's rate spread over the tiles the archive watches there ([`BandTiles`]), not
//! the whole band, so a region-limited run or a shard isn't predicted too low. Every [`Predictor`] turns
//! the estimates into one expected rate; [`CANDIDATES`] lists the built-in ones. [`backtest`]
//! replays held-out windows through each predictor, splits a fixed fetch budget by √λ, and
//! scores the capture delay of the real changes, overall and per tile.
//!
//! At run time, [`Activity::hourly`] syncs the counts, refits a week-long `forecast.bin`
//! once a day (each tile through the predictor the backtest chose for it), and loads the rows
//! for the current hour and its neighbours as [`HourlyRates`], read as a line between hour
//! midpoints so a rate doesn't step on the hour. [`ActivityPrior`] serves those
//! rates through the scheduler's [`ActivityModel`](wpa_schedule::ActivityModel) seam, and a
//! fallback such as [`BandPrior`] for tiles the archive has never seen.
//!
//! At each publish, [`roll_up_trends`] adds the counts synced since the last one to the trend
//! dataset in the timelapse directory ([`wpa_codec::trends`]): changes and watched time per
//! day, ISO week, month and year, per tile and per area.

mod backtest;
mod band;
mod counts;
mod predict;
mod runtime;
mod trends;

pub use backtest::{Backtest, BacktestConfig, MIN_TILE_CHANGES, TileScore, backtest};
pub use band::{BandPrior, BandTiles};
pub use counts::{ACTIVITY_DIR, Count, CountStore, Counts, Watched};
pub use predict::{
    CANDIDATES, Estimates, FLAT, Formula, HOUR_OF_4_WEEKS, HOUR_OF_DAY, HOUR_OF_DAY_TREND,
    HOUR_OF_WEEK, HOUR_OF_WEEK_TREND, History, Predictor, WEEK_OF_YEAR,
};
pub use runtime::{Activity, ActivityPrior, FORECAST_HOURS, HourlyRates, Refit};
pub use trends::{read_trend_index, read_trend_level, roll_up_trends};

use wpa_contracts::CANVAS_TILES;

/// Hours since the Unix epoch.
pub type Hour = u32;

pub const HOUR_SECS: u64 = 3_600;
const HOUR_MS: u64 = HOUR_SECS * 1_000;
const DAY_HOURS: u32 = 24;
const WEEK_HOURS: u32 = 7 * DAY_HOURS;
/// Tiles on the canvas.
const TILE_COUNT: usize = CANVAS_TILES as usize * CANVAS_TILES as usize;

/// The hour holding Unix millisecond `ms`.
fn hour_of_ms(ms: u64) -> Hour {
    Hour::try_from(ms / HOUR_MS).expect("hours since the epoch fit in u32")
}

/// The middle of `hour`, in Unix seconds.
fn mid_hour_unix(hour: Hour) -> u64 {
    u64::from(hour) * HOUR_SECS + HOUR_SECS / 2
}
