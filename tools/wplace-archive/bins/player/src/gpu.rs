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
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use bytemuck::{Pod, Zeroable};
use eframe::{egui, egui_wgpu};
use wpa_pyramid::{PAGE, PageId, TILE, sample_bytes};

use crate::flash::Slot;
use crate::kept::{Kept, Patch, Redraw, picture_size, strips};
use crate::heat::{HEAT_SIDE, Heat, ramp_stops, srgb_to_linear};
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
/// Vertical gap (in rows) within which nearby dirty spans may merge into one 2D upload area.
const JOIN_AREA_Y: u32 = 8;
/// Extra texel bytes we are willing to upload to avoid an additional `texSubImage3D` /
/// `write_texture` call.
const UPLOAD_CALL_OVERHEAD: usize = 1024;
/// Cap on open 2D areas kept during clustering so worst-case clustering stays linear.
const MAX_ACTIVE_AREAS: usize = 32;

/// Patch of a page, in samples: `columns` of each of `rows`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Area {
    pub columns: Range<u32>,
    pub rows: Range<u32>,
}

impl Area {
    /// `rows` whole.
    pub fn rows(rows: Range<u32>) -> Self {
        Self { columns: 0..PAGE, rows }
    }

    pub fn samples(&self) -> usize {
        self.columns.len() * self.rows.len()
    }

    /// Tightly packed byte size of this area at `level`.
    pub fn bytes(&self, level: u8) -> usize {
        self.samples() * sample_bytes(level)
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
    pub(crate) flash: f32,
    pixel_top: f32,
    heat_opacity: f32,
    art: f32,
    heat: HeatView,
    ramp: [[f32; 4]; 5],
    grids: [Grid; 2],
}

impl View {
    /// What an empty map draws into this target. The street map shows
    /// through unpainted canvas, and a grid or heat can draw without art.
    pub(crate) fn clear_color(&self, table: &[u32]) -> Option<[f32; 4]> {
        if self.heat_mode != 0 || self.grid_alpha > 0.0 || table.iter().any(|&entry| entry != 0) {
            return None;
        }
        Some(if self.background[3] == 0.0 {
            [0.0; 4]
        } else if self.srgb_target != 0 {
            self.background
        } else {
            let [r, g, b, _] = self.background.map(crate::heat::linear_to_srgb);
            [r, g, b, 1.0]
        })
    }

    /// Whether changed samples flash, each frame another shade.
    pub fn flashes(&self) -> bool {
        self.flash != 0.0
    }

    /// Whether every field except `flash` matches `other`.
    pub fn eq_except_flash(&self, other: &Self) -> bool {
        let a = Self { flash: 0.0, ..*self };
        let b = Self { flash: 0.0, ..*other };
        bytemuck::bytes_of(&a) == bytemuck::bytes_of(&b)
    }
}

/// How much of `map.wgsl` a pipeline holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Variant {
    /// Resident in-bounds trilinear colour levels (levels 1+) with no overlays.
    MipsResident,
    /// Resident in-bounds level 0 with no overlays.
    IndexedResident,
    /// The art of the levels above 0 (supports stand-ins and world edges).
    #[default]
    Mips,
    /// The art of every level (supports stand-ins and world edges).
    Plain,
    /// Flashes, the heatmap and the tile grid too.
    Full,
}

impl Variant {
    pub const COUNT: usize = 5;

