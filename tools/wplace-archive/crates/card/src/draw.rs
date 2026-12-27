//! The art of one [`Frame`], drawn on the CPU as the player's shader draws it
//! (`bins/player/src/map.wgsl`, `fs`, without the heatmap or the tile grid) over an opaque
//! background: each pixel finds the canvas point under its centre and filters the pyramid
//! there, trilinear between the two levels around the zoom, or zoomed in past one pixel per
//! canvas pixel, level 0 with anti-aliased pixel edges. The arithmetic is the shader's, in
//! `f32` from the same uniforms, so a card shows the pixels the player shows.
//!
//! Each pixel depends only on the samples under it, so an animation repaints only the
//! [`Blocks`] whose samples changed.

use std::collections::BTreeMap;
use std::ops::Range;

use wpa_pyramid::{PAGE, PAGE_SAMPLES, PageId};
use wpa_view::flash;
use wpa_view::frame::Frame;

use crate::street::Street;

/// Premultiplied linear RGBA, as the shader computes in.
type Colour = [f32; 4];

const CLEAR: Colour = [0.0; 4];
/// The side of a block of pixels an animation repaints together: small, as changes scatter.
const BLOCK: u32 = 4;
/// Equal steps of linear light [`Look::byte`] starts its search from.
const STARTS: usize = 4096;
/// The groups of samples a page can have flashing at once, one per frame. The shortest frames
/// that follow one another last 62 ms, so 9 start before the first has faded.
const GROUPS: usize = 15;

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
    /// The byte of each of [`STARTS`] equal steps, a byte or so below any value within it.
    starts: Vec<u8>,
}

impl Look {
    /// `palette` is the manifest's (index → sRGB RGBA, straight alpha); `background` sRGB.
    pub fn new(palette: &[[u8; 4]], background: [u8; 3]) -> Self {
        let lut: [f32; 256] = std::array::from_fn(|v| linear(v as f32 / 255.0));
        // srgb_byte rises with its input, so each step is a bisection over f32's ordered bits
        // between 0 and 1.
        let steps: Vec<f32> = (1..=255u8)
            .map(|byte| {
                let (mut low, mut high) = (0u32, 1f32.to_bits());
                while low < high {
                    let mid = low + (high - low) / 2;
                    if srgb_byte(f32::from_bits(mid)) >= byte { high = mid } else { low = mid + 1 }
                }
                f32::from_bits(low)
            })
            .collect();
        let starts = (0..STARTS).map(|i| steps.partition_point(|&step| step <= i as f32 / STARTS as f32) as u8).collect();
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
            starts,
        }
    }

    /// [`srgb_byte`] of `c` in `[0, 1]`, or beyond it clamped.
    fn byte(&self, c: f32) -> u8 {
        let mut byte = self.starts[((c * STARTS as f32) as usize).min(STARTS - 1)];
        while self.steps.get(usize::from(byte)).is_some_and(|&step| step <= c) {
            byte += 1;
        }
        byte
    }
}

/// The samples flashing in one page. Those that changed in the same frame fade as one group.
pub struct Flashes {
    /// Each sample's group, two to a byte; 0 for none.
    groups: Vec<u8>,
    /// Each group's samples, in order, with when they changed in the animation's milliseconds.
    /// A sample that changed again since is in its newer group too.
    changed: [(f64, Vec<u32>); GROUPS],
    /// How strongly white covers each group in the frame being drawn ([`flash::cover`]), and
    /// none of the samples without one.
    covers: [f32; GROUPS + 1],
}

impl Default for Flashes {
    fn default() -> Self {
        Self { groups: vec![0; PAGE_SAMPLES / 2], changed: Default::default(), covers: [0.0; GROUPS + 1] }
    }
}

impl Flashes {
    fn group(&self, sample: u32) -> usize {
        usize::from(self.groups[sample as usize / 2] >> (sample % 2 * 4) & 0xf)
    }

