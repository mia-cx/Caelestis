//! The GPU side: page slots in two texture arrays (level 0's palette indices, and the RGBA
//! of every coarser level), a page table naming the slot behind each page in view, and one
//! full-screen draw that filters them (see `map.wgsl`). Pan and zoom only change the view
//! and the table, so they never wait on decoding.
//!
//! Over the map the same draw adds the [`Overlay`]: a heatmap, whose per-area counts sit in
//! a texture of their own, and the tile grid. The heatmap's textures are made the first
//! time one is drawn.
//!
//! Two renderers draw it ([`Map`]): [`MapGpu`] with wgpu, natively and on WebGPU, and
//! `gl::MapGl` with WebGL2. Both run `map.wgsl` on the same [`Uniforms`].

use std::collections::HashSet;
use std::ops::Range;
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use bytemuck::{Pod, Zeroable};
use eframe::{egui, egui_wgpu};
use wpa_pyramid::{PAGE, PageId, TILE, sample_bytes};

use crate::flash::Slot;
use crate::heat::{HEAT_SIDE, Heat, linear_to_srgb, ramp_stops, srgb_to_linear};
use crate::theme::Palette;
use crate::trends::{CONTESTED_SUPPORT, HeatGrid};
use crate::view::{Frame, MARGIN};

/// Tiles this many physical pixels wide or narrower get no grid.
const GRID_FROM_PIXELS: f64 = 40.0;
/// Tiles this many physical pixels wide or wider get the whole grid.
const GRID_FULL_PIXELS: f64 = 160.0;
/// The grid's opacity, zoomed in.
const GRID_OPACITY: f64 = 0.45;
/// No heat grid uploaded yet.
const NO_HEAT: u64 = u64::MAX;

/// How many pages each of the GPU's slot pools holds: level 0's, 1 MB a slot, and the
/// colour levels', 4 MB a slot. Chosen once at startup from the screen, and fixed after.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slots {
    pub indexed: u32,
    pub color: u32,
}

impl Slots {
    /// The most either pool holds, 384 MB in all: the two levels a 4K screen blends. On a
    /// larger drawing area the edges of the finer level fall back to the coarser one.
    pub const MAX: Self = Self { indexed: 64, color: 80 };

    /// Enough slots for a drawing area up to `size` physical pixels, within [`Slots::MAX`].
    ///
    /// A frame blends two levels ([`Frame::new`]): the finer spans up to twice the area's
    /// pixels in samples, the coarser up to once. `n` samples and the view's margin either
    /// side touch at most `ceil((n + 2 margin) / PAGE) + 1` pages across, and one more row
    /// and column keep a pan of a page back and forth from refilling slots. Level 0 is at
    /// most the finer level; the colour levels hold both, the stand-in three levels above the
    /// finer ([`Frame::stand_in`]), and the top page, which stands in for every page. The
    /// stand-in spans twice the view, a quarter of the finer level's samples, and needs no
    /// row or column for a pan: it already reaches half a view past each edge. The segments
    /// fetched ahead, a paused page's neighbours and the levels a zoom in lands on are
    /// decoders on the CPU: a page has one slot whichever segment it shows.
    pub fn for_screen([width, height]: [f64; 2]) -> Self {
        let touched = |samples: f64| ((samples + 2.0 * MARGIN) / f64::from(PAGE)).ceil() as u32 + 1;
        let level = |samples_per_pixel: f64, slack: u32| {
            (touched(width * samples_per_pixel) + slack) * (touched(height * samples_per_pixel) + slack)
        };
        let (finer, coarser, stand_in) = (level(2.0, 1), level(1.0, 1), level(0.5, 0));
        Self { indexed: finer.min(Self::MAX.indexed), color: (finer + coarser + stand_in + 1).min(Self::MAX.color) }
    }
}

/// Page table entries per frame, over both levels.
pub const MAX_ENTRIES: usize = 2048;
/// An entry for a page that has a slot.
pub const PRESENT: u32 = 1 << 31;
/// An entry for a level-0 page drawn from its own slot, whose per-pixel heat is in that
/// slot's layer of the pixel heat texture.
const PIXEL_HEAT: u32 = 1 << 30;
/// The bits of an entry naming how many levels up its stand-in is.
const UP_MASK: u32 = 0xff << 16;
/// Changed rows this close together are uploaded as one write (used by flash and pixel heat).
pub const JOIN_ROWS: u32 = 4;
/// Vertical gap (in rows) within which nearby dirty spans may merge into one 2D upload rect.
const JOIN_RECT_Y: u32 = 8;
/// Extra texel bytes we are willing to upload to avoid an additional `texSubImage3D` /
/// `write_texture` call.
const UPLOAD_CALL_OVERHEAD: usize = 1024;
/// Cap on open 2D rects kept during clustering so worst-case clustering stays linear.
const MAX_ACTIVE_RECTS: usize = 32;
/// Cap on pending slot writes tracked for partial screen redraws before falling back to full.
const MAX_PENDING_WRITES: usize = 256;
/// Extra screen pixels we will shade to merge two nearby scissor rects into one draw call.
const SCREEN_MERGE_OVERHEAD: u64 = 32_768;
/// Max dirty screen rects drawn separately before falling back to a single full redraw.
const MAX_DIRTY_SCREEN_RECTS: usize = 32;

/// A screen-space rectangle in physical pixels, top-left origin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScreenRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Which parts of a cached map image must be re-shaded this frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Redraw {
    /// Camera, page table, palette, overlays, or viewport changed: re-shade the whole map.
    Full,
    /// Only these screen-space rectangles changed since the cached image was drawn.
    Partial(Vec<ScreenRect>),
}

/// Tracks changes between frames so static-camera playback only re-shades the screen pixels
/// whose filter footprint touches a written [`UploadRect`].
#[derive(Default)]
pub struct DirtyMap {
    last_view: Vec<u8>,
    last_table: Vec<u32>,
    last_size: [u32; 2],
    last_view_struct: View,
    generation: u64,
    last_generation: u64,
    force_full: bool,
    pending: Vec<(u8, u32, UploadRect)>,
}

impl DirtyMap {
    /// Mark the cached image invalid (palette, heat, flash, or external state changed).
    pub fn invalidate(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.force_full = true;
        self.pending.clear();
    }

    /// Record a write to `slot` of `page`'s pool.
    pub fn record_write(&mut self, page: PageId, slot: u32, rect: UploadRect) {
        if self.force_full {
            return;
        }
        if self.pending.len() >= MAX_PENDING_WRITES {
            self.force_full = true;
            self.pending.clear();
            return;
        }
        self.pending.push((u8::from(page.level > 0), slot, rect));
    }

    /// Update tracked uniforms from `set_frame`. Returns `true` when `view`, `table`, or
    /// `generation` changed (invalidating the cached image); identical inputs preserve pending
    /// slot writes.
    pub fn set_frame(&mut self, view: &View, table: &[u32]) -> bool {
        let view_bytes = bytemuck::bytes_of(view);
        if self.last_generation != self.generation || self.last_view.as_slice() != view_bytes || self.last_table.as_slice() != table {
            self.last_view.clear();
            self.last_view.extend_from_slice(view_bytes);
            self.last_table.clear();
            self.last_table.extend_from_slice(table);
            self.last_view_struct = *view;
            self.last_generation = self.generation;
            self.force_full = true;
            self.pending.clear();
            true
        } else {
            false
        }
    }