    /// The values of `map.wgsl`'s overrides; `build.rs` translates it to GLSL with the same.
    fn overrides(self) -> [(&'static str, f64); 3] {
        let on = |on| f64::from(u8::from(on));
        let (decorated, level_0, resident) = match self {
            Self::MipsResident => (false, false, true),
            Self::IndexedResident => (false, true, true),
            Self::Mips => (false, false, false),
            Self::Plain => (false, true, false),
            Self::Full => (true, true, false),
        };
        [("decorated", on(decorated)), ("level_0", on(level_0)), ("resident", on(resident))]
    }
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
    /// Write `area` of `page`'s samples (`bytes`, tightly packed row-major) into `slot`.
    fn write(&self, page: PageId, slot: u32, area: Area, bytes: &[u8]);
    /// Write `rows` of a level-0 slot's per-pixel heat ([`crate::pixels`]): a count per
    /// sample, whole rows.
    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]);
    /// Write `area` of a slot's flash stamps ([`crate::flash`]): one per sample, tightly packed
    /// row-major. `active` is `Some(true)` for new flashes, `Some(false)` when clearing a slot
    /// to zero, and `None` when scrubbing already-faded stamps.
    fn write_flash(&self, slot: Slot, area: Area, stamps: &[u8], active: Option<bool>);
    /// Set this frame's view and page table (each grid's entries in turn, as `frame.grids`),
    /// and what it draws over the map. A heat grid's texels are uploaded when they changed.
    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>);
    /// Whether the map can draw, or never will: not while its shaders still compile.
    fn ready(&self) -> bool {
        true
    }
    /// Draws the frame set by [`Map::set_frame`] into `rect`; `None` until [`Map::ready`].
    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback>;
    /// This frame leaves the map out, as Compare's divider at an edge does.
    fn hidden(&self) {}
    /// The frame about to be painted draws the map, with something of egui's over `parts` of it:
    /// a canvas that keeps its pixels then stays as it is but for what is drawn.
    fn covered(&self, _parts: Vec<Patch>) {}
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
    ramp: [[f32; 4]; 5],
    /// Unpainted canvas is transparent rather than `background`, for a map under it to show.
    see_through: bool,
    /// The [`HeatGrid::version`] in the heat texture.
    heat_version: Arc<AtomicU64>,
}

/// What a frame draws with ([`Uniforms::frame`]).
pub struct FrameUniforms<'a> {
    pub view: View,
    pub table: Vec<u32>,
    /// Whether the frame draws a heatmap, whose textures must then exist.
    pub heat: bool,
    /// The heat grid to upload: set when its texels aren't in the heat texture yet.
    pub upload: Option<&'a HeatGrid>,
    /// The specialized shader variant safe for this frame.
    pub variant: Variant,
}