    fn set_group(&mut self, sample: u32, group: usize) {
        let (byte, shift) = (&mut self.groups[sample as usize / 2], sample % 2 * 4);
        *byte = *byte & !(0xf << shift) | (group as u8) << shift;
    }

    /// `samples`, in order, changed `now`.
    pub fn add(&mut self, samples: Vec<u32>, now: f64) {
        let free = self.changed.iter().position(|(_, samples)| samples.is_empty()).expect("a flash fades within a few frames");
        for &sample in &samples {
            self.set_group(sample, free + 1);
        }
        self.covers[free + 1] = 1.0;
        self.changed[free] = (now, samples);
    }

    /// Fade every flash to `now`. Returns the runs of samples this changes, each within a row of
    /// the page.
    pub fn fade(&mut self, now: f64) -> Vec<Range<u32>> {
        let mut runs: Vec<Range<u32>> = Vec::new();
        for at in 0..GROUPS {
            let group = at + 1;
            let (since, mut samples) = std::mem::take(&mut self.changed[at]);
            samples.retain(|&sample| self.group(sample) == group);
            let cover = flash::cover((now - since) / 1000.0);
            self.covers[group] = cover;
            for &sample in &samples {
                match runs.last_mut() {
                    Some(run) if run.end == sample && !sample.is_multiple_of(PAGE) => run.end += 1,
                    _ => runs.push(sample..sample + 1),
                }
                if cover <= 0.0 {
                    self.set_group(sample, 0);
                }
            }
            if cover > 0.0 {
                self.changed[at] = (since, samples);
            }
        }
        runs
    }
}

/// Where the filter reads along one axis for a row or column of pixels: two neighbouring
/// samples, as the cell each is in and its place there, and how far to blend to the second.
struct Tap {
    /// [`OUTSIDE`] past the table's pages.
    cells: [u32; 2],
    at: [u32; 2],
    blend: f32,
}

const OUTSIDE: u32 = u32::MAX;

/// One level's pages in view, as the shader's `Grid` and its page table name them.
struct Table<'a> {
    level: u8,
    size: [u32; 2],
    /// Where the frame's reference point falls, in samples from the grid's corner.
    offset: [f32; 2],
    /// Each cell's page and its samples, row by row; `None` for a page with nothing to draw.
    cells: Vec<(PageId, Option<&'a [u8]>)>,
    /// Each cell's flashes, if any.
    flashes: Vec<Option<&'a Flashes>>,
    /// Where each column and each row of pixels reads.
    taps: [Vec<Tap>; 2],
}

