//! The art of one [`Frame`], drawn on the CPU as the player's shader draws it
//! (`bins/player/src/map.wgsl`, `fs`, without the heatmap or the tile grid) over an opaque
//! background: each pixel finds the canvas point under its centre and filters the pyramid
//! there, trilinear between the two levels around the zoom, or zoomed in past one pixel per
//! canvas pixel, level 0 with anti-aliased pixel edges. The arithmetic is the shader's, in
//! `f32` from the same uniforms, so a card shows the pixels the player shows.

use wpa_pyramid::{PAGE, PageId};
use wpa_view::frame::{Frame, Grid};

/// Premultiplied linear RGBA, as the shader computes in.
type Colour = [f32; 4];

const CLEAR: Colour = [0.0; 4];

/// sRGB-encoded value to linear light, as a GPU decodes an sRGB texture.
fn linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

/// Linear light to sRGB-encoded, as the shader's `srgb`.
fn srgb(c: f32) -> f32 {
    if c <= 0.003_130_8 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

/// WGSL's `mix`.
fn mix(a: Colour, b: Colour, t: f32) -> Colour {
    std::array::from_fn(|i| a[i] * (1.0 - t) + b[i] * t)
}

/// One level's pages in view, as the shader's `Grid` and its page table name them.
struct Table<'a> {
    level: u8,
    size: [u32; 2],
    /// Where the frame's reference point falls, in samples from the grid's corner.
    offset: [f32; 2],
    /// Each cell's samples, row by row; `None` for a page with nothing to draw.
    cells: Vec<Option<&'a [u8]>>,
}

/// What the shader reads samples through.
struct Sampler<'a> {
    /// The manifest's palette as the shader's `palette` uniform: linear, premultiplied.
    palette: [Colour; 256],
    /// An sRGB-encoded byte in linear light.
    lut: [f32; 256],
    tables: Vec<Table<'a>>,
}

impl Sampler<'_> {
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
        let Some(samples) = table.cells[(cell[1] * table.size[0] + cell[0]) as usize] else {
            return CLEAR;
        };
        let i = ((y - cell[1] * PAGE) * PAGE + x - cell[0] * PAGE) as usize;
        if table.level == 0 {
            return self.palette[usize::from(samples[i])];
        }
        let s = &samples[4 * i..4 * i + 4];
        [self.lut[usize::from(s[0])], self.lut[usize::from(s[1])], self.lut[usize::from(s[2])], f32::from(s[3]) / 255.0]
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
}

/// The shader's `at_level`: canvas point `canvas` (relative to the frame's reference) in
/// `table`'s samples.
fn at_level(table: &Table, canvas: [f32; 2]) -> [f32; 2] {
    let stride = (1u32 << table.level) as f32;
    std::array::from_fn(|i| canvas[i] / stride + table.offset[i])
}

/// `frame` drawn over `background` (sRGB) as rows of RGB, with the manifest's `palette`
/// (index → sRGB RGBA, straight alpha) and each page's samples at the moment shown from
/// `samples`, `None` for a page with nothing to draw.
pub fn art<'a>(frame: &Frame, palette: &[[u8; 4]], background: [u8; 3], samples: impl Fn(PageId) -> Option<&'a [u8]>) -> Vec<u8> {
    let lut: [f32; 256] = std::array::from_fn(|v| linear(v as f32 / 255.0));
    let sampler = Sampler {
        palette: std::array::from_fn(|i| match palette.get(i) {
            Some(&[r, g, b, a]) => {
                let a = f32::from(a) / 255.0;
                [lut[usize::from(r)] * a, lut[usize::from(g)] * a, lut[usize::from(b)] * a, a]
            }
            None => CLEAR,
        }),
        lut,
        tables: frame.grids.iter().map(|grid| table(frame, grid, &samples)).collect(),
    };
    let bg = background.map(|c| lut[usize::from(c)]);
    // The uniforms, as the player hands them to the shader.
    let origin = frame.origin.map(|v| v as f32);
    let scale = frame.scale as f32;
    let lod = frame.lod as f32;
    let [width, height] = frame.size.map(|v| v as usize);
    let mut out = Vec::with_capacity(width * height * 3);
    for y in 0..height {
        for x in 0..width {
            let canvas = [origin[0] + (x as f32 + 0.5) * scale, origin[1] + (y as f32 + 0.5) * scale];
            let fine = &sampler.tables[0];
            let c = if lod <= 0.0 {
                sampler.filtered(fine, at_level(fine, canvas), 1.0 / scale)
            } else {
                let c = sampler.filtered(fine, at_level(fine, canvas), 1.0);
                match sampler.tables.get(1) {
                    Some(coarse) => mix(c, sampler.filtered(coarse, at_level(coarse, canvas), 1.0), lod - lod.floor()),
                    None => c,
                }
            };
            // Over the opaque background, then encoded for an 8-bit target.
            out.extend((0..3).map(|i| (srgb(c[i] + bg[i] * (1.0 - c[3])).clamp(0.0, 1.0) * 255.0).round() as u8));
        }
    }
    out
}

/// `grid`'s page table: its cells row by row, each column wrapped onto the world.
fn table<'a>(frame: &Frame, grid: &Grid, samples: &impl Fn(PageId) -> Option<&'a [u8]>) -> Table<'a> {
    let stride = f64::from(1u32 << grid.level);
    let first = [grid.columns.start, grid.rows.start];
    Table {
        level: grid.level,
        size: [grid.columns.len() as u32, grid.rows.len() as u32],
        offset: [0, 1].map(|i| (frame.reference[i] / stride - f64::from(first[i]) * f64::from(PAGE)) as f32),
        cells: grid.pages().map(samples).collect(),
    }
}