impl Uniforms {
    /// Uniforms for a target that encodes sRGB itself (`srgb_target`) or not, in `theme`'s
    /// colours.
    pub fn new(srgb_target: bool, theme: &Palette) -> Self {
        let mut uniforms = Self {
            srgb_target,
            background: [0.0; 4],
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
        let variant = choose_variant(&view, &table, frame);
        FrameUniforms { view, table, heat: overlay.heat.is_some(), upload, variant }
    }
}

/// Pick the narrowest shader [`Variant`] guaranteed to render `frame` identically.
fn choose_variant(view: &View, table: &[u32], frame: &Frame) -> Variant {
    if view.flashes() || view.heat_mode != 0 || view.grid_alpha > 0.0 {
        return Variant::Full;
    }
    let grid_dense_and_covered = |g: &Grid, inv_stride: f32| -> bool {
        if frame.size[0] <= 0.0 || frame.size[1] <= 0.0 || g.size[0] == 0 || g.size[1] == 0 {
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
            return Variant::IndexedResident;
        }
    } else {
        let [fine, coarse] = &view.grids;
        if fine.level > 0
            && coarse.level > 0
            && grid_dense_and_covered(fine, view.inv_strides[0])
            && grid_dense_and_covered(coarse, view.inv_strides[1])
        {
            return Variant::MipsResident;
        }
    }
    if view.grids[0].level == 0 { Variant::Plain } else { Variant::Mips }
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

/// The map drawn with wgpu. Every handle is shared, so a clone draws into the same slots.
#[derive(Clone)]
pub struct MapGpu {
    /// By [`Variant`], each made when first drawn with.
    pipelines: Arc<[OnceLock<wgpu::RenderPipeline>; Variant::COUNT]>,
    shader: wgpu::ShaderModule,
    pipeline_layout: wgpu::PipelineLayout,
    variant: Arc<Mutex<Variant>>,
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
    target: wgpu::TextureFormat,
    /// Copy pipeline for `copy.wgsl`, built once and reused across window resizes.
    copy_pipeline: Arc<OnceLock<wgpu::RenderPipeline>>,
    picture: Arc<Mutex<Picture>>,
}

/// The map's picture kept between frames (see `kept.rs`).
#[derive(Default)]
struct Picture {
    kept: Kept,
    size: [u32; 2],
    /// Made when first drawn into, and anew for another size.
    texture: Option<PictureTexture>,
    /// Whether this frame copies the picture to the canvas rather than drawing the map there.
    copies: bool,
}

struct PictureTexture {
    size: [u32; 2],
    view: wgpu::TextureView,
    bind_group: wgpu::BindGroup,
}

impl PictureTexture {
    fn new(device: &wgpu::Device, format: wgpu::TextureFormat, copy: &wgpu::RenderPipeline, size: [u32; 2]) -> Self {
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("kept picture"),
            size: wgpu::Extent3d { width: size[0], height: size[1], depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("kept picture"),
            layout: &copy.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) }],
        });
        Self { size, view, bind_group }
    }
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
        let map = Self {
            pipelines: Arc::default(),
            shader,
            pipeline_layout,
            variant: Arc::default(),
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
            target,
            copy_pipeline: Arc::default(),
            picture: Arc::default(),
        };
        // The first flash fades in half a second: too short to compile for then.
        map.pipeline_of(Variant::Full);
        map
    }

    fn copy_pipeline(&self) -> &wgpu::RenderPipeline {
        self.copy_pipeline.get_or_init(|| {
            let shader = self.device.create_shader_module(wgpu::include_wgsl!("copy.wgsl"));
            self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("copy the kept picture"),
                layout: None,
                vertex: wgpu::VertexState { module: &shader, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some("fs"),
                    compilation_options: Default::default(),
                    targets: &[Some(self.target.into())],
                }),
                multiview_mask: None,
                cache: None,
            })
        })
    }

    /// The pipeline of the last frame set.
    fn pipeline(&self) -> &wgpu::RenderPipeline {
        self.pipeline_of(*self.variant.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn pipeline_of(&self, variant: Variant) -> &wgpu::RenderPipeline {
        self.pipelines[variant as usize].get_or_init(|| {
            let compilation_options = wgpu::PipelineCompilationOptions { constants: &variant.overrides(), ..Default::default() };
            self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("map"),
                layout: Some(&self.pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &self.shader,
                    entry_point: Some("vs"),
                    compilation_options: compilation_options.clone(),
                    buffers: &[],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &self.shader,
                    entry_point: Some("fs"),
                    compilation_options,
                    targets: &[Some(wgpu::ColorTargetState {
                        format: self.target,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        })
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

    fn picture(&self) -> std::sync::MutexGuard<'_, Picture> {
        self.picture.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Bring the kept picture to the frame set by [`Map::set_frame`], if it is drawn from it:
    /// before the pass that [draws](MapGpu::draw) it.
    pub fn refresh(&self, encoder: &mut wgpu::CommandEncoder) {
        let mut picture = self.picture();
        let picture = &mut *picture;
        let redraw = picture.kept.take();
        picture.copies = redraw != Redraw::Direct;
        let (parts, load) = match (redraw, picture.kept.clear) {
            (Redraw::Direct, _) => return,
            (Redraw::Parts(parts), _) if parts.is_empty() => return,
            (_, Some(color)) => {
                let [r, g, b, a] = color.map(f64::from);
                (Vec::new(), wgpu::LoadOp::Clear(wgpu::Color { r, g, b, a }))
            }
            (Redraw::Parts(parts), _) => (parts, wgpu::LoadOp::Load),
            (Redraw::Whole, _) => (vec![[0, 0, picture.size[0], picture.size[1]]], wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT)),
        };
        let texture = match &mut picture.texture {
            Some(texture) if texture.size == picture.size => texture,
            other => other.insert(PictureTexture::new(&self.device, self.target, self.copy_pipeline(), picture.size)),
        };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("kept picture"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &texture.view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
            })],
            ..Default::default()
        });
        if !parts.is_empty() {
            self.draw_map(&mut pass, parts);
        }
    }

    /// Draw the frame set by [`Map::set_frame`] into `clip`, once [`MapGpu::refresh`] has run
    /// for it.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, clip: Patch) {
        let picture = self.picture();
        match &picture.texture {
            Some(texture) if picture.copies => {
                pass.set_pipeline(self.copy_pipeline());
                pass.set_bind_group(0, &texture.bind_group, &[]);
                pass.draw(0..3, 0..1);
            }
            _ => self.draw_map(pass, vec![clip]),
        }
    }

    /// Draws the pixels of the map in `parts` of the pass's target.
    fn draw_map(&self, pass: &mut wgpu::RenderPass<'_>, parts: Vec<Patch>) {
        pass.set_pipeline(self.pipeline());
        pass.set_bind_group(0, self.bind_group(), &[]);
        for [x, y, width, height] in parts.into_iter().flat_map(strips) {
            pass.set_scissor_rect(x, y, width, height);
            pass.draw(0..3, 0..1);
        }
    }

    #[cfg(test)]
    pub(crate) fn variant(&self) -> Variant {
        *self.variant.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(crate) fn set_variant(&self, variant: Variant) {
        *self.variant.lock().unwrap_or_else(PoisonError::into_inner) = variant;
        self.picture().kept.spoil();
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
        self.picture().kept.spoil();
        self.queue.write_buffer(&self.palette, 0, bytemuck::cast_slice(&palette_colours(palette)));
    }

    fn write(&self, page: PageId, slot: u32, area: Area, bytes: &[u8]) {
        self.picture().kept.wrote((usize::from(page.level > 0), slot), area.clone());
        let texture = if page.level == 0 { &self.indexed } else { &self.color };
        let width = area.columns.len() as u32;
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: wgpu::Origin3d { x: area.columns.start, y: area.rows.start, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * sample_bytes(page.level) as u32),
                rows_per_image: None,
            },
            wgpu::Extent3d { width, height: area.rows.len() as u32, depth_or_array_layers: 1 },
        );
    }

    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>) {
        let uniforms = self.uniforms.frame(frame, table, overlay);
        if uniforms.heat {
            self.heat();
        }
        let mut picture = self.picture();
        if let Some(grid) = uniforms.upload {
            picture.kept.spoil();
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
        }
        let (view_changed, table_changed) = picture.kept.set(frame, &uniforms.view, &uniforms.table);
        picture.size = picture_size(frame);
        *self.variant.lock().unwrap_or_else(PoisonError::into_inner) = uniforms.variant;
        if view_changed {
            self.queue.write_buffer(&self.view, 0, bytemuck::bytes_of(&uniforms.view));
        }
        if table_changed && !uniforms.table.is_empty() {
            self.queue.write_buffer(&self.table, 0, bytemuck::cast_slice(&uniforms.table));
        }
    }

    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]) {
        self.picture().kept.spoil();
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
    }

    fn write_flash(&self, (pool, slot): Slot, area: Area, stamps: &[u8], active: Option<bool>) {
        if let Some(active) = active {
            self.picture().kept.flashed((pool, slot), area.clone(), active);
        }
        let textures = self.flash.get_or_init(|| {
            [self.slots.indexed, self.slots.color]
                .map(|layers| slots(&self.device, "flashes", wgpu::TextureFormat::R8Uint, PAGE, layers))
        });
        let width = area.columns.len() as u32;
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &textures[pool],
                mip_level: 0,
                origin: wgpu::Origin3d { x: area.columns.start, y: area.rows.start, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            stamps,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width), rows_per_image: None },
            wgpu::Extent3d { width, height: area.rows.len() as u32, depth_or_array_layers: 1 },
        );
    }

    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback> {
        Some(egui_wgpu::Callback::new_paint_callback(rect, MapPaint(self.clone())))
    }

    fn slots(&self) -> Slots {
        self.slots
    }
}