impl Table<'_> {
    /// Where the pixels along `axis` of `frame` read: the shader's `filtered`, a coordinate at a
    /// time. `sharpness` 1 is bilinear; above 1 the blend narrows to an anti-aliased hard edge.
    fn taps(&self, frame: &Frame, axis: usize, sharpness: f32) -> Vec<Tap> {
        // The uniforms, as the player hands them to the shader.
        let (origin, scale) = (frame.origin[axis] as f32, frame.scale as f32);
        let stride = (1u32 << self.level) as f32;
        (0..frame.size[axis] as u32)
            .map(|pixel| {
                let canvas = origin + (pixel as f32 + 0.5) * scale;
                // In samples, edges on integers.
                let p = canvas / stride + self.offset[axis] - 0.5;
                let corner = p.floor();
                let samples = [0, 1].map(|next| u32::try_from(corner as i32 + next).ok().filter(|v| v / PAGE < self.size[axis]));
                Tap {
                    cells: samples.map(|v| v.map_or(OUTSIDE, |v| v / PAGE)),
                    at: samples.map(|v| v.map_or(0, |v| v % PAGE)),
                    blend: ((p - corner - 0.5) * sharpness + 0.5).clamp(0.0, 1.0),
                }
            })
            .collect()
    }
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
        flashes: &'a BTreeMap<PageId, Flashes>,
        samples: impl Fn(PageId) -> Option<&'a [u8]>,
    ) -> Self {
        let tables = frame
            .grids
            .iter()
            .map(|grid| {
                let stride = f64::from(1u32 << grid.level);
                let first = [grid.columns.start, grid.rows.start];
                let mut table = Table {
                    level: grid.level,
                    size: [grid.columns.len() as u32, grid.rows.len() as u32],
                    offset: [0, 1].map(|i| (frame.reference[i] / stride - f64::from(first[i]) * f64::from(PAGE)) as f32),
                    cells: grid.pages().map(|page| (page, samples(page))).collect(),
                    flashes: grid.pages().map(|page| flashes.get(&page)).collect(),
                    taps: Default::default(),
                };
                // Zoomed in, pixels keep hard edges.
                let sharpness = if frame.lod <= 0.0 { 1.0 / frame.scale as f32 } else { 1.0 };
                table.taps = [0, 1].map(|axis| table.taps(frame, axis, sharpness));
                table
            })
            .collect();
        Self { look, frame, street, tables }
    }

    /// The shader's `texel`: sample `i` of cell `cell` of `table`.
    #[inline(always)]
    fn texel(&self, table: &Table, cell: usize, samples: &[u8], i: u32) -> Colour {
        let at = i as usize;
        let colour = if table.level == 0 {
            self.look.palette[usize::from(samples[at])]
        } else {
            let s = &samples[4 * at..4 * at + 4];
            let lut = &self.look.lut;
            [lut[usize::from(s[0])], lut[usize::from(s[1])], lut[usize::from(s[2])], f32::from(s[3]) / 255.0]
        };
        match table.flashes[cell].map(|flashes| flashes.covers[flashes.group(i)]) {
            Some(cover) if cover > 0.0 => mix(colour, [1.0; 4], cover),
            _ => colour,
        }
    }

    /// The shader's `filtered`: `table` filtered where the pixel's column and row read,
    /// transparent outside its pages.
    #[inline(always)]
    fn filtered(&self, table: &Table, x: &Tap, y: &Tap) -> Colour {
        let texel = |dx: usize, dy: usize| {
            if x.cells[dx] == OUTSIDE || y.cells[dy] == OUTSIDE {
                return CLEAR;
            }
            let cell = (y.cells[dy] * table.size[0] + x.cells[dx]) as usize;
            match table.cells[cell].1 {
                Some(samples) => self.texel(table, cell, samples, y.at[dy] * PAGE + x.at[dx]),
                None => CLEAR,
            }
        };
        let top = mix(texel(0, 0), texel(1, 0), x.blend);
        let bottom = mix(texel(0, 1), texel(1, 1), x.blend);
        mix(top, bottom, y.blend)
    }

    /// Paint the pixels `x` × `y` of `rgb`, rows of the frame's width in RGB.
    fn paint_rect(&self, x: Range<u32>, y: Range<u32>, rgb: &mut [u8]) {
        let width = self.frame.size[0] as usize;
        // How far to blend to the coarser level.
        let coarser = self.frame.lod as f32 - (self.frame.lod as f32).floor();
        let fine = &self.tables[0];
        let coarse = self.tables.get(1);
        for py in y {
            for px in x.clone() {
                let read = |table: &Table| self.filtered(table, &table.taps[0][px as usize], &table.taps[1][py as usize]);
                let c = match coarse {
                    Some(coarse) => mix(read(fine), read(coarse), coarser),
                    None => read(fine),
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
        for (by, row) in (0..).step_by(BLOCK as usize).zip(blocks.marked.chunks(blocks.columns as usize)) {
            // Neighbouring blocks in one go.
            let mut bx = 0;
            for run in row.chunk_by(|a, b| a == b) {
                let end = bx + run.len() as u32 * BLOCK;
                if run[0] {
                    self.paint_rect(bx..end.min(width), by..(by + BLOCK).min(height), rgb);
                }
                bx = end;
            }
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
