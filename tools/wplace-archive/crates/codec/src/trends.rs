//! The trend dataset beside a timelapse: how many changes the archive captured in each UTC
//! hour, day, ISO week (Monday to Sunday), calendar month and year, per tile and per area, and
//! how long it watched in each.
//!
//! Hours count changes only (pixel changes and overpaints are counted per day), and only for
//! the last [`HOURLY_HOURS`]: a viewport's timeline sums the areas in view hour by hour, and
//! further back reads days. An hour has block files only for the areas that changed in it.
//!
//! A timelapse directory holds, beside its [`manifest`](crate::manifest):
//!
//! - `trends/index.json`: a [`TrendIndex`]. Every period the archive watched or saw change
//!   in, with its watched seconds and the changes across everything the archive watches.
//! - `trends/<grain>/<period>/<level>/<by>/<bx><suffix>`: one [`Measure`] of each area at
//!   `level` during one period, for one block of [`BLOCK`]×[`BLOCK`] areas. `<grain>` is
//!   [`Grain::name`], `<period>` a [`Period::key`] and `<suffix>` [`Measure::suffix`]:
//!   `.bin` for changes, `.pixels.bin` for pixel changes, `.overpaints.bin` for overpaints.
//!
//! An area at level `n` is the pyramid page `(n, x, y)` ([`PageId`]): 2ⁿ×2ⁿ tiles, so level
//! 0 is the tiles themselves and [`TOP`] the whole canvas. Every level is published, so a
//! viewer at any zoom reads one level and sums nothing. Level 0 dominates the size; each
//! level up merges about four areas into one where activity clusters, so all levels together
//! cost well under twice level 0. Area `(x, y)` lives in block `(x / BLOCK, y / BLOCK)`: 64
//! blocks at level 0, 16 at level 1, 4 at level 2, and one from level 3 up.
//!
//! A block file is 12-byte little-endian rows `(area u32, count u64)`, ascending by area,
//! where `area` is [`area_index`]: row-major among the level's areas. Areas counting zero
//! are left out, and a block without any has no file, so a missing file reads as zero.
//!
//! The measures:
//!
//! - **Changes** count captured revisions, as the activity model does: a tile's first
//!   sighting is not a change. Every period has them.
//! - **Pixel changes** count the pixels whose colour differs between a tile's consecutive
//!   captures, as the timelapse encoder sees them.
//! - **Overpaints** count the pixel changes to a pixel that already changed earlier the same
//!   UTC day. Overpaints over pixel changes is the share of painting that repaints the day's
//!   own work: how contested an area is.
//!
//! Pixel changes and overpaints come from the encoder, which began counting them after the
//! dataset began: [`TrendIndex::pixels_from_ms`] says when, and periods before it have none.
//! Both are lower bounds, since a pixel changed twice between captures counts once. Each
//! encode leaves its counts in [`PIXEL_COUNTS`]`/<n>.bin` ([`PixelCount`]s) for the rollup
//! that adds them to the dataset, which never uploads them.
//!
//! Watched time is the archive's own, the same for every tile it watches, so it is kept once
//! per period; changes over watched seconds is a rate that downtime doesn't lower.
//!
//! Periods are immutable once over, except that a change captured late (its `Last-Modified`
//! in an earlier hour) is added to the period it happened in. Each publish rewrites only the
//! blocks that gained changes, then the index.

use anyhow::ensure;
use serde::{Deserialize, Serialize};
use wpa_pyramid::{PageId, pages_per_side};

/// The trend index's path in a timelapse directory.
pub const INDEX: &str = "trends/index.json";
/// The trend format this crate reads and writes.
pub const FORMAT: u8 = 1;
/// Areas along each side of a block file.
pub const BLOCK: u16 = 256;
/// Bytes per row of a block file.
const ROW: usize = 12;

/// How long a period lasts.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum Grain {
    Hour,
    Day,
    Week,
    Month,
    Year,
}

impl Grain {
    pub const ALL: [Self; 5] = [Self::Hour, Self::Day, Self::Week, Self::Month, Self::Year];
    /// The grains of whole UTC days.
    pub const DAYS: [Self; 4] = [Self::Day, Self::Week, Self::Month, Self::Year];