/// Draws the map into egui's render pass.
struct MapPaint(MapGpu);

impl egui_wgpu::CallbackTrait for MapPaint {
    fn prepare(
        &self,
        _device: &wgpu::Device,
        _queue: &wgpu::Queue,
        _screen: &egui_wgpu::ScreenDescriptor,
        encoder: &mut wgpu::CommandEncoder,
        _resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        self.0.refresh(encoder);
        Vec::new()
    }

    fn paint(&self, info: egui::PaintCallbackInfo, pass: &mut wgpu::RenderPass<'static>, _resources: &egui_wgpu::CallbackResources) {
        let clip = info.clip_rect_in_pixels();
        self.0.draw(pass, [clip.left_px, clip.top_px, clip.width_px, clip.height_px].map(|v| v as u32));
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

/// Cluster `ranges` (sorted, disjoint byte ranges of whole samples at `level`) into tight 2D
/// areas to upload, splitting row-wrapping runs cleanly and merging nearby spans when the extra
/// bytes cost less than [`UPLOAD_CALL_OVERHEAD`]. Level-0 columns are 4-pixel aligned so row
/// byte lengths always match WebGL2's default 4-byte unpack alignment with zero GL state calls.
pub fn upload_areas(ranges: &[Range<u32>], level: u8) -> Vec<Area> {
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
        fn into_area(self) -> Area {
            Area { columns: self.x0..self.x1, rows: self.y0..self.y1 }
        }
    }
    let mut active: Vec<Box2d> = Vec::new();
    let mut done: Vec<Area> = Vec::new();
    let mut push_span = |sy0: u32, sy1: u32, sx0: u32, sx1: u32| {
        let (sx0, sx1) = align_x(sx0, sx1);
        let mut i = 0;
        while i < active.len() {
            if active[i].y1 + JOIN_AREA_Y < sy0 {
                done.push(active.swap_remove(i).into_area());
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
            if active.len() >= MAX_ACTIVE_AREAS
                && let Some((oldest, _)) = active.iter().enumerate().min_by_key(|(_, r)| r.y1)
            {
                done.push(active.swap_remove(oldest).into_area());
            }
            active.push(Box2d { x0: sx0, x1: sx1, y0: sy0, y1: sy1 });
        }
    };
    for range in ranges {
        let s0 = range.start / sample_u32;
        let s1 = range.end.div_ceil(sample_u32);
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
    done.extend(active.into_iter().map(Box2d::into_area));
    done
}

/// Tightly packed row-major bytes of `area` from `state` (a full page at `level`). Zero-copy
/// for full-width or single-row areas; packs narrow multi-row areas into `scratch`.
pub fn pack_area<'a>(area: &Area, level: u8, state: &'a [u8], scratch: &'a mut Vec<u8>) -> &'a [u8] {
    let sample = sample_bytes(level);
    let width = area.columns.len();
    let height = area.rows.len();
    if width == PAGE as usize || height == 1 {
        let start = (area.rows.start * PAGE + area.columns.start) as usize * sample;
        return &state[start..start + area.bytes(level)];
    }
    let row_bytes = width * sample;
    scratch.clear();
    scratch.reserve(area.bytes(level));
    for y in area.rows.clone() {
        let at = (y * PAGE + area.columns.start) as usize * sample;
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

    /// Scattered, clustered, and row-wrapping dirty ranges produce 4-byte-aligned tight 2D areas
    /// whose packed bytes reproduce the target page exactly with far fewer uploaded bytes.
    #[test]
    fn upload_areas_cover_changes_with_tight_aligned_boxes() {
        for level in [0u8, 1] {
            let sample = sample_bytes(level);
            let mut before = vec![0u8; (PAGE * PAGE) as usize * sample];
            let mut after = before.clone();
            let mut ranges = Vec::new();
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
            let areas = upload_areas(&ranges, level);
            let mut total_bytes = 0;
            let mut scratch = Vec::new();
            for area in &areas {
                assert!(area.columns.end <= PAGE && area.rows.end <= PAGE, "{area:?}");
                assert_eq!((area.columns.len() * sample) % 4, 0, "4-byte row alignment: {area:?}");
                let bytes = pack_area(area, level, &after, &mut scratch);
                assert_eq!(bytes.len(), area.bytes(level));
                total_bytes += bytes.len();
                let row_bytes = area.columns.len() * sample;
                for (y, row) in area.rows.clone().zip(bytes.chunks_exact(row_bytes)) {
                    let at = (y as usize * PAGE as usize + area.columns.start as usize) * sample;
                    before[at..at + row_bytes].copy_from_slice(row);
                }
            }
            assert_eq!(before, after, "level {level} reconstructed state mismatch");
            assert!(total_bytes < PAGE as usize * sample, "level {level} uploaded {total_bytes} bytes");
        }
    }
}
