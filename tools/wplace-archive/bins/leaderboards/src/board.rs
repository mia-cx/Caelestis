//! Which leaderboards there are, and which region a tile is in.

use std::fmt;

use wpa_config::Region;
use wpa_contracts::{CANVAS_TILES, TileId};

/// Tiles along each side of a region.
const REGION_TILES: u16 = 4;

/// One of Wplace's regions: 4×4 tiles, numbered row-major across the canvas.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RegionId(pub u32);

impl RegionId {
    pub fn of(tile: TileId) -> Self {
        let per_side = u32::from(CANVAS_TILES / REGION_TILES);
        Self(u32::from(tile.y / REGION_TILES) * per_side + u32::from(tile.x / REGION_TILES))
    }

    /// Every region a rectangle of tiles touches.
    pub fn within(area: Region) -> impl Iterator<Item = Self> {
        area.tiles().filter(move |tile| {
            // Once per region: at its first tile inside the area.
            let first = |at: u16, from: u16| at == from || at.is_multiple_of(REGION_TILES);
            first(tile.x, area.x[0]) && first(tile.y, area.y[0])
        }).map(Self::of)
    }

    /// The region's two boards for the current UTC day.
    pub fn boards(self) -> [Board; 2] {
        [Board::RegionPlayers(self), Board::RegionAlliances(self)]
    }
}

/// A leaderboard. It displays as its API path below `/leaderboard/`, which also names it in
/// the records.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Board {
    /// A worldwide top 50 of `kind` over `period`.
    Worldwide { kind: &'static str, period: &'static str },
    /// The players who painted most in a region today.
    RegionPlayers(RegionId),
    /// The alliances that painted most in a region today.
    RegionAlliances(RegionId),
}

impl Board {
    /// The 16 worldwide boards, today's first: only those are lost at each reset.
    pub fn worldwide() -> impl Iterator<Item = Self> {
        ["today", "week", "month", "all-time"].into_iter().flat_map(|period| {
            ["player", "alliance", "country", "region"].map(|kind| Self::Worldwide { kind, period })
        })
    }
}

impl fmt::Display for Board {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            // Country 0 is every country.
            Self::Worldwide { kind: "region", period } => write!(f, "region/{period}/0"),
            Self::Worldwide { kind, period } => write!(f, "{kind}/{period}"),
            Self::RegionPlayers(RegionId(id)) => write!(f, "region/players/{id}/today"),
            Self::RegionAlliances(RegionId(id)) => write!(f, "region/alliances/{id}/today"),
        }
    }
}