    /// Consume pending changes and compute what must be redrawn for a target of physical
    /// `size` (`[width, height]`).
    pub fn take_redraw(&mut self, size: [u32; 2]) -> Redraw {
        if size[0] == 0 || size[1] == 0 {
            return Redraw::Partial(Vec::new());
        }
        if self.force_full || self.last_size != size {
            self.force_full = false;
            self.last_size = size;
            self.pending.clear();
            return Redraw::Full;
        }
        if self.pending.is_empty() {
            return Redraw::Partial(Vec::new());
        }
        let pending = std::mem::take(&mut self.pending);
        project_dirty(&self.last_view_struct, &self.last_table, size, &pending)
    }
}

/// Project `pending` `(pool, slot, UploadRect)` writes through `view` and `table` onto physical
/// screen rectangles within `size`. Falls back to [`Redraw::Full`] if a stand-in slot changed
/// or dirty area covers more than half the viewport.
fn project_dirty(view: &View, table: &[u32], [vp_w, vp_h]: [u32; 2], pending: &[(u8, u32, UploadRect)]) -> Redraw {
    let scale = f64::from(view.scale);
    if scale <= 0.0 || !scale.is_finite() {
        return Redraw::Full;
    }
    let active_grids = if view.lod <= 0.0 { 1 } else { 2 };
    let mut boxes: Vec<[u32; 4]> = Vec::new();
    for g in &view.grids[..active_grids] {
        if g.size[0] == 0 || g.size[1] == 0 {
            continue;
        }
        let stride = f64::from(1u32 << g.level);
        let base = g.base as usize;
        for cy in 0..g.size[1] {
            for cx in 0..g.size[0] {
                let idx = base + (cy * g.size[0] + cx) as usize;
                let Some(&e) = table.get(idx) else { continue };
                if e == 0 {
                    continue;
                }
                let slot = e & 0xffff;
                let up = (e >> 16) & 0xff;
                let pool = u8::from(g.level + up > 0);
                for &(w_pool, w_slot, w_rect) in pending {
                    if w_pool != pool || w_slot != slot {
                        continue;
                    }
                    if up != 0 {
                        // A stand-in slot changed: fall back to full redraw for simplicity.
                        return Redraw::Full;
                    }
                    let gx0 = f64::from(cx * PAGE + w_rect.x);
                    let gx1 = f64::from(cx * PAGE + w_rect.x + w_rect.width);
                    let gy0 = f64::from(cy * PAGE + w_rect.y);
                    let gy1 = f64::from(cy * PAGE + w_rect.y + w_rect.height);
                    // Bilinear/sharpness filter samples `floor(s - 0.5)` and `+ 1`, so any pixel
                    // with `s in [g0 - 0.5, g1 + 0.5]` may read this rect. Pad by 2 physical px.
                    let to_px_min = |g_min: f64, off: f32, orig: f32| {
                        (((g_min - 0.5 - f64::from(off)) * stride - f64::from(orig)) / scale - 0.5).floor() as i32 - 2
                    };
                    let to_px_max = |g_max: f64, off: f32, orig: f32| {
                        (((g_max + 0.5 - f64::from(off)) * stride - f64::from(orig)) / scale - 0.5).ceil() as i32 + 2
                    };
                    let x0 = to_px_min(gx0, g.offset[0], view.origin[0]).clamp(0, vp_w as i32) as u32;
                    let x1 = to_px_max(gx1, g.offset[0], view.origin[0]).clamp(0, vp_w as i32) as u32;
                    let y0 = to_px_min(gy0, g.offset[1], view.origin[1]).clamp(0, vp_h as i32) as u32;
                    let y1 = to_px_max(gy1, g.offset[1], view.origin[1]).clamp(0, vp_h as i32) as u32;
                    if x0 < x1 && y0 < y1 {
                        merge_screen_box(&mut boxes, [x0, y0, x1, y1]);
                    }
                }
            }
        }
    }
    if boxes.len() > MAX_DIRTY_SCREEN_RECTS {
        return Redraw::Full;
    }
    let area: u64 = boxes.iter().map(|&[x0, y0, x1, y1]| u64::from(x1 - x0) * u64::from(y1 - y0)).sum();
    if area * 2 >= u64::from(vp_w) * u64::from(vp_h) {
        return Redraw::Full;
    }
    Redraw::Partial(
        boxes
            .into_iter()
            .map(|[x0, y0, x1, y1]| ScreenRect { x: x0, y: y0, width: x1 - x0, height: y1 - y0 })
            .collect(),
    )
}

/// Insert `b = [x0, y0, x1, y1]` into `boxes`, merging into an existing box if the union adds
/// at most [`SCREEN_MERGE_OVERHEAD`] pixels.
fn merge_screen_box(boxes: &mut Vec<[u32; 4]>, mut b: [u32; 4]) {
    loop {
        let b_area = u64::from(b[2] - b[0]) * u64::from(b[3] - b[1]);
        let mut best: Option<(usize, u64)> = None;
        for (i, &r) in boxes.iter().enumerate() {
            let u = [r[0].min(b[0]), r[1].min(b[1]), r[2].max(b[2]), r[3].max(b[3])];
            let u_area = u64::from(u[2] - u[0]) * u64::from(u[3] - u[1]);
            let r_area = u64::from(r[2] - r[0]) * u64::from(r[3] - r[1]);
            let extra = u_area.saturating_sub(r_area + b_area);
            if extra <= SCREEN_MERGE_OVERHEAD && best.is_none_or(|(_, e)| extra < e) {
                best = Some((i, extra));
            }
        }
        let Some((idx, _)) = best else {
            boxes.push(b);
            return;
        };
        let r = boxes.swap_remove(idx);
        b = [r[0].min(b[0]), r[1].min(b[1]), r[2].max(b[2]), r[3].max(b[3])];
    }
}

/// A sub-rectangle of a `PAGE × PAGE` page to upload into a GPU texture slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UploadRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl UploadRect {
    /// The whole `PAGE × PAGE` page.
    pub const WHOLE: Self = Self { x: 0, y: 0, width: PAGE, height: PAGE };

    /// Full-width `rows` of a page.
    pub fn rows(rows: Range<u32>) -> Self {
        Self { x: 0, y: rows.start, width: PAGE, height: rows.len() as u32 }
    }

    /// Tightly packed byte size of this rectangle at `level`.
    pub fn bytes(self, level: u8) -> usize {
        (self.width * self.height) as usize * sample_bytes(level)
    }
}

/// A page table entry: `page`'s samples are in `slot`, `up` levels above it (0: itself).
pub fn entry(slot: u32, up: u8) -> u32 {
    PRESENT | u32::from(up) << 16 | slot
}

#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct Grid {
    pub page0: [i32; 2],
    pub size: [u32; 2],
    pub offset: [f32; 2],
    pub level: u32,
    pub base: u32,
}

