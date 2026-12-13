//! Which shard of a sharded archive owns which tiles.
//!
//! The canvas splits into [`UNITS`] units, the pages at [`SHARD_LEVEL`] (64×64 tiles each),
//! ordered by the Morton (Z-order) index of their `(x, y)`: the bits of `x` and `y`
//! interleaved, `x` in the even bits. With `count` shards (a power of two, 1 to [`UNITS`]),
//! shard `k` owns units `[k·UNITS/count, (k+1)·UNITS/count)` in that order, and so every tile
//! and every page at levels 0 to [`SHARD_LEVEL`] under them. Pages above it straddle shards.

use wpa_contracts::TileId;

use crate::{PageId, TOP};

/// The level of the pages shards are made of.
pub const SHARD_LEVEL: u8 = 6;
/// Units on the canvas, and so the most shards it splits into.
pub const UNITS: u32 = 1 << (2 * (TOP - SHARD_LEVEL));

/// The shard of `count` that owns `tile`.
pub fn shard_of(tile: TileId, count: u32) -> u32 {
    unit_index(unit_of(tile)) / units_per_shard(count)
}

/// The shard of `count` that owns `page`, at a level up to [`SHARD_LEVEL`].
pub fn shard_of_page(page: PageId, count: u32) -> u32 {
    debug_assert!(page.level <= SHARD_LEVEL, "{page:?} straddles shards");
    unit_index(page.ancestor(SHARD_LEVEL)) / units_per_shard(count)
}

/// The unit holding `tile`.
pub fn unit_of(tile: TileId) -> PageId {
    PageId::new(SHARD_LEVEL, tile.x >> SHARD_LEVEL, tile.y >> SHARD_LEVEL)
}

/// `unit`'s position in Morton order. Besides splitting shards, it orders changes that share
/// a time in different units, so an unsharded encode and a sharded archive's publisher agree
/// on that order.
pub fn unit_index(unit: PageId) -> u32 {
    unit.morton()
}

impl PageId {
    /// The page's position among its level's pages in Morton order. The pages under any one
    /// page are a contiguous run of it.
    pub fn morton(self) -> u32 {
        morton(self.x, self.y)
    }

    /// The page at `level`, at or above this one's, whose area contains it.
    pub fn ancestor(self, level: u8) -> Self {
        let up = level - self.level;
        Self::new(level, self.x >> up, self.y >> up)
    }
}

/// The units shard `index` of `count` owns, in Morton order.
pub fn shard_units(count: u32, index: u32) -> impl Iterator<Item = PageId> {
    let per = units_per_shard(count);
    debug_assert!(index < count, "shard {index} of {count}");
    (index * per..(index + 1) * per).map(|code| {
        let (x, y) = (compact(code), compact(code >> 1));
        PageId::new(SHARD_LEVEL, x, y)
    })
}

fn units_per_shard(count: u32) -> u32 {
    debug_assert!(count.is_power_of_two() && count <= UNITS, "{count} shards");
    UNITS / count
}

/// The Morton index of `(x, y)`.
fn morton(x: u16, y: u16) -> u32 {
    spread(x) | spread(y) << 1
}

/// `v`'s bits moved to the even bits of the result.
fn spread(v: u16) -> u32 {
    let mut v = u32::from(v);
    v = (v | v << 8) & 0x00FF_00FF;
    v = (v | v << 4) & 0x0F0F_0F0F;
    v = (v | v << 2) & 0x3333_3333;
    (v | v << 1) & 0x5555_5555
}

/// The inverse of [`spread`]: the even bits of `v`, packed.
fn compact(v: u32) -> u16 {
    let mut v = v & 0x5555_5555;
    v = (v | v >> 1) & 0x3333_3333;
    v = (v | v >> 2) & 0x0F0F_0F0F;
    v = (v | v >> 4) & 0x00FF_00FF;
    ((v | v >> 8) & 0xFFFF) as u16
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_contracts::CANVAS_TILES;

    /// Walking each shard's units, every tile on the canvas comes up exactly once, under the
    /// shard [`shard_of`] names: shards are whole units and never overlap.
    #[test]
    fn every_tile_belongs_to_exactly_one_shard() {
        let side = usize::from(CANVAS_TILES);
        for count in [1, 2, 4, 1024] {
            let mut owner = vec![None; side * side];
            for index in 0..count {
                for unit in shard_units(count, index) {
                    assert_eq!(unit.level, SHARD_LEVEL);
                    let (columns, rows) = unit.tiles();
                    for y in rows {
                        for x in columns.clone() {
                            let tile = TileId::new(x, y);
                            let slot = &mut owner[tile.index() as usize];
                            assert_eq!(*slot, None, "{tile:?} in two of {count} shards");
                            *slot = Some(index);
                            assert_eq!(shard_of(tile, count), index, "{tile:?}");
                            let page = PageId::of_tile(tile).ancestor(u8::from(x % 3 == 0) * 3);
                            assert_eq!(shard_of_page(page, count), index, "{page:?}");
                        }
                    }
                }
            }
            assert!(
                owner.iter().all(Option::is_some),
                "{count} shards leave tiles out"
            );
        }
    }

    #[test]
    fn units_run_in_morton_order() {
        let units: Vec<_> = shard_units(1, 0)
            .take(8)
            .map(|unit| (unit.x, unit.y))
            .collect();
        assert_eq!(
            units,
            [
                (0, 0),
                (1, 0),
                (0, 1),
                (1, 1),
                (2, 0),
                (3, 0),
                (2, 1),
                (3, 1)
            ]
        );
        assert_eq!(shard_units(1, 0).count() as u32, UNITS);
        assert_eq!(
            shard_units(UNITS, 5).collect::<Vec<_>>(),
            [PageId::new(SHARD_LEVEL, 3, 0)]
        );
        // Two shards split the canvas into top and bottom halves, four into quadrants.
        let last = CANVAS_TILES - 1;
        assert_eq!(shard_of(TileId::new(last, 1023), 2), 0);
        assert_eq!(shard_of(TileId::new(0, 1024), 2), 1);
        let quadrants = [(0, 0), (1024, 0), (0, 1024), (1024, 1024)];
        let shards = quadrants.map(|(x, y)| shard_of(TileId::new(x, y), 4));
        assert_eq!(shards, [0, 1, 2, 3]);
        assert_eq!(shard_of(TileId::new(last, last), 1024), 1023);
    }
}
