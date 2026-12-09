//! **wpa-pyramid**: addressing for the timelapse's level-of-detail pages.
//!
//! A page is always [`PAGE`]×[`PAGE`] samples. At level `n` a page covers 2ⁿ×2ⁿ tiles and
//! samples every 2ⁿth canvas pixel, starting from its top-left corner: sample `(i, j)` of
//! page `(x, y)` is canvas pixel `(x·PAGE·2ⁿ + i·2ⁿ, y·PAGE·2ⁿ + j·2ⁿ)`. Level 0 pages are
//! the tiles themselves, and level [`TOP`] holds the whole canvas in one page. Coarse levels
//! point-sample rather than average, so every level stays palette-indexed and each is an
//! exact subset of level 0.

use std::ops::Range;

use wpa_contracts::{CANVAS_TILES, TileId};

/// Samples along each side of a page.
pub const PAGE: u32 = 1000;
/// Samples in a page.
pub const PAGE_SAMPLES: usize = (PAGE * PAGE) as usize;
/// Canvas pixels along each side of a tile.
pub const TILE: u32 = 1000;
/// Canvas pixels along each side of the canvas.
pub const CANVAS: u32 = CANVAS_TILES as u32 * TILE;
/// The coarsest level: one page covers the whole canvas.
pub const TOP: u8 = CANVAS_TILES.trailing_zeros() as u8;

/// One page of the pyramid.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct PageId {
    pub level: u8,
    pub x: u16,
    pub y: u16,
}

impl PageId {
    pub fn new(level: u8, x: u16, y: u16) -> Self {
        debug_assert!(level <= TOP && x < pages_per_side(level) && y < pages_per_side(level));
        Self { level, x, y }
    }

    /// The level-0 page that is `tile`.
    pub fn of_tile(tile: TileId) -> Self {
        Self::new(0, tile.x, tile.y)
    }

    /// Canvas pixels between neighbouring samples.
    pub fn stride(self) -> u32 {
        1 << self.level
    }

    /// The canvas pixel of sample `(0, 0)`.
    pub fn origin(self) -> (u32, u32) {
        let span = PAGE << self.level;
        (u32::from(self.x) * span, u32::from(self.y) * span)
    }

    /// The page at `level` holding canvas pixel `(x, y)` in its area.
    pub fn containing(level: u8, x: u32, y: u32) -> Self {
        let span = PAGE << level;
        Self::new(level, (x / span) as u16, (y / span) as u16)
    }

    /// The page one level up whose area contains this one, if any.
    pub fn parent(self) -> Option<Self> {
        (self.level < TOP).then(|| Self::new(self.level + 1, self.x / 2, self.y / 2))
    }

    /// The tiles under this page, as column and row ranges.
    pub fn tiles(self) -> (Range<u16>, Range<u16>) {
        let n = 1u16 << self.level;
        let (x, y) = (self.x * n, self.y * n);
        (x..x + n, y..y + n)
    }

    /// Where `tile`'s pixels land on this page: the samples they fill and the tile pixels
    /// they come from. `None` when the tile is outside the page.
    pub fn window(self, tile: TileId) -> Option<Window> {
        let (columns, rows) = self.tiles();
        if !columns.contains(&tile.x) || !rows.contains(&tile.y) {
            return None;
        }
        let (origin_x, origin_y) = self.origin();
        let axis = |origin: u32, tile: u16| {
            let start = u32::from(tile) * TILE - origin;
            let first = start.div_ceil(self.stride());
            let end = (start + TILE).div_ceil(self.stride());
            (first..end, first * self.stride() - start)
        };
        let (samples_x, pixel_x) = axis(origin_x, tile.x);
        let (samples_y, pixel_y) = axis(origin_y, tile.y);
        Some(Window {
            samples_x,
            samples_y,
            pixel_x,
            pixel_y,
            stride: self.stride(),
        })
    }

    /// The page's path in a timelapse directory: `<level>/<y>/<x>`.
    pub fn path(self) -> String {
        format!("{}/{}/{}", self.level, self.y, self.x)
    }
}

/// The part of a page one tile fills. Sample `(samples_x.start + i, samples_y.start + j)`
/// comes from tile pixel `(pixel_x + i·stride, pixel_y + j·stride)`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Window {
    pub samples_x: Range<u32>,
    pub samples_y: Range<u32>,
    pub pixel_x: u32,
    pub pixel_y: u32,
    pub stride: u32,
}

impl Window {
    /// Copy the tile's pixels (`tile`, row-major, [`TILE`]² long) onto `page` (row-major,
    /// [`PAGE_SAMPLES`] long).
    pub fn copy(&self, tile: &[u8], page: &mut [u8]) {
        let (page_w, tile_w) = (PAGE as usize, TILE as usize);
        let stride = self.stride as usize;
        for (j, row) in self.samples_y.clone().enumerate() {
            let source = (self.pixel_y as usize + j * stride) * tile_w + self.pixel_x as usize;
            let target = row as usize * page_w;
            let samples = self.samples_x.clone();
            let out = &mut page[target + samples.start as usize..target + samples.end as usize];
            for (i, sample) in out.iter_mut().enumerate() {
                *sample = tile[source + i * stride];
            }
        }
    }
}

/// Pages along each side of the canvas at `level`.
pub fn pages_per_side(level: u8) -> u16 {
    CANVAS_TILES >> level
}