/// The heatmap's areas in view; `Heat` in `map.wgsl`.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct HeatView {
    offset: [f32; 2],
    size: [u32; 2],
    area: f32,
    tiles: f32,
    end: f32,
    start: f32,
    top: f32,
    support: f32,
    _pad: [f32; 2],
}

/// `View` in `map.wgsl`, field for field with its uniform layout.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct View {
    background: [f32; 4],
    bg_srgb: [f32; 4],
    inv_strides: [f32; 4],
    origin: [f32; 2],
    size: [f32; 2],
    scale: f32,
    lod: f32,
    srgb_target: u32,
    grid_alpha: f32,
    tile0: [f32; 2],
    tile_row0: f32,
    heat_mode: u32,
    flash: f32,
    pixel_top: f32,
    heat_opacity: f32,
    art: f32,
    heat: HeatView,
    ramp: [[f32; 4]; 5],
    grids: [Grid; 2],
}

/// What a frame draws over the map, and how opaque the map's art is. [`Default`] draws the
/// art as it is, with nothing over it.
#[derive(Clone, Copy)]
pub struct Overlay<'a> {
    /// How opaque the art is, 0 to 1 ([`crate::heat::Layers::art`]).
    pub art: f32,
    /// The tile grid, faded in as tiles grow wide enough to tell apart.
    pub grid: bool,
    /// The heatmap draws from `pixels` where they cover, else `areas`.
    pub heat: Option<Heat>,
    /// How strongly the heatmap covers the map, 0 to 1 ([`crate::heat::Layers::opacity`]).
    pub heat_opacity: f32,
    pub areas: Option<&'a HeatGrid>,
    /// The level-0 pages whose slots hold per-pixel heat, and the count at the ramp's top.
    pub pixels: Option<(&'a HashSet<PageId>, f32)>,
    /// The clock the flashes fade by ([`crate::flash::Flashes::now`]); 0 draws none.
    pub flash: f32,
}

impl Default for Overlay<'_> {
    fn default() -> Self {
        Self { art: 1.0, grid: false, heat: None, heat_opacity: 0.0, areas: None, pixels: None, flash: 0.0 }
    }
}

/// What draws the map: its slots, its uniforms, and the draw itself.
pub trait Map {
    /// Draw in `palette`'s colours: its background behind the map and through unpainted
    /// canvas, and its heat ramp. Takes effect from the next [`Map::set_frame`].
    fn set_theme(&mut self, palette: &Palette);
    /// Leave unpainted canvas transparent, so a map under the drawing area shows through it,
    /// or paint it the background. Takes effect from the next [`Map::set_frame`].
    fn set_see_through(&mut self, see_through: bool);
    /// Set the palette: index → sRGB RGBA with straight alpha, as in the manifest.
    fn set_palette(&self, palette: &[[u8; 4]]);
    /// Write `rect` of `page`'s samples (`bytes`, tightly packed row-major) into `slot`.
    fn write(&self, page: PageId, slot: u32, rect: UploadRect, bytes: &[u8]);
    /// Write `rows` of a level-0 slot's per-pixel heat ([`crate::pixels`]): a count per
    /// sample, whole rows.
    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]);
    /// Write `rows` of a slot's flash stamps ([`crate::flash`]): one per sample, whole rows.
    fn write_flash(&self, slot: Slot, rows: Range<u32>, stamps: &[u8]);
    /// Set this frame's view and page table (each grid's entries in turn, as `frame.grids`),
    /// and what it draws over the map. A heat grid's texels are uploaded when they changed.
    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>);
    /// Draws the frame set by [`Map::set_frame`] into `rect`; `None` while the map can't draw
    /// yet (its shaders still compiling), when the caller asks for another frame.
    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback>;
    /// How many page slots each pool holds.
    fn slots(&self) -> Slots;
}

/// The map's uniforms as either renderer writes them: the theme, and each frame's view and
/// page table.
#[derive(Clone)]
pub struct Uniforms {
    srgb_target: bool,
    /// The theme's background and heat ramp, in linear light.
    background: [f32; 4],
    /// `srgb(background.rgb)`, precomputed for `map.wgsl`.
    bg_srgb: [f32; 3],
    ramp: [[f32; 4]; 5],
    /// Unpainted canvas is transparent rather than `background`, for a map under it to show.
    see_through: bool,
    /// The [`HeatGrid::version`] in the heat texture.
    heat_version: Arc<AtomicU64>,
}

/// Which fragment entry point of `map.wgsl` can draw the current frame.
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShaderPath {
    /// General shader: supports stand-ins, empty pages, heatmaps, tile grid, flashes and world edges.
    Full = 0,
    /// Resident in-bounds level-0 view with no overlays (`fs_indexed`).
    Indexed = 1,
    /// Resident in-bounds trilinear colour view (levels 1+) with no overlays (`fs_color`).
    Color = 2,
}

impl ShaderPath {
    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Indexed,
            2 => Self::Color,
            _ => Self::Full,
        }
    }
}

/// What a frame draws with ([`Uniforms::frame`]).
pub struct FrameUniforms<'a> {
    pub view: View,
    pub table: Vec<u32>,
    /// Whether the frame draws a heatmap, whose textures must then exist.
    pub heat: bool,
    /// The heat grid to upload: set when its texels aren't in the heat texture yet.
    pub upload: Option<&'a HeatGrid>,
    /// Specialized shader path safe for this frame.
    pub path: ShaderPath,
}

impl Uniforms {
    /// Uniforms for a target that encodes sRGB itself (`srgb_target`) or not, in `theme`'s
    /// colours.
    pub fn new(srgb_target: bool, theme: &Palette) -> Self {
        let mut uniforms = Self {
            srgb_target,
            background: [0.0; 4],
            bg_srgb: [0.0; 3],
            ramp: [[0.0; 4]; 5],
            see_through: false,
            heat_version: Arc::new(AtomicU64::new(NO_HEAT)),
        };
        uniforms.set_theme(theme);
        uniforms
    }

    /// See [`Map::set_theme`].
    pub fn set_theme(&mut self, palette: &Palette) {
        let [r, g, b, _] = palette.background.to_array().map(|c| srgb_to_linear(f32::from(c) / 255.0));
        self.background = [r, g, b, 1.0];
        self.bg_srgb = [r, g, b].map(linear_to_srgb);
        self.ramp = ramp_stops(&palette.ramp);
    }

    /// See [`Map::set_see_through`].
    pub fn set_see_through(&mut self, see_through: bool) {
        self.see_through = see_through;
    }

