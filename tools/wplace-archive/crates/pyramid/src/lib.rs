//! **wpa-pyramid**: the timelapse's level-of-detail pages: where they are and what they hold.
//!
//! A page is always [`PAGE`]×[`PAGE`] samples. At level `n` a page covers 2ⁿ×2ⁿ tiles, and
//! sample `(i, j)` of page `(x, y)` stands for the canvas area
//! `[(x·PAGE + i)·2ⁿ, +2ⁿ) × [(y·PAGE + j)·2ⁿ, +2ⁿ)`. Level 0 pages are the tiles themselves,
//! and level [`TOP`] holds the whole canvas in one page.
//!
//! Level 0 samples are palette indices, 1 byte each (0 is transparent). Every coarser level
//! averages the four samples under each of its own ([`Reducer`]), so it zooms out without
//! aliasing. Its samples are 4 bytes, RGBA8: premultiplied colour in linear light, each
//! colour channel sRGB-encoded (what a GPU reads as `rgba8unorm-srgb`), alpha linear.
//! [`sample_bytes`] gives the size per level.

mod shard;

use std::ops::Range;

pub use shard::{SHARD_LEVEL, UNITS, shard_of, shard_of_page, shard_units, unit_index, unit_of};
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
/// Samples along each side of the quarter of a page that one child page fills.
const HALF: u32 = PAGE / 2;
/// Bytes per RGBA sample.
const RGBA: usize = 4;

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

    /// Canvas pixels along each side of a sample's area.
    pub fn stride(self) -> u32 {
        1 << self.level
    }

    /// The canvas pixel at the page's top-left corner.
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

    /// The four pages one level down that this one averages, row by row: top-left,
    /// top-right, bottom-left, bottom-right. `None` at level 0.
    pub fn children(self) -> Option<[Self; 4]> {
        let level = self.level.checked_sub(1)?;
        let (x, y) = (self.x * 2, self.y * 2);
        Some([(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)].map(|(x, y)| Self::new(level, x, y)))
    }

    /// The tiles under this page, as column and row ranges.
    pub fn tiles(self) -> (Range<u16>, Range<u16>) {
        let n = 1u16 << self.level;
        let (x, y) = (self.x * n, self.y * n);
        (x..x + n, y..y + n)
    }

    /// The page's path in a timelapse directory: `<level>/<y>/<x>`.
    pub fn path(self) -> String {
        format!("{}/{}/{}", self.level, self.y, self.x)
    }
}