/// The pages at `level` that overlap the canvas rectangle `x × y` (canvas pixels, clamped to
/// the canvas), row by row.
pub fn covering(level: u8, x: Range<f64>, y: Range<f64>) -> impl Iterator<Item = PageId> {
    let span = f64::from(PAGE << level);
    let last = f64::from(pages_per_side(level));
    let pages = move |r: Range<f64>| {
        let first = (r.start / span).floor().clamp(0.0, last) as u16;
        let end = (r.end / span).ceil().clamp(0.0, last) as u16;
        first..end
    };
    let (columns, rows) = (pages(x), pages(y));
    rows.flat_map(move |py| columns.clone().map(move |px| PageId::new(level, px, py)))
}

/// The level to draw when one screen pixel spans `canvas_per_pixel` canvas pixels: the
/// coarsest whose samples are no farther apart than a screen pixel, so nothing is skipped
/// that would show.
pub fn level_for(canvas_per_pixel: f64) -> u8 {
    if canvas_per_pixel <= 1.0 {
        return 0;
    }
    (canvas_per_pixel.log2().floor() as u8).min(TOP)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_top_page_is_the_whole_canvas() {
        assert_eq!(TOP, 11);
        assert_eq!(pages_per_side(TOP), 1);
        let top = PageId::new(TOP, 0, 0);
        assert_eq!(top.stride() * PAGE, CANVAS);
        assert_eq!(top.tiles(), (0..CANVAS_TILES, 0..CANVAS_TILES));
        assert_eq!(top.parent(), None);
    }

    #[test]
    fn level_zero_pages_are_tiles() {
        let tile = TileId::new(1036, 703);
        let page = PageId::of_tile(tile);
        let window = page.window(tile).unwrap();
        assert_eq!((window.samples_x, window.samples_y), (0..PAGE, 0..PAGE));
        assert_eq!((window.pixel_x, window.pixel_y, window.stride), (0, 0, 1));
        assert_eq!(page.window(TileId::new(1037, 703)), None);
    }

    #[test]
    fn a_page_contains_its_own_samples_and_its_parent_contains_it() {
        for level in 0..TOP {
            let page = PageId::containing(level, 1_036_517, 703_999);
            let (x, y) = page.origin();
            assert_eq!(PageId::containing(level, x, y), page);
            let last = x + (PAGE - 1) * page.stride();
            assert_eq!(PageId::containing(level, last, y), page);
            if last + page.stride() < CANVAS {
                assert_ne!(PageId::containing(level, last + page.stride(), y), page);
            }
            let parent = page.parent().unwrap();
            assert_eq!(PageId::containing(level + 1, x, y), parent);
        }
    }

    /// Every sample of a page comes from exactly one tile under it, at the canvas pixel the
    /// sampling rule names, including at levels whose stride doesn't divide a tile.
    #[test]
    fn tile_windows_tile_the_page_and_sample_top_left() {
        for level in [1, 3, 4, 5, 7] {
            let page = PageId::containing(level, 1_036_000, 703_000);
            let mut owner = vec![None; PAGE_SAMPLES];
            let (columns, rows) = page.tiles();
            for ty in rows {
                for tx in columns.clone() {
                    let tile = TileId::new(tx, ty);
                    let Some(w) = page.window(tile) else { panic!("{tile:?} is under {page:?}") };
                    for (j, sy) in w.samples_y.clone().enumerate() {
                        for (i, sx) in w.samples_x.clone().enumerate() {
                            let slot = &mut owner[(sy * PAGE + sx) as usize];
                            assert_eq!(*slot, None, "sample ({sx},{sy}) at level {level}");
                            *slot = Some(tile);
                            let (ox, oy) = page.origin();
                            let canvas = (ox + sx * page.stride(), oy + sy * page.stride());
                            let pixel = (
                                u32::from(tx) * TILE + w.pixel_x + i as u32 * w.stride,
                                u32::from(ty) * TILE + w.pixel_y + j as u32 * w.stride,
                            );
                            assert_eq!(pixel, canvas, "sample ({sx},{sy}) at level {level}");
                        }
                    }
                }
            }
            assert!(owner.iter().all(Option::is_some), "level {level} has unfilled samples");
        }
    }

    #[test]
    fn copy_point_samples_the_tile() {
        let tile = TileId::new(1040, 704);
        let pixels: Vec<u8> = (0..TILE * TILE).map(|i| (i % 251) as u8).collect();
        let page = PageId::containing(2, 1_040_000, 704_000);
        let window = page.window(tile).unwrap();
        let mut samples = vec![0; PAGE_SAMPLES];
        window.copy(&pixels, &mut samples);
        let (sx, sy) = (window.samples_x.start + 3, window.samples_y.start + 5);
        let (px, py) = (window.pixel_x + 3 * 4, window.pixel_y + 5 * 4);
        assert_eq!(samples[(sy * PAGE + sx) as usize], pixels[(py * TILE + px) as usize]);
    }

    #[test]
    fn covering_clamps_to_the_canvas_and_spans_page_edges() {
        let pages: Vec<_> = covering(0, 999.0..1001.0, -50.0..10.0).collect();
        assert_eq!(pages, [PageId::new(0, 0, 0), PageId::new(0, 1, 0)]);
        let all: Vec<_> = covering(TOP, -1e9..1e9, -1e9..1e9).collect();
        assert_eq!(all, [PageId::new(TOP, 0, 0)]);
        assert_eq!(covering(0, 5e9..6e9, 0.0..1.0).count(), 0);
    }

    #[test]
    fn level_for_never_skips_visible_samples() {
        assert_eq!(level_for(0.25), 0);
        assert_eq!(level_for(1.0), 0);
        assert_eq!(level_for(1.9), 0);
        assert_eq!(level_for(2.0), 1);
        assert_eq!(level_for(1e9), TOP);
    }
}