    /// The view and page table `frame` draws with, and whether it draws heat (see
    /// [`Map::set_frame`]). The caller uploads the heat grid it names: later frames take its
    /// texels as there.
    pub fn frame<'a>(&self, frame: &Frame, table: &[u32], overlay: Overlay<'a>) -> FrameUniforms<'a> {
        let tiles = frame.reference.map(|r| r / f64::from(TILE));
        let tile_pixels = f64::from(TILE) / frame.scale;
        let fade = ((tile_pixels - GRID_FROM_PIXELS) / (GRID_FULL_PIXELS - GRID_FROM_PIXELS)).clamp(0.0, 1.0);
        let scale = frame.scale as f32;
        let lod = frame.lod as f32;
        let inv_stride = |i: usize| frame.grids.get(i).map_or(1.0, |g| 1.0 / (1u32 << g.level) as f32);
        let mut view = View {
            // Seen through, the background's colour stays but its alpha is 0: the shader then
            // leaves unpainted canvas transparent and matches its look over that colour.
            background: if self.see_through { [self.background[0], self.background[1], self.background[2], 0.0] } else { self.background },
            bg_srgb: [self.bg_srgb[0], self.bg_srgb[1], self.bg_srgb[2], 1.0 / scale],
            inv_strides: [inv_stride(0), inv_stride(1), lod - lod.floor(), 0.0],
            origin: frame.origin.map(|v| v as f32),
            size: frame.size.map(|v| v as f32),
            scale,
            lod,
            srgb_target: u32::from(self.srgb_target),
            grid_alpha: if overlay.grid { (fade * GRID_OPACITY) as f32 } else { 0.0 },
            tile0: tiles.map(|t| (t - t.floor()) as f32),
            tile_row0: tiles[1].floor() as f32,
            art: overlay.art,
            flash: overlay.flash,
            ramp: self.ramp,
            ..Default::default()
        };
        if let Some(heat) = overlay.heat {
            view.heat_mode = match heat {
                Heat::Activity => 1,
                Heat::Contested => 2,
            };
            view.heat_opacity = overlay.heat_opacity;
        }
        let mut table = table[..table.len().min(MAX_ENTRIES)].to_vec();
        if let (Some(_), Some((pages, top))) = (overlay.heat, overlay.pixels) {
            view.pixel_top = top;
            let fine = &frame.grids[0];
            for (entry, page) in table.iter_mut().zip(fine.pages()) {
                if pages.contains(&page) && *entry & UP_MASK == 0 && *entry & PRESENT != 0 {
                    *entry |= PIXEL_HEAT;
                }
            }
        }
        let mut upload = None;
        if let (Some(_), Some(grid)) = (overlay.heat, overlay.areas) {
            let [width, height] = grid.size();
            let fits = width > 0 && height > 0 && width <= HEAT_SIDE && height <= HEAT_SIDE;
            if self.heat_version.swap(grid.version, Ordering::Relaxed) != grid.version && fits {
                upload = Some(grid);
            }
            let area = grid.area();
            let first = [grid.columns.start, grid.rows.start];
            view.heat = HeatView {
                offset: [0, 1].map(|i| (frame.reference[i] / area - f64::from(first[i])) as f32),
                size: grid.size(),
                area: area as f32,
                tiles: grid.tiles(),
                end: grid.end,
                start: grid.start,
                top: grid.legend.top,
                support: CONTESTED_SUPPORT,
                _pad: [0.0; 2],
            };
        }
        let mut base = 0;
        for (grid, out) in frame.grids.iter().zip(&mut view.grids) {
            let stride = f64::from(1u32 << grid.level);
            let first = [grid.columns.start, grid.rows.start];
            let size = [grid.columns.len() as u32, grid.rows.len() as u32];
            *out = Grid {
                page0: first,
                size,
                offset: [0, 1].map(|i| (frame.reference[i] / stride - f64::from(first[i]) * f64::from(PAGE)) as f32),
                level: u32::from(grid.level),
                base,
            };
            base += size[0] * size[1];
        }
        let path = choose_shader_path(&view, &table, frame);
        FrameUniforms { view, table, heat: overlay.heat.is_some(), upload, path }
    }
}

/// Pick a specialized shader when every sampled pixel is guaranteed in-bounds, resident at its
/// own level (`up == 0`), and free of overlays.
fn choose_shader_path(view: &View, table: &[u32], frame: &Frame) -> ShaderPath {
    if view.heat_mode != 0 || view.grid_alpha > 0.0 || view.flash != 0.0 || frame.size[0] <= 0.0 || frame.size[1] <= 0.0 {
        return ShaderPath::Full;
    }
    let grid_dense_and_covered = |g: &Grid, inv_stride: f32| -> bool {
        if g.size[0] == 0 || g.size[1] == 0 {
            return false;
        }
        let cells = (g.size[0] * g.size[1]) as usize;
        let base = g.base as usize;
        let Some(entries) = table.get(base..base + cells) else { return false };
        if !entries.iter().all(|&e| (e & (PRESENT | UP_MASK)) == PRESENT) {
            return false;
        }
        let max_px = [0, 1].map(|i| (frame.size[i] - 1.0).max(0.0).floor());
        for (axis, &max_px) in max_px.iter().enumerate() {
            let s_min = (f64::from(view.origin[axis]) + 0.5 * f64::from(view.scale)) * f64::from(inv_stride) + f64::from(g.offset[axis]);
            let s_max = (f64::from(view.origin[axis]) + (max_px + 0.5) * f64::from(view.scale)) * f64::from(inv_stride) + f64::from(g.offset[axis]);
            let limit = f64::from(g.size[axis] * PAGE);
            if s_min < 1.5 || s_max > limit - 1.5 {
                return false;
            }
        }
        true
    };
    if view.lod <= 0.0 {
        let fine = &view.grids[0];
        if fine.level == 0 && grid_dense_and_covered(fine, view.inv_strides[0]) {
            return ShaderPath::Indexed;
        }
    } else {
        let [fine, coarse] = &view.grids;
        if fine.level > 0
            && coarse.level > 0
            && grid_dense_and_covered(fine, view.inv_strides[0])
            && grid_dense_and_covered(coarse, view.inv_strides[1])
        {
            return ShaderPath::Color;
        }
    }
    ShaderPath::Full
}

/// `palette` (index → sRGB RGBA, straight alpha) as the shader reads it: linear light,
/// premultiplied.
pub fn palette_colours(palette: &[[u8; 4]]) -> Vec<[f32; 4]> {
    palette
        .iter()
        .take(256)
        .map(|&[r, g, b, a]| {
            let a = f32::from(a) / 255.0;
            let [r, g, b] = [r, g, b].map(|c| srgb_to_linear(f32::from(c) / 255.0) * a);
            [r, g, b, a]
        })
        .collect()
}

/// 1-tap fullscreen copy from the persistent offscreen map cache into egui's render pass.
const COPY_WGSL: &str = r"
@group(0) @binding(0) var cached: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let x = f32(i32(i & 1u) * 4 - 1);
    let y = f32(i32(i & 2u) * 2 - 1);
    return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(cached, vec2<i32>(pos.xy), 0);
}
";

/// Offscreen colour texture holding the last rendered map image for partial dirty-rect redraws.
#[derive(Default)]
struct GpuCache {
    dirty: DirtyMap,
    texture: Option<wgpu::Texture>,
    view: Option<wgpu::TextureView>,
    bind_group: Option<wgpu::BindGroup>,
    size: [u32; 2],
}