    /// The grain's directory under `trends/`.
    pub fn name(self) -> &'static str {
        match self {
            Self::Hour => "hour",
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
            Self::Year => "year",
        }
    }
}

/// What a block file counts; see the module docs.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum Measure {
    Changes,
    Pixels,
    Overpaints,
}

impl Measure {
    pub const ALL: [Self; 3] = [Self::Changes, Self::Pixels, Self::Overpaints];

    /// The end of its block files' names.
    pub fn suffix(self) -> &'static str {
        match self {
            Self::Changes => ".bin",
            Self::Pixels => ".pixels.bin",
            Self::Overpaints => ".overpaints.bin",
        }
    }
}

/// The dataset's index: every period of each grain, oldest first.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrendIndex {
    /// Only [`FORMAT`] is readable.
    pub format: u8,
    /// How far into the archive store's hourly counts (`activity/hours/`) the dataset has
    /// counted, as a logical byte offset that stays valid when old weeks are dropped; the next
    /// rollup carries on from here.
    pub counts_offset: u64,
    /// The start of the first UTC day with pixel changes and overpaints; `None` until the
    /// encoder's first counts are rolled up. Earlier periods have neither.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pixels_from_ms: Option<u64>,
    /// The last of the encoder's pixel count files rolled up, by number; the next rollup takes
    /// the files numbered above it.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub pixels_offset: u64,
    /// How far into the hourly counts the hourly periods have counted, as `counts_offset`.
    /// Behind it, the next rollup adds the counts between to the hourly periods alone.
    #[serde(default)]
    pub hours_offset: u64,
    /// The hourly periods of the last [`HOURLY_HOURS`], oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hour: Vec<Period>,
    pub day: Vec<Period>,
    pub week: Vec<Period>,
    pub month: Vec<Period>,
    pub year: Vec<Period>,
}

impl Default for TrendIndex {
    fn default() -> Self {
        Self {
            format: FORMAT,
            counts_offset: 0,
            pixels_from_ms: None,
            pixels_offset: 0,
            hours_offset: 0,
            hour: Vec::new(),
            day: Vec::new(),
            week: Vec::new(),
            month: Vec::new(),
            year: Vec::new(),
        }
    }
}

impl TrendIndex {
    pub fn periods(&self, grain: Grain) -> &[Period] {
        match grain {
            Grain::Hour => &self.hour,
            Grain::Day => &self.day,
            Grain::Week => &self.week,
            Grain::Month => &self.month,
            Grain::Year => &self.year,
        }
    }

    pub fn periods_mut(&mut self, grain: Grain) -> &mut Vec<Period> {
        match grain {
            Grain::Hour => &mut self.hour,
            Grain::Day => &mut self.day,
            Grain::Week => &mut self.week,
            Grain::Month => &mut self.month,
            Grain::Year => &mut self.year,
        }
    }
}

/// Hours of hourly periods a dataset keeps, back from the latest hour it counted or watched:
/// 31 days. Older hours are deleted; the days hold them.
pub const HOURLY_HOURS: u32 = 31 * 24;

/// One period's summary across everything the archive watches.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Period {
    /// `2026-12-09T14` (a UTC hour), `2026-12-09`, `2026-W50` (the ISO week-numbering year,
    /// which may differ from the calendar year around New Year), `2026-12` or `2026`.
    pub key: String,
    /// The period, Unix milliseconds `[start, end)`.
    pub start_ms: u64,
    pub end_ms: u64,
    /// Seconds the archive was watching during the period.
    pub watched_secs: u64,
    /// Changes captured in the period: the sum of any level's areas.
    pub changes: u64,
    /// Pixel changes and overpaints in the period, likewise; 0 before
    /// [`TrendIndex::pixels_from_ms`].
    #[serde(default, skip_serializing_if = "is_zero")]
    pub pixels: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub overpaints: u64,
}