/// Bytes per sample at `level`: a palette index at level 0, RGBA above.
pub fn sample_bytes(level: u8) -> usize {
    if level == 0 { 1 } else { RGBA }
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
/// coarsest whose samples are no larger than a screen pixel, so no visible detail is lost.
pub fn level_for(canvas_per_pixel: f64) -> u8 {
    if canvas_per_pixel <= 1.0 {
        return 0;
    }
    (canvas_per_pixel.log2().floor() as u8).min(TOP)
}

/// Premultiplied RGBA in linear light, each channel in `[0, 1]`.
type Linear = [f32; 4];

const TRANSPARENT: Linear = [0.0; 4];

/// The reduction filter: one sample from the 2×2 block one level down that shares its area,
/// row by row. An area average (box filter).
fn filter(block: [Linear; 4]) -> Linear {
    std::array::from_fn(|c| block.iter().map(|s| s[c]).sum::<f32>() / 4.0)
}

/// Builds coarse pages from the level below. Holds the conversions into linear light.
pub struct Reducer {
    /// Palette index → linear premultiplied colour.
    palette: [Linear; 256],
    /// sRGB-encoded byte → linear value.
    srgb: [f32; 256],
}

impl Reducer {
    /// `palette` is the manifest's: palette index → sRGB colour with straight alpha.
    pub fn new(palette: &[[u8; 4]]) -> Self {
        let srgb = std::array::from_fn(|v| srgb_eotf(v as f32 / 255.0));
        let palette = std::array::from_fn(|i| {
            let Some(&[r, g, b, a]) = palette.get(i) else { return TRANSPARENT };
            let alpha = f32::from(a) / 255.0;
            [srgb[r as usize] * alpha, srgb[g as usize] * alpha, srgb[b as usize] * alpha, alpha]
        });
        Self { palette, srgb }
    }

    /// Recompute, in `parent` (the samples of `child`'s parent page), every sample that reads
    /// samples `columns × rows` of `child`, whose samples are `samples`: `None` when it has no
    /// data, which reads as transparent. Returns the recomputed columns and rows of `parent`.
    /// Each parent sample reads only the 2×2 block under it, so no other child is needed.
    pub fn reduce(
        &self,
        child: PageId,
        samples: Option<&[u8]>,
        columns: Range<u32>,
        rows: Range<u32>,
        parent: &mut [u8],
    ) -> (Range<u32>, Range<u32>) {
        let axis = |at: u16, r: Range<u32>| {
            let offset = u32::from(at % 2) * HALF;
            offset + r.start / 2..offset + r.end.div_ceil(2)
        };
        let (columns, rows) = (axis(child.x, columns), axis(child.y, rows));
        for j in rows.clone() {
            let [start, end] = [columns.start, columns.end].map(|i| (j * PAGE + i) as usize * RGBA);
            let out = &mut parent[start..end];
            let Some(samples) = samples else {
                out.fill(0);
                continue;
            };
            let y = 2 * (j % HALF);
            // Flat areas repeat the same 2×2 block along a row. Compare its four
            // stored samples before doing the conversions to and from linear light.
            let mut last = None;
            for (i, sample) in columns.clone().zip(out.chunks_exact_mut(RGBA)) {
                let x = 2 * (i % HALF);
                let at = |dx, dy| {
                    let index = ((y + dy) * PAGE + x + dx) as usize;
                    if child.level == 0 {
                        [samples[index], 0, 0, 0]
                    } else {
                        samples.as_chunks::<RGBA>().0[index]
                    }
                };
                let block = [at(0, 0), at(1, 0), at(0, 1), at(1, 1)];
                let colour = match last {
                    Some((previous, colour)) if previous == block => colour,
                    _ => encode(filter(block.map(|s| self.linear(child.level, s)))),
                };
                last = Some((block, colour));
                sample.copy_from_slice(&colour);
            }
        }
        (columns, rows)
    }

    /// A palette index (in the first byte) or RGBA sample, in linear light.
    fn linear(&self, level: u8, sample: [u8; RGBA]) -> Linear {
        if level == 0 {
            return self.palette[usize::from(sample[0])];
        }
        let [r, g, b, a] = sample.map(usize::from);
        [self.srgb[r], self.srgb[g], self.srgb[b], a as f32 / 255.0]
    }
}

/// Clamp RGBA8 samples back to premultiplied colour, where no channel holds more light than
/// its alpha covers. A lossy codec's output can break that, which would draw colour onto
/// transparent canvas.
pub fn clamp_premultiplied(samples: &mut [u8]) {
    let limit: [u8; 256] = std::array::from_fn(|a| encode([a as f32 / 255.0; 4])[0]);
    for sample in samples.chunks_exact_mut(RGBA) {
        let max = limit[usize::from(sample[3])];
        for channel in &mut sample[..3] {
            *channel = (*channel).min(max);
        }
    }
}

/// A linear premultiplied colour as an RGBA8 sample.
fn encode([r, g, b, a]: Linear) -> [u8; 4] {
    let byte = |v: f32| (v * 255.0).round() as u8;
    [byte(srgb_oetf(r)), byte(srgb_oetf(g)), byte(srgb_oetf(b)), byte(a)]
}

/// sRGB-encoded value → linear light.
fn srgb_eotf(v: f32) -> f32 {
    if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

/// Linear light → sRGB-encoded value.
fn srgb_oetf(c: f32) -> f32 {
    if c <= 0.003_130_8 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert!(parent.children().unwrap().contains(&page));
        }
        assert_eq!(PageId::new(0, 5, 5).children(), None);
    }

    /// A page of 1-byte samples where 2×2 blocks share an index, so each level-1 sample
    /// reads one palette colour.
    fn blocks(index: impl Fn(u32, u32) -> u8) -> Vec<u8> {
        (0..PAGE * PAGE).map(|s| index(s % PAGE / 2, s / PAGE / 2)).collect()
    }

    /// A page at `level` reduced in full from its children's samples. It starts out
    /// garbage, so every sample must be written.
    fn whole(reducer: &Reducer, level: u8, children: [Option<&[u8]>; 4]) -> Vec<u8> {
        let mut page = vec![u8::MAX; PAGE_SAMPLES * RGBA];
        let ids = PageId::new(level, 0, 0).children().unwrap();
        for (child, samples) in ids.into_iter().zip(children) {
            let rect = reducer.reduce(child, samples, 0..PAGE, 0..PAGE, &mut page);
            assert_eq!(rect, child_quarter(child));
        }
        page
    }

    fn child_quarter(child: PageId) -> (Range<u32>, Range<u32>) {
        let half = |at: u16| u32::from(at % 2) * HALF..u32::from(at % 2) * HALF + HALF;
        (half(child.x), half(child.y))
    }

    fn sample(page: &[u8], i: u32, j: u32) -> [u8; 4] {
        let at = (j * PAGE + i) as usize * RGBA;
        page[at..at + RGBA].try_into().unwrap()
    }

    /// Every opaque byte value survives reduction exactly, through two levels, and
    /// transparent stays zero.
    #[test]
    fn a_uniform_colour_reduces_to_itself() {
        let palette: Vec<[u8; 4]> = (0..=255u8)
            .map(|v| if v == 0 { [0; 4] } else { [v, 255 - v, v / 3, 255] })
            .collect();
        let reducer = Reducer::new(&palette);
        // Index i covers 4×4 level-0 samples, so 2×2 level-1 samples and 1 level-2 sample.
        let tile = blocks(|x, y| ((x / 2 + y / 2 * 7) % 256) as u8);
        let level1 = whole(&reducer, 1, [Some(&tile[..]); 4]);
        let level2 = whole(&reducer, 2, [Some(&level1[..]); 4]);
        for (level, page, scale) in [(1, &level1, 2), (2, &level2, 1)] {
            for j in 0..HALF / 2 {
                for i in 0..HALF / 2 {
                    let expected = palette[((i + j * 7) % 256) as usize];
                    let got = sample(page, i * scale, j * scale);
                    assert_eq!(got, expected, "level {level} sample ({i}, {j})");
                }
            }
        }
        assert!(whole(&reducer, 1, [None; 4]).iter().all(|&b| b == 0));
    }

    /// Point sampling would show a 1-pixel checkerboard as solid black or white; an area
    /// average in linear light is mid-grey, which sRGB encodes as 188.
    #[test]
    fn a_checkerboard_reduces_to_linear_mid_grey() {
        let reducer = Reducer::new(&[[0; 4], [0, 0, 0, 255], [255; 4]]);
        let checks = |dark: u8| -> Vec<u8> {
            let white = |s: u32| (s % PAGE + s / PAGE) % 2 == 1;
            (0..PAGE * PAGE).map(|s| if white(s) { 2 } else { dark }).collect()
        };
        let black_white = checks(1);
        let page = whole(&reducer, 1, [Some(&black_white[..]); 4]);
        assert!(page.chunks(RGBA).all(|s| s == [188, 188, 188, 255]));
        // Against transparent, white is premultiplied: half its light at half alpha.
        let clear_white = checks(0);
        let page = whole(&reducer, 1, [Some(&clear_white[..]); 4]);
        assert!(page.chunks(RGBA).all(|s| s == [188, 188, 188, 128]));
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