/// The map drawn with wgpu. Every handle is shared, so a clone draws into the same slots.
#[derive(Clone)]
pub struct MapGpu {
    /// Pipelines for `[ShaderPath::Full, ShaderPath::Indexed, ShaderPath::Color]`.
    pipelines: [wgpu::RenderPipeline; 3],
    /// 1-tap copy pipeline from [`GpuCache`] into the swapchain render pass.
    copy_pipeline: wgpu::RenderPipeline,
    copy_layout: wgpu::BindGroupLayout,
    target: wgpu::TextureFormat,
    /// Persistent offscreen cache for static-camera partial redraws.
    cache: Arc<Mutex<GpuCache>>,
    /// Which pipeline [`Map::set_frame`] selected for the next draw.
    path: Arc<AtomicU8>,
    /// The map's bindings without and with the heatmap's textures, then the same with the
    /// flashes', each made when first drawn with ([`MapGpu::bind_group`]).
    bind_groups: Arc<[OnceLock<wgpu::BindGroup>; 4]>,
    /// Tiny textures bound in place of the heatmap's and the flashes' until those are made.
    stand_ins: [wgpu::Texture; 2],
    indexed: wgpu::Texture,
    color: wgpu::Texture,
    slots: Slots,
    /// The heatmap's textures, made the first time one is drawn ([`MapGpu::heat`]).
    heat: Arc<OnceLock<HeatTextures>>,
    /// Per slot of each pool, its page's flash stamps, made with the first flash.
    flash: Arc<OnceLock<[wgpu::Texture; 2]>>,
    /// What making them takes.
    device: wgpu::Device,
    layout: wgpu::BindGroupLayout,
    queue: wgpu::Queue,
    palette: wgpu::Buffer,
    view: wgpu::Buffer,
    table: wgpu::Buffer,
    uniforms: Uniforms,
}

/// The heatmap's textures, about 100 MB.
struct HeatTextures {
    /// A layer per measure the heatmap reads: its per-area counts.
    heat: wgpu::Texture,
    /// Per level-0 slot, its page's per-pixel heat.
    pixel_heat: wgpu::Texture,
}

/// A 2D array of `layers` textures `side` texels square, which the map samples and the CPU
/// writes.
///
/// Natively, wgpu zeroes a layer before its first use with a buffer copy per layer unless the
/// texture can be rendered to, which for full slot pools is hundreds of MB in one frame; a
/// renderable texture is cleared with a render pass instead. `Rgba32Float` keeps the copy.
fn slots(device: &wgpu::Device, label: &str, format: wgpu::TextureFormat, side: u32, layers: u32) -> wgpu::Texture {
    let usage = wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST;
    let usage = match format {
        wgpu::TextureFormat::Rgba32Float => usage,
        _ => usage | wgpu::TextureUsages::RENDER_ATTACHMENT,
    };
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width: side, height: side, depth_or_array_layers: layers },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage,
        view_formats: &[],
    })
}

impl MapGpu {
    /// The map's resources, drawing into `target` in `theme`'s colours, with `pools` of
    /// page slots.
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, target: wgpu::TextureFormat, theme: &Palette, pools: Slots) -> Self {
        let shader = device.create_shader_module(wgpu::include_wgsl!("map.wgsl"));
        let indexed = slots(device, "level 0 slots", wgpu::TextureFormat::R8Uint, PAGE, pools.indexed);
        let color = slots(device, "colour slots", wgpu::TextureFormat::Rgba8UnormSrgb, PAGE, pools.color);
        let buffer = |label, size, usage| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: usage | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        };
        let palette = buffer("palette", 256 * 16, wgpu::BufferUsages::UNIFORM);
        let view = buffer("view", size_of::<View>() as u64, wgpu::BufferUsages::UNIFORM);
        let table = buffer("page table", (MAX_ENTRIES * 4) as u64, wgpu::BufferUsages::UNIFORM);

        let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
            ty,
            count: None,
        };
        let buffer_binding = |ty| wgpu::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        };
        let texture_binding = |sample_type| wgpu::BindingType::Texture {
            sample_type,
            view_dimension: wgpu::TextureViewDimension::D2Array,
            multisampled: false,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("map"),
            entries: &[
                entry(0, buffer_binding(wgpu::BufferBindingType::Uniform)),
                entry(1, buffer_binding(wgpu::BufferBindingType::Uniform)),
                entry(2, buffer_binding(wgpu::BufferBindingType::Uniform)),
                entry(3, texture_binding(wgpu::TextureSampleType::Uint)),
                entry(4, texture_binding(wgpu::TextureSampleType::Float { filterable: false })),
                entry(5, texture_binding(wgpu::TextureSampleType::Float { filterable: false })),
                entry(6, texture_binding(wgpu::TextureSampleType::Uint)),
                entry(7, texture_binding(wgpu::TextureSampleType::Uint)),
                entry(8, texture_binding(wgpu::TextureSampleType::Uint)),
            ],
        });
        // Two layers each, the smallest a 2D array takes: their only job is to be bound.
        let stand_ins = [
            slots(device, "no heat", wgpu::TextureFormat::Rgba32Float, 1, 2),
            slots(device, "no pixel heat or flashes", wgpu::TextureFormat::R8Uint, 1, 2),
        ];
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("map"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let make_pipeline = |entry_point| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(entry_point),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some("vs"),
                    compilation_options: Default::default(),
                    buffers: &[],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some(entry_point),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: target,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let pipelines = ["fs", "fs_indexed", "fs_color"].map(make_pipeline);
        let copy_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("map copy"),
            source: wgpu::ShaderSource::Wgsl(COPY_WGSL.into()),
        });
        let copy_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("map copy"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            }],
        });
        let copy_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("map copy"),
            bind_group_layouts: &[Some(&copy_layout)],
            immediate_size: 0,
        });
        let copy_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("map copy"),
            layout: Some(&copy_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &copy_shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &copy_shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        Self {
            pipelines,
            copy_pipeline,
            copy_layout,
            target,
            cache: Arc::default(),
            path: Arc::new(AtomicU8::new(ShaderPath::Full as u8)),
            bind_groups: Arc::default(),
            stand_ins,
            indexed,
            color,
            slots: pools,
            heat: Arc::default(),
            flash: Arc::default(),
            device: device.clone(),
            layout,
            queue: queue.clone(),
            palette,
            view,
            table,
            uniforms: Uniforms::new(target.is_srgb(), theme),
        }
    }

    /// The heatmap's textures, made the first time they are asked for.
    fn heat(&self) -> &HeatTextures {
        self.heat.get_or_init(|| {
            let device = &self.device;
            let heat = slots(device, "heat", wgpu::TextureFormat::Rgba32Float, HEAT_SIDE, 2);
            let pixel_heat = slots(device, "pixel heat", wgpu::TextureFormat::R8Uint, PAGE, self.slots.indexed);
            HeatTextures { heat, pixel_heat }
        })
    }

    /// The map's bindings, with the textures made so far.
    fn bind_group(&self) -> &wgpu::BindGroup {
        let (heat, flash) = (self.heat.get(), self.flash.get());
        self.bind_groups[usize::from(heat.is_some()) + 2 * usize::from(flash.is_some())].get_or_init(|| {
            let [no_areas, no_samples] = &self.stand_ins;
            let [areas, pixels] = heat.map_or([no_areas, no_samples], |heat| [&heat.heat, &heat.pixel_heat]);
            let [fine, coarse] = flash.map_or([no_samples; 2], |[fine, coarse]| [fine, coarse]);
            let buffers = [&self.view, &self.palette, &self.table];
            bind_group(&self.device, &self.layout, buffers, [&self.indexed, &self.color, areas, pixels, fine, coarse])
        })
    }

    /// Draw the frame set by [`Map::set_frame`] directly into `pass`.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        let path = ShaderPath::from_u8(self.path.load(Ordering::Relaxed));
        pass.set_pipeline(&self.pipelines[path as usize]);
        pass.set_bind_group(0, self.bind_group(), &[]);
        pass.draw(0..3, 0..1);
    }

    /// Update the offscreen cache for `size` in `encoder`: full redraw on camera/table/overlay
    /// changes, scissored partial redraws on static-camera slot writes, and zero passes when idle.
    pub fn prepare_cache(&self, encoder: &mut wgpu::CommandEncoder, size: [u32; 2]) {
        if size[0] == 0 || size[1] == 0 {
            return;
        }
        let mut cache = self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if cache.size != size || cache.texture.is_none() {
            let texture = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("map cache"),
                size: wgpu::Extent3d { width: size[0], height: size[1], depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: self.target,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            });
            let view = texture.create_view(&Default::default());
            let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("map copy"),
                layout: &self.copy_layout,
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&view),
                }],
            });
            cache.texture = Some(texture);
            cache.view = Some(view);
            cache.bind_group = Some(bind_group);
            cache.size = size;
            cache.dirty.invalidate();
        }
        let redraw = cache.dirty.take_redraw(size);
        let Some(view) = cache.view.as_ref() else { return };
        match redraw {
            Redraw::Full => {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("map cache full"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    ..Default::default()
                });
                self.draw(&mut pass);
            }
            Redraw::Partial(rects) if !rects.is_empty() => {
                let path = ShaderPath::from_u8(self.path.load(Ordering::Relaxed));
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("map cache partial"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
                    })],
                    ..Default::default()
                });
                pass.set_pipeline(&self.pipelines[path as usize]);
                pass.set_bind_group(0, self.bind_group(), &[]);
                for r in rects {
                    pass.set_scissor_rect(r.x, r.y, r.width, r.height);
                    pass.draw(0..3, 0..1);
                }
            }
            Redraw::Partial(_) => {}
        }
    }

    /// Copy the cached map of `size` into `pass`, falling back to [`Self::draw`] if the cache
    /// does not match `size`.
    pub fn draw_cached(&self, pass: &mut wgpu::RenderPass<'_>, size: [u32; 2]) {
        let bind_group = {
            let cache = self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            (cache.size == size).then(|| cache.bind_group.clone()).flatten()
        };
        if let Some(bg) = bind_group {
            pass.set_pipeline(&self.copy_pipeline);
            pass.set_bind_group(0, &bg, &[]);
            pass.draw(0..3, 0..1);
        } else {
            self.draw(pass);
        }
    }

    #[cfg(test)]
    pub(crate) fn shader_path(&self) -> ShaderPath {
        ShaderPath::from_u8(self.path.load(Ordering::Relaxed))
    }

    #[cfg(test)]
    pub(crate) fn set_shader_path(&self, path: ShaderPath) {
        self.path.store(path as u8, Ordering::Relaxed);
    }
}