impl Period {
    /// Its total of `measure`.
    pub fn total_mut(&mut self, measure: Measure) -> &mut u64 {
        match measure {
            Measure::Changes => &mut self.changes,
            Measure::Pixels => &mut self.pixels,
            Measure::Overpaints => &mut self.overpaints,
        }
    }
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// `area`'s row-major position among the areas of its level, as block files store it.
pub fn area_index(area: PageId) -> u32 {
    u32::from(area.y) * u32::from(pages_per_side(area.level)) + u32::from(area.x)
}

/// The area at `level` whose [`area_index`] is `index`.
pub fn area_at(level: u8, index: u32) -> PageId {
    let side = u32::from(pages_per_side(level));
    PageId::new(level, (index % side) as u16, (index / side) as u16)
}

/// Blocks along each side of the canvas at `level`.
pub fn blocks_per_side(level: u8) -> u16 {
    pages_per_side(level).div_ceil(BLOCK)
}

/// The file of `measure` holding block `(bx, by)` of `level` for one period, relative to the
/// timelapse directory.
pub fn block_path(measure: Measure, grain: Grain, period: &str, level: u8, bx: u16, by: u16) -> String {
    format!("trends/{}/{period}/{level}/{by}/{bx}{}", grain.name(), measure.suffix())
}

/// The file of `measure` holding `area` for one period.
pub fn area_path(measure: Measure, grain: Grain, period: &str, area: PageId) -> String {
    block_path(measure, grain, period, area.level, area.x / BLOCK, area.y / BLOCK)
}

/// A block file's rows, `(area index, changes)`.
pub fn decode_rows(bytes: &[u8]) -> anyhow::Result<Vec<(u32, u64)>> {
    ensure!(bytes.len().is_multiple_of(ROW), "a trend block ends mid-row");
    Ok(bytes
        .chunks_exact(ROW)
        .map(|row| {
            let (area, changes) = row.split_at(4);
            (
                u32::from_le_bytes(area.try_into().unwrap()),
                u64::from_le_bytes(changes.try_into().unwrap()),
            )
        })
        .collect())
}

/// A block file from rows already ascending by area index.
pub fn encode_rows(rows: impl IntoIterator<Item = (u32, u64)>) -> Vec<u8> {
    rows.into_iter()
        .flat_map(|(area, changes)| {
            let mut row = [0; ROW];
            row[..4].copy_from_slice(&area.to_le_bytes());
            row[4..].copy_from_slice(&changes.to_le_bytes());
            row
        })
        .collect()
}

/// The directory, in a timelapse directory, of the counts each encode leaves for the rollup:
/// `<n>.bin`, numbered in the order written, each 16-byte little-endian rows of a
/// [`PixelCount`]: `(day u32, tile u32, pixels u32, overpaints u32)`.
pub const PIXEL_COUNTS: &str = ".encode-pixels";
const PIXEL_ROW: usize = 16;

/// One tile's pixel changes and overpaints during one UTC day.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PixelCount {
    /// Days since the Unix epoch.
    pub day: u32,
    /// The tile's row-major index.
    pub tile: u32,
    pub pixels: u32,
    pub overpaints: u32,
}

/// The pixel count file numbered `n`, relative to the timelapse directory.
pub fn pixel_counts_path(n: u64) -> String {
    format!("{PIXEL_COUNTS}/{n}.bin")
}

pub fn encode_pixel_counts(counts: &[PixelCount]) -> Vec<u8> {
    counts
        .iter()
        .flat_map(|c| [c.day, c.tile, c.pixels, c.overpaints].map(u32::to_le_bytes))
        .flatten()
        .collect()
}

pub fn decode_pixel_counts(bytes: &[u8]) -> anyhow::Result<Vec<PixelCount>> {
    ensure!(bytes.len().is_multiple_of(PIXEL_ROW), "a pixel count file ends mid-row");
    Ok(bytes
        .chunks_exact(PIXEL_ROW)
        .map(|row| {
            let word = |i: usize| u32::from_le_bytes(row[i * 4..i * 4 + 4].try_into().unwrap());
            PixelCount { day: word(0), tile: word(1), pixels: word(2), overpaints: word(3) }
        })
        .collect())
}
