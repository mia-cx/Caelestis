//! The art of one [`Frame`], drawn on the CPU as the player's shader draws it
//! (`bins/player/src/map.wgsl`, `fs`, without the heatmap or the tile grid) over an opaque
//! background: each pixel finds the canvas point under its centre and filters the pyramid
//! there, trilinear between the two levels around the zoom, or zoomed in past one pixel per
//! canvas pixel, level 0 with anti-aliased pixel edges. The arithmetic is the shader's, in
//! `f32` from the same uniforms, so a card shows the pixels the player shows.
//!
//! Each pixel depends only on the samples under it, so an animation repaints only the
//! [`Blocks`] whose samples changed.

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

use wpa_pyramid::{PAGE, PageId};
use wpa_view::frame::Frame;

use crate::street::Street;

/// Premultiplied linear RGBA, as the shader computes in.
type Colour = [f32; 4];

const CLEAR: Colour = [0.0; 4];
/// The side of a block of pixels an animation repaints together.
const BLOCK: u32 = 16;

/// sRGB-encoded value to linear light, as a GPU decodes an sRGB texture.
fn linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

/// Linear light to an 8-bit target's sRGB byte, as the shader's `srgb` and the target's
/// rounding make it.
fn srgb_byte(c: f32) -> u8 {
    let encoded = if c <= 0.003_130_8 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
    (encoded.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// WGSL's `mix`.
fn mix(a: Colour, b: Colour, t: f32) -> Colour {
    std::array::from_fn(|i| a[i] * (1.0 - t) + b[i] * t)
}

/// The colours a card draws in, worked out once.
pub struct Look {
    /// The manifest's palette as the shader's `palette` uniform: linear, premultiplied.
    palette: [Colour; 256],
    /// An sRGB-encoded byte in linear light.
    lut: [f32; 256],
    /// The background, linear.
    background: [f32; 3],
    /// The least linear value [`srgb_byte`] takes to each byte above 0, so encoding is a
    /// search rather than a power.
    steps: Vec<f32>,
}

impl Look {
    /// `palette` is the manifest's (index → sRGB RGBA, straight alpha); `background` sRGB.
    pub fn new(palette: &[[u8; 4]], background: [u8; 3]) -> Self {
        let lut: [f32; 256] = std::array::from_fn(|v| linear(v as f32 / 255.0));
        // srgb_byte rises with its input, so each step is a bisection over f32's ordered bits
        // between 0 and 1.
        let steps = (1..=255u8)
            .map(|byte| {
                let (mut low, mut high) = (0u32, 1f32.to_bits());
                while low < high {
                    let mid = low + (high - low) / 2;
                    if srgb_byte(f32::from_bits(mid)) >= byte { high = mid } else { low = mid + 1 }
                }
                f32::from_bits(low)
            })
            .collect();
        Self {
            palette: std::array::from_fn(|i| match palette.get(i) {
                Some(&[r, g, b, a]) => {
                    let a = f32::from(a) / 255.0;
                    [lut[usize::from(r)] * a, lut[usize::from(g)] * a, lut[usize::from(b)] * a, a]
                }
                None => CLEAR,
            }),
            background: background.map(|c| lut[usize::from(c)]),
            lut,
            steps,
        }
    }

    /// [`srgb_byte`] of `c` in `[0, 1]`, or beyond it clamped.
    fn byte(&self, c: f32) -> u8 {
        self.steps.partition_point(|&step| step <= c) as u8
    }
}

/// A sample that changed.
pub struct Flash {
    /// When, in the animation's milliseconds.
    pub at: f64,
    /// How strongly white covers it in the frame being drawn ([`wpa_view::flash::cover`]).
    pub cover: f32,
}

/// The samples flashing in each page, by index.
pub type Flashes = BTreeMap<PageId, HashMap<u32, Flash>>;

/// One level's pages in view, as the shader's `Grid` and its page table name them.
struct Table<'a> {
    level: u8,
    size: [u32; 2],
    /// Where the frame's reference point falls, in samples from the grid's corner.
    offset: [f32; 2],
    /// Each cell's page and its samples, row by row; `None` for a page with nothing to draw.
    cells: Vec<(PageId, Option<&'a [u8]>)>,
    /// Each cell's flashes, if any.
    flashes: Vec<Option<&'a HashMap<u32, Flash>>>,
}

/// One frame's art at one moment: the frame's uniforms and the samples it reads.
pub struct Art<'a> {
    look: &'a Look,
    frame: &'a Frame,
    street: Option<&'a Street>,
    tables: Vec<Table<'a>>,
}

impl<'a> Art<'a> {
    /// `frame` with each page's samples at the moment from `samples`, `None` for a page with
    /// nothing to draw, and its `flashes` over them.
    pub fn new(
        look: &'a Look,
        frame: &'a Frame,
        street: Option<&'a Street>,
        flashes: &'a Flashes,
        samples: impl Fn(PageId) -> Option<&'a [u8]>,
    ) -> Self {
        let tables = frame
            .grids
            .iter()
            .map(|grid| {
                let stride = f64::from(1u32 << grid.level);
                let first = [grid.columns.start, grid.rows.start];
                Table {
                    level: grid.level,
                    size: [grid.columns.len() as u32, grid.rows.len() as u32],
                    offset: [0, 1].map(|i| (frame.reference[i] / stride - f64::from(first[i]) * f64::from(PAGE)) as f32),
                    cells: grid.pages().map(|page| (page, samples(page))).collect(),
                    flashes: grid.pages().map(|page| flashes.get(&page)).collect(),
                }
            })
            .collect();
        Self { look, frame, street, tables }
    }

    /// The shader's `texel`: sample `at` of `table`, transparent outside its pages.
    fn texel(&self, table: &Table, at: [i32; 2]) -> Colour {
        if at[0] < 0 || at[1] < 0 {
            return CLEAR;
        }
        let [x, y] = at.map(|v| v as u32);
        let cell = [x / PAGE, y / PAGE];
        if cell[0] >= table.size[0] || cell[1] >= table.size[1] {
            return CLEAR;
        }
        let cell_at = (cell[1] * table.size[0] + cell[0]) as usize;
        let (_, Some(samples)) = table.cells[cell_at] else {
            return CLEAR;
        };
        let i = ((y - cell[1] * PAGE) * PAGE + x - cell[0] * PAGE) as usize;
        let colour = if table.level == 0 {
            self.look.palette[usize::from(samples[i])]
        } else {
            let s = &samples[4 * i..4 * i + 4];
            let lut = &self.look.lut;
            [lut[usize::from(s[0])], lut[usize::from(s[1])], lut[usize::from(s[2])], f32::from(s[3]) / 255.0]
        };
        match table.flashes[cell_at].and_then(|flashes| flashes.get(&(i as u32))) {
            Some(flash) => mix(colour, [1.0; 4], flash.cover),
            None => colour,
        }
    }

    /// The shader's `filtered`: `table` filtered at `s` (samples, edges on integers).
    /// `sharpness` 1 is bilinear; above 1 the blend narrows to an anti-aliased hard edge.
    fn filtered(&self, table: &Table, s: [f32; 2], sharpness: f32) -> Colour {
        let p = s.map(|v| v - 0.5);
        let corner = p.map(f32::floor);
        let f: [f32; 2] = std::array::from_fn(|i| ((p[i] - corner[i] - 0.5) * sharpness + 0.5).clamp(0.0, 1.0));
        let at = corner.map(|v| v as i32);
        let texel = |dx, dy| self.texel(table, [at[0] + dx, at[1] + dy]);
        let top = mix(texel(0, 0), texel(1, 0), f[0]);
        let bottom = mix(texel(0, 1), texel(1, 1), f[0]);
        mix(top, bottom, f[1])
    }

    /// Paint the pixels `x` × `y` of `rgb`, rows of the frame's width in RGB.
    fn paint_rect(&self, x: Range<u32>, y: Range<u32>, rgb: &mut [u8]) {
        let frame = self.frame;
        // The uniforms, as the player hands them to the shader.
        let origin = frame.origin.map(|v| v as f32);
        let scale = frame.scale as f32;
        let lod = frame.lod as f32;
        let width = frame.size[0] as usize;
        let at_level = |table: &Table, canvas: [f32; 2]| -> [f32; 2] {
            let stride = (1u32 << table.level) as f32;
            std::array::from_fn(|i| canvas[i] / stride + table.offset[i])
        };
        let fine = &self.tables[0];
        for py in y {
            for px in x.clone() {
                let canvas = [origin[0] + (px as f32 + 0.5) * scale, origin[1] + (py as f32 + 0.5) * scale];
                let c = if lod <= 0.0 {
                    self.filtered(fine, at_level(fine, canvas), 1.0 / scale)
                } else {
                    let c = self.filtered(fine, at_level(fine, canvas), 1.0);
                    match self.tables.get(1) {
                        Some(coarse) => mix(c, self.filtered(coarse, at_level(coarse, canvas), 1.0), lod - lod.floor()),
                        None => c,
                    }
                };
                // Over the opaque background, then encoded for an 8-bit target.
                let at = (py as usize * width + px as usize) * 3;
                let bg = match self.street {
                    Some(street) if c[3] < 1.0 => street.rgb(at / 3).map(|v| self.look.lut[usize::from(v)]),
                    _ => self.look.background,
                };
                for i in 0..3 {
                    rgb[at + i] = self.look.byte(c[i] + bg[i] * (1.0 - c[3]));
                }
            }
        }
    }

    /// Paint every pixel `blocks` marks into `rgb`.
    pub fn paint(&self, blocks: &Blocks, rgb: &mut [u8]) {
        let [width, height] = self.frame.size.map(|v| v as u32);
        for (i, _) in blocks.marked.iter().enumerate().filter(|(_, marked)| **marked) {
            let [bx, by] = [i as u32 % blocks.columns, i as u32 / blocks.columns].map(|v| v * BLOCK);
            self.paint_rect(bx..(bx + BLOCK).min(width), by..(by + BLOCK).min(height), rgb);
        }
    }

    /// Mark in `blocks` every pixel whose colour may read samples `samples` (a run of sample
    /// indices) of `page`.
    pub fn touch(&self, page: PageId, samples: Range<u32>, blocks: &mut Blocks) {
        if samples.is_empty() {
            return;
        }
        let rows = [samples.start / PAGE, (samples.end - 1) / PAGE];
        let columns = if rows[0] == rows[1] { [samples.start % PAGE, (samples.end - 1) % PAGE] } else { [0, PAGE - 1] };
        let frame = self.frame;
        for table in self.tables.iter().filter(|table| table.level == page.level) {
            let stride = f64::from(1u32 << table.level);
            for (cell, _) in table.cells.iter().enumerate().filter(|(_, (id, _))| *id == page) {
                let corner = [cell as u32 % table.size[0], cell as u32 / table.size[0]].map(|v| f64::from(v * PAGE));
                // The filter reads a sample for pixels whose centres lie within a sample of
                // its own; a pixel more either side covers rounding.
                let span = |axis: usize, [from, to]: [u32; 2]| {
                    let edge = |s: f64| ((s - f64::from(table.offset[axis])) * stride - frame.origin[axis]) / frame.scale;
                    let low = edge(corner[axis] + f64::from(from) - 1.0).floor() - 1.0;
                    let high = edge(corner[axis] + f64::from(to) + 2.0).ceil() + 1.0;
                    let side = frame.size[axis];
                    low.clamp(0.0, side) as u32..high.clamp(0.0, side) as u32
                };
                blocks.mark(span(0, columns), span(1, rows));
            }
        }
    }
}

/// The frame's pixels in [`BLOCK`]-sided blocks, each marked to be painted or not.
pub struct Blocks {
    columns: u32,
    marked: Vec<bool>,
}

impl Blocks {
    /// Blocks covering `size` pixels, all marked when `all`.
    pub fn new(size: [u32; 2], all: bool) -> Self {
        let [columns, rows] = size.map(|v| v.div_ceil(BLOCK));
        Self { columns, marked: vec![all; (columns * rows) as usize] }
    }

    /// Mark the blocks under pixels `x` × `y`.
    pub fn mark(&mut self, x: Range<u32>, y: Range<u32>) {
        if x.is_empty() || y.is_empty() {
            return;
        }
        for by in y.start / BLOCK..y.end.div_ceil(BLOCK) {
            for bx in x.start / BLOCK..x.end.div_ceil(BLOCK) {
                self.marked[(by * self.columns + bx) as usize] = true;
            }
        }
    }

    pub fn any(&self) -> bool {
        self.marked.contains(&true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Encoding by search gives exactly the bytes the shader's power curve gives.
    #[test]
    fn encoding_by_search_matches_the_curve() {
        let look = Look::new(&[], [0; 3]);
        for i in 0..=100_000 {
            let c = i as f32 / 100_000.0;
            assert_eq!(look.byte(c), srgb_byte(c), "at {c}");
        }
        assert_eq!(look.byte(-0.5), 0);
        assert_eq!(look.byte(1.5), 255);
    }
}