impl Map for MapGpu {
    fn set_theme(&mut self, palette: &Palette) {
        self.uniforms.set_theme(palette);
    }

    fn set_see_through(&mut self, see_through: bool) {
        self.uniforms.set_see_through(see_through);
    }

    fn set_palette(&self, palette: &[[u8; 4]]) {
        self.queue.write_buffer(&self.palette, 0, bytemuck::cast_slice(&palette_colours(palette)));
        self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.invalidate();
    }

    fn write(&self, page: PageId, slot: u32, rect: UploadRect, bytes: &[u8]) {
        let texture = if page.level == 0 { &self.indexed } else { &self.color };
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: wgpu::Origin3d { x: rect.x, y: rect.y, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(rect.width * sample_bytes(page.level) as u32),
                rows_per_image: None,
            },
            wgpu::Extent3d { width: rect.width, height: rect.height, depth_or_array_layers: 1 },
        );
        self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.record_write(page, slot, rect);
    }

    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>) {
        let uniforms = self.uniforms.frame(frame, table, overlay);
        if uniforms.heat {
            self.heat();
        }
        if let Some(grid) = uniforms.upload {
            let [width, height] = grid.size();
            for (layer, texels) in grid.texels.iter().enumerate() {
                self.queue.write_texture(
                    wgpu::TexelCopyTextureInfo {
                        texture: &self.heat().heat,
                        mip_level: 0,
                        origin: wgpu::Origin3d { x: 0, y: 0, z: layer as u32 },
                        aspect: wgpu::TextureAspect::All,
                    },
                    bytemuck::cast_slice(texels),
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width * 16), rows_per_image: None },
                    wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
                );
            }
            self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.invalidate();
        }
        self.path.store(uniforms.path as u8, Ordering::Relaxed);
        let changed = self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.set_frame(&uniforms.view, &uniforms.table);
        if changed {
            self.queue.write_buffer(&self.view, 0, bytemuck::bytes_of(&uniforms.view));
            if !uniforms.table.is_empty() {
                self.queue.write_buffer(&self.table, 0, bytemuck::cast_slice(&uniforms.table));
            }
        }
    }

    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]) {
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &self.heat().pixel_heat,
                mip_level: 0,
                origin: wgpu::Origin3d { x: 0, y: rows.start, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            counts,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(PAGE), rows_per_image: None },
            wgpu::Extent3d { width: PAGE, height: rows.len() as u32, depth_or_array_layers: 1 },
        );
        self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.invalidate();
    }

    fn write_flash(&self, (pool, slot): Slot, rows: Range<u32>, stamps: &[u8]) {
        let textures = self.flash.get_or_init(|| {
            [self.slots.indexed, self.slots.color]
                .map(|layers| slots(&self.device, "flashes", wgpu::TextureFormat::R8Uint, PAGE, layers))
        });
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &textures[pool],
                mip_level: 0,
                origin: wgpu::Origin3d { x: 0, y: rows.start, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            stamps,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(PAGE), rows_per_image: None },
            wgpu::Extent3d { width: PAGE, height: rows.len() as u32, depth_or_array_layers: 1 },
        );
        self.cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).dirty.invalidate();
    }

    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback> {
        Some(egui_wgpu::Callback::new_paint_callback(rect, MapPaint { gpu: self.clone(), rect }))
    }

    fn slots(&self) -> Slots {
        self.slots
    }
}

/// Draws the map into egui's render pass, updating the offscreen cache during `prepare`.
struct MapPaint {
    gpu: MapGpu,
    rect: egui::Rect,
}

