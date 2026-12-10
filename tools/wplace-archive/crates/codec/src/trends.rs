//! The trend dataset beside a timelapse: how many changes the archive captured in each UTC
//! day, ISO week (Monday to Sunday), calendar month and year, per tile and per area, and how
//! long it watched in each.
//!
//! A timelapse directory holds, beside its [`manifest`](crate::manifest):
//!
//! - `trends/index.json`: a [`TrendIndex`]. Every period the archive watched or saw change
//!   in, with its watched seconds and the changes across everything the archive watches.
//! - `trends/<grain>/<period>/<level>/<by>/<bx>.bin`: the changes in each area at `level`
//!   during one period, for one block of [`BLOCK`]×[`BLOCK`] areas. `<grain>` is
//!   [`Grain::name`] and `<period>` a [`Period::key`].
//!
//! An area at level `n` is the pyramid page `(n, x, y)` ([`PageId`]): 2ⁿ×2ⁿ tiles, so level
//! 0 is the tiles themselves and [`TOP`] the whole canvas. Every level is published, so a
//! viewer at any zoom reads one level and sums nothing. Level 0 dominates the size; each
//! level up merges about four areas into one where activity clusters, so all levels together
//! cost well under twice level 0. Area `(x, y)` lives in block `(x / BLOCK, y / BLOCK)`: 64
//! blocks at level 0, 16 at level 1, 4 at level 2, and one from level 3 up.
//!
//! A `.bin` file is 12-byte little-endian rows `(area u32, changes u64)`, ascending by area,
//! where `area` is [`area_index`]: row-major among the level's areas. Areas without changes
//! are left out, and a block without any has no file, so a missing file reads as zero.
//!
//! Changes count captured revisions, as the activity model does: a tile's first sighting is
//! not a change. Watched time is the archive's own, the same for every tile it watches, so
//! it is kept once per period; changes over watched seconds is a rate that downtime doesn't
//! lower.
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
    Day,
    Week,
    Month,
    Year,
}

impl Grain {
    pub const ALL: [Self; 4] = [Self::Day, Self::Week, Self::Month, Self::Year];

    /// The grain's directory under `trends/`.
    pub fn name(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
            Self::Year => "year",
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
            Grain::Day => &self.day,
            Grain::Week => &self.week,
            Grain::Month => &self.month,
            Grain::Year => &self.year,
        }
    }

    pub fn periods_mut(&mut self, grain: Grain) -> &mut Vec<Period> {
        match grain {
            Grain::Day => &mut self.day,
            Grain::Week => &mut self.week,
            Grain::Month => &mut self.month,
            Grain::Year => &mut self.year,
        }
    }
}

/// One period's summary across everything the archive watches.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Period {
    /// `2026-12-09`, `2026-W50` (the ISO week-numbering year, which may differ from the
    /// calendar year around New Year), `2026-12` or `2026`.
    pub key: String,
    /// The period, Unix milliseconds `[start, end)`.
    pub start_ms: u64,
    pub end_ms: u64,
    /// Seconds the archive was watching during the period.
    pub watched_secs: u64,
    /// Changes captured in the period: the sum of any level's areas.
    pub changes: u64,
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

/// The block file holding block `(bx, by)` of `level` for one period, relative to the
/// timelapse directory.
pub fn block_path(grain: Grain, period: &str, level: u8, bx: u16, by: u16) -> String {
    format!("trends/{}/{period}/{level}/{by}/{bx}.bin", grain.name())
}

/// The block file holding `area` for one period.
pub fn area_path(grain: Grain, period: &str, area: PageId) -> String {
    block_path(grain, period, area.level, area.x / BLOCK, area.y / BLOCK)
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