impl egui_wgpu::CallbackTrait for MapPaint {
    fn prepare(
        &self,
        _device: &wgpu::Device,
        _queue: &wgpu::Queue,
        screen_descriptor: &egui_wgpu::ScreenDescriptor,
        egui_encoder: &mut wgpu::CommandEncoder,
        _callback_resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        let ppp = screen_descriptor.pixels_per_point;
        let left = (self.rect.min.x * ppp).round() as i32;
        let top = (self.rect.min.y * ppp).round() as i32;
        if left == 0 && top == 0 {
            let width = ((self.rect.max.x * ppp).round() as i32 - left).max(0) as u32;
            let height = ((self.rect.max.y * ppp).round() as i32 - top).max(0) as u32;
            self.gpu.prepare_cache(egui_encoder, [width, height]);
        }
        Vec::new()
    }

    fn paint(&self, info: egui::PaintCallbackInfo, pass: &mut wgpu::RenderPass<'static>, _resources: &egui_wgpu::CallbackResources) {
        let vp = info.viewport_in_pixels();
        if vp.left_px == 0 && vp.top_px == 0 {
            self.gpu.draw_cached(pass, [vp.width_px.max(0) as u32, vp.height_px.max(0) as u32]);
        } else {
            self.gpu.draw(pass);
        }
    }
}

/// The map's bindings: its `[view, palette, page table]` buffers and its `[level 0,
/// colour, heat, pixel heat, level 0's flashes, the colour levels']` textures.
fn bind_group(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    [view, palette, table]: [&wgpu::Buffer; 3],
    textures: [&wgpu::Texture; 6],
) -> wgpu::BindGroup {
    let [indexed, color, heat, pixel_heat, flash_indexed, flash_color] = textures.map(|texture| {
        texture.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        })
    });
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("map"),
        layout,
        entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: view.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 1, resource: palette.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 2, resource: table.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&indexed) },
            wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&color) },
            wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&heat) },
            wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::TextureView(&pixel_heat) },
            wgpu::BindGroupEntry { binding: 7, resource: wgpu::BindingResource::TextureView(&flash_indexed) },
            wgpu::BindGroupEntry { binding: 8, resource: wgpu::BindingResource::TextureView(&flash_color) },
        ],
    })
}

/// Cluster `ranges` (sorted, disjoint byte ranges of whole samples at `level`) into tight
/// 2D rectangles to upload, merging nearby spans when the extra pixels cost less than
/// another upload call. Level-0 rectangles are 4-pixel aligned in `x` so row byte lengths
/// always match WebGL2's default 4-byte unpack alignment without extra GL state changes.
pub fn upload_rects(ranges: &[Range<u32>], level: u8) -> Vec<UploadRect> {
    let sample = sample_bytes(level);
    let sample_u32 = sample as u32;
    let align_x = |x0: u32, x1: u32| -> (u32, u32) {
        if level == 0 { (x0 & !3, (x1 + 3) & !3) } else { (x0, x1) }
    };
    #[derive(Clone, Copy)]
    struct Box2d {
        x0: u32,
        x1: u32,
        y0: u32,
        y1: u32,
    }
    impl Box2d {
        fn area(self) -> usize {
            ((self.x1 - self.x0) * (self.y1 - self.y0)) as usize
        }
        fn into_rect(self) -> UploadRect {
            UploadRect { x: self.x0, y: self.y0, width: self.x1 - self.x0, height: self.y1 - self.y0 }
        }
    }
    let mut active: Vec<Box2d> = Vec::new();
    let mut done: Vec<UploadRect> = Vec::new();
    let mut push_span = |sy0: u32, sy1: u32, sx0: u32, sx1: u32| {
        let (sx0, sx1) = align_x(sx0, sx1);
        let mut i = 0;
        while i < active.len() {
            if active[i].y1 + JOIN_RECT_Y < sy0 {
                done.push(active.swap_remove(i).into_rect());
            } else {
                i += 1;
            }
        }
        let span_bytes = ((sx1 - sx0) * (sy1 - sy0)) as usize * sample;
        let mut best: Option<(usize, usize)> = None;
        for (idx, r) in active.iter().enumerate() {
            let ux0 = r.x0.min(sx0);
            let ux1 = r.x1.max(sx1);
            let uy0 = r.y0.min(sy0);
            let uy1 = r.y1.max(sy1);
            let union_bytes = ((ux1 - ux0) * (uy1 - uy0)) as usize * sample;
            let separate_bytes = r.area() * sample + span_bytes;
            let extra = union_bytes.saturating_sub(separate_bytes);
            if extra <= UPLOAD_CALL_OVERHEAD && best.is_none_or(|(_, b)| extra < b) {
                best = Some((idx, extra));
            }
        }
        if let Some((idx, _)) = best {
            let r = &mut active[idx];
            r.x0 = r.x0.min(sx0);
            r.x1 = r.x1.max(sx1);
            r.y0 = r.y0.min(sy0);
            r.y1 = r.y1.max(sy1);
        } else {
            if active.len() >= MAX_ACTIVE_RECTS
                && let Some((oldest, _)) = active.iter().enumerate().min_by_key(|(_, r)| r.y1)
            {
                done.push(active.swap_remove(oldest).into_rect());
            }
            active.push(Box2d { x0: sx0, x1: sx1, y0: sy0, y1: sy1 });
        }
    };
    for range in ranges {
        let s0 = range.start / sample_u32;
        let s1 = range.end / sample_u32;
        if s0 >= s1 {
            continue;
        }
        let (y0, x0) = (s0 / PAGE, s0 % PAGE);
        let (y1, x1) = ((s1 - 1) / PAGE, (s1 - 1) % PAGE + 1);
        if y0 == y1 {
            push_span(y0, y0 + 1, x0, x1);
        } else if x0 == 0 && x1 == PAGE {
            push_span(y0, y1 + 1, 0, PAGE);
        } else {
            push_span(y0, y0 + 1, x0, PAGE);
            if y0 + 1 < y1 {
                push_span(y0 + 1, y1, 0, PAGE);
            }
            push_span(y1, y1 + 1, 0, x1);
        }
    }
    done.extend(active.into_iter().map(Box2d::into_rect));
    done
}

/// Tightly packed bytes of `rect` from `state` (a page at `level`). Zero-copy for
/// full-width or single-row rectangles; packs narrow multi-row rectangles into `scratch`.
pub fn pack_rect<'a>(rect: UploadRect, level: u8, state: &'a [u8], scratch: &'a mut Vec<u8>) -> &'a [u8] {
    let sample = sample_bytes(level);
    if rect.width == PAGE || rect.height == 1 {
        let start = (rect.y * PAGE + rect.x) as usize * sample;
        return &state[start..start + rect.bytes(level)];
    }
    let row_bytes = rect.width as usize * sample;
    scratch.clear();
    scratch.reserve(rect.bytes(level));
    for y in rect.y..rect.y + rect.height {
        let at = (y * PAGE + rect.x) as usize * sample;
        scratch.extend_from_slice(&state[at..at + row_bytes]);
    }
    scratch.as_slice()
}

#[cfg(test)]
mod tests {
    use wpa_pyramid::TOP;

    use super::*;
    use crate::camera::Camera;

    /// Criterion: at any zoom from level 0 to level 3, wherever the view sits on the pages,
    /// and panned a page any way and back, what a screen draws and its stand-in fit its slot
    /// pools; a phone's
    /// and a laptop's pools are no larger than that, and a 4K screen keeps the largest.
    #[test]
    fn the_slot_pools_hold_what_the_screen_draws_at_worst() {
        // A phone, 390×844 points at 3×; a laptop, 1440×900 at 2×; a 4K screen at 1×.
        let screens = [([1170.0, 2532.0], true), ([2880.0, 1800.0], true), ([3840.0, 2160.0], false)];
        const STEPS: u32 = 16;
        for (size, below_max) in screens {
            let slots = Slots::for_screen(size);
            let mut most = [0, 0];
            for level in 0..3 {
                // Up to a hair short of the next level, where the finer level spans the most.
                let fractions = (0..STEPS).map(|k| f64::from(k) / f64::from(STEPS)).chain([1.0 - 1e-9]);
                for lod in fractions.map(|f| f64::from(level) + f) {
                    let span = f64::from(PAGE << level);
                    for (i, j) in (0..STEPS).flat_map(|i| (0..STEPS).map(move |j| (i, j))) {
                        let step = |k| span * f64::from(k) / f64::from(STEPS);
                        let center = [1_000_000.0 + step(i), 700_000.0 + step(j)];
                        for pan in [[1.0, 0.0], [0.0, 1.0], [1.0, 1.0], [1.0, -1.0]] {
                            let panned = [center[0] + pan[0] * span, center[1] + pan[1] * span];
                            let mut pools = [HashSet::new(), HashSet::from([PageId::new(TOP, 0, 0)])];
                            for center in [center, panned] {
                                let frame = Frame::new(&Camera { center, zoom: 0.5f64.powf(lod) }, size);
                                for page in frame.grids.iter().chain(&frame.stand_in()).flat_map(|grid| grid.pages()) {
                                    pools[usize::from(page.level > 0)].insert(page);
                                }
                            }
                            most = [0, 1].map(|p| most[p].max(pools[p].len() as u32));
                        }
                    }
                }
            }
            let [indexed, color] = most;
            assert!(indexed <= slots.indexed || slots.indexed == Slots::MAX.indexed, "{size:?}: {most:?} in {slots:?}");
            assert!(color <= slots.color || slots.color == Slots::MAX.color, "{size:?}: {most:?} in {slots:?}");
            assert_eq!(slots.indexed < Slots::MAX.indexed && slots.color < Slots::MAX.color, below_max, "{size:?}: {slots:?}");
            eprintln!("{size:?}: most {most:?}, slots {slots:?}");
        }
    }

    /// Scattered and clustered dirty byte ranges produce 4-byte-aligned tight 2D rects whose
    /// packed bytes reproduce the target page exactly with far fewer uploaded bytes than full rows.
    #[test]
    fn upload_rects_cover_changes_with_tight_aligned_boxes() {
        for level in [0u8, 1] {
            let sample = sample_bytes(level);
            let mut before = vec![0u8; (PAGE * PAGE) as usize * sample];
            let mut after = before.clone();
            let mut ranges = Vec::new();
            // A 6x6 cluster, two far-apart single pixels on the same row, and a row-wrapping run.
            for y in 200..206 {
                let start = (y * PAGE + 100) as usize * sample;
                let end = start + 6 * sample;
                after[start..end].fill(42);
                ranges.push(start as u32..end as u32);
            }
            for &px in &[500 * PAGE + 10, 500 * PAGE + 900, 700 * PAGE + 998] {
                let len = if px % PAGE == 998 { 5 } else { 1 };
                let start = px as usize * sample;
                let end = start + len * sample;
                after[start..end].fill(99);
                ranges.push(start as u32..end as u32);
            }
            let rects = upload_rects(&ranges, level);
            let mut total_bytes = 0;
            let mut scratch = Vec::new();
            for rect in &rects {
                assert!(rect.x + rect.width <= PAGE && rect.y + rect.height <= PAGE, "{rect:?}");
                assert_eq!((rect.width as usize * sample) % 4, 0, "4-byte row alignment: {rect:?}");
                let bytes = pack_rect(*rect, level, &after, &mut scratch);
                assert_eq!(bytes.len(), rect.bytes(level));
                total_bytes += bytes.len();
                let row_bytes = rect.width as usize * sample;
                for (i, row) in bytes.chunks_exact(row_bytes).enumerate() {
                    let at = ((rect.y as usize + i) * PAGE as usize + rect.x as usize) * sample;
                    before[at..at + row_bytes].copy_from_slice(row);
                }
            }
            assert_eq!(before, after, "level {level} reconstructed state mismatch");
            // 9 touched rows full-width would be 9 * PAGE * sample; tight rects must be tiny.
            assert!(total_bytes < PAGE as usize * sample, "level {level} uploaded {total_bytes} bytes");
        }
    }

    /// Static-camera writes project onto tight screen rectangles; idle frames shade nothing;
    /// camera, table, stand-in, or palette changes force a full redraw.
    #[test]
    fn dirty_map_projects_static_writes_and_invalidates_on_view_change() {
        let size = [1000.0, 1000.0];
        let vp = [1000u32, 1000];
        let uniforms = Uniforms::new(false, &crate::theme::NIGHT);
        let page = PageId::new(0, 1036, 703);
        let view = Frame::new(&Camera { center: [1_036_500.0, 703_500.0], zoom: 1.0 }, size);
        let table: Vec<u32> = view.grids[0].pages().map(|p| if p == page { entry(3, 0) } else { 0 }).collect();
        let f = uniforms.frame(&view, &table, Overlay::default());

        let mut dirty = DirtyMap::default();
        dirty.set_frame(&f.view, &f.table);
        assert_eq!(dirty.take_redraw(vp), Redraw::Full);

        // No writes, same frame: nothing to re-shade.
        dirty.set_frame(&f.view, &f.table);
        assert_eq!(dirty.take_redraw(vp), Redraw::Partial(Vec::new()));

        // Write a 4x4 block at (200, 300) of the visible page: tight partial rect around (200, 300).
        dirty.record_write(page, 3, UploadRect { x: 200, y: 300, width: 4, height: 4 });
        dirty.set_frame(&f.view, &f.table);
        match dirty.take_redraw(vp) {
            Redraw::Partial(rects) => {
                assert_eq!(rects.len(), 1, "{rects:?}");
                let r = rects[0];
                assert!(r.x <= 199 && r.x + r.width >= 205, "{r:?}");
                assert!(r.y <= 299 && r.y + r.height >= 305, "{r:?}");
                assert!(r.width < 20 && r.height < 20, "tight rect: {r:?}");
            }
            Redraw::Full => panic!("expected partial redraw"),
        }

        // Write to an unrelated slot: nothing visible changed.
        dirty.record_write(page, 9, UploadRect { x: 0, y: 0, width: 100, height: 100 });
        dirty.set_frame(&f.view, &f.table);
        assert_eq!(dirty.take_redraw(vp), Redraw::Partial(Vec::new()));

        // Moving the camera invalidates the cache.
        let panned = Frame::new(&Camera { center: [1_036_510.0, 703_500.0], zoom: 1.0 }, size);
        let f2 = uniforms.frame(&panned, &table, Overlay::default());
        dirty.set_frame(&f2.view, &f2.table);
        assert_eq!(dirty.take_redraw(vp), Redraw::Full);
    }
}
