//! The map drawn with WebGL2, for browsers without WebGPU: `map.wgsl` translated to GLSL by
//! `build.rs`. While the camera holds still, keep the shaded map in an RGBA8 framebuffer
//! and redraw only the changed strips. Copy it under egui's controls on every paint.

use std::cell::Cell;
use std::ops::Range;
use std::sync::{Arc, Mutex};

use eframe::egui;
use eframe::egui_glow;
use eframe::glow::{self, HasContext as _};
use wpa_pyramid::{PAGE, PageId};

use crate::flash::Slot;
use crate::gpu::{MAX_ENTRIES, Map, Overlay, Region, Slots, UP_MASK, Uniforms, View, palette_colours};
use crate::heat::HEAT_SIDE;
use crate::theme::Palette;
use crate::view::Frame;

/// `map.wgsl` in GLSL ES 3.00, and the names its bindings took.
mod shader {
    include!(concat!(env!("OUT_DIR"), "/map_glsl.rs"));
}

// Copy the cache with one unfiltered sample per pixel. On software WebGL2,
// blitFramebuffer alone took 10 ms for a 1440 × 682 map.
const COPY_VERTEX: &str = "#version 300 es
out vec2 uv;
void main() {
    uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}";
const COPY_FRAGMENT: &str = "#version 300 es
precision highp float;
uniform highp sampler2D image;
in vec2 uv;
out vec4 colour;
void main() {
    colour = texture(image, uv);
}";

unsafe fn link(gl: &glow::Context, vertex: &str, fragment: &str) -> glow::Program {
    unsafe {
        let program = gl.create_program().expect("creating the map's program");
        let shaders = [(glow::VERTEX_SHADER, vertex), (glow::FRAGMENT_SHADER, fragment)].map(|(kind, source)| {
            let shader = gl.create_shader(kind).expect("creating a map shader");
            gl.shader_source(shader, source);
            gl.compile_shader(shader);
            gl.attach_shader(program, shader);
            shader
        });
        gl.link_program(program);
        for shader in shaders {
            gl.delete_shader(shader);
        }
        program
    }
}

/// [`Bindings::buffers`], by what they hold.
const VIEW: usize = 0;
const PALETTE: usize = 1;
const TABLE: usize = 2;
/// [`Bindings::textures`], by what they hold.
const LEVEL_0: usize = 0;
const COLOUR: usize = 1;
const HEAT: usize = 2;
const PIXEL_HEAT: usize = 3;
/// Level 0's flash stamps, then the colour levels'.
const FLASH: usize = 4;
/// The WGSL binding of the first texture; the uniform buffers come before it.
const FIRST_TEXTURE: u32 = 3;
/// The texture unit of the first texture, after unit 0, which egui draws with.
const FIRST_UNIT: u32 = 1;
const EXTENSION_PARALLEL_COMPILE: &str = "KHR_parallel_shader_compile";

/// What the draw binds: copied into each frame's paint callback, which egui runs later.
#[derive(Clone, Copy)]
struct Bindings {
    program: glow::Program,
    copy: glow::Program,
    /// Empty: the vertex shader makes its triangle from the vertex index.
    vertex_array: glow::VertexArray,
    /// At WGSL bindings 0 to 2: view, palette, page table.
    buffers: [glow::Buffer; 3],
    /// At WGSL bindings 3 to 8: level 0, colour, heat, pixel heat, and each pool's flashes; tiny
    /// stand-ins for the heat and flash textures until those are drawn.
    textures: [glow::Texture; 6],
}

impl Bindings {
    /// Bind the map's program and inputs. egui restores its own state after the callback.
    unsafe fn bind(&self, gl: &glow::Context) {
        unsafe {
            gl.use_program(Some(self.program));
            gl.bind_vertex_array(Some(self.vertex_array));
            gl.disable(glow::BLEND);
            for (binding, buffer) in (0..).zip(self.buffers) {
                gl.bind_buffer_base(glow::UNIFORM_BUFFER, binding, Some(buffer));
            }
            for (unit, texture) in (FIRST_UNIT..).zip(self.textures) {
                gl.active_texture(glow::TEXTURE0 + unit);
                gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(texture));
            }
        }
    }
}

/// Keep the shaded map between paints. Only the callback that actually draws it
/// can clear the damage: egui may discard an earlier pass, or clip it away.
#[derive(Default)]
struct Cache {
    target: Option<(glow::Framebuffer, glow::Texture, [i32; 2])>,
    unavailable: bool,
    direct: bool,
    view: Vec<u8>,
    table: Vec<u32>,
    writes: Vec<(PageId, Region)>,
    /// Screen rectangles, or None to shade the whole view.
    dirty: Option<Vec<[i32; 4]>>,
}

impl Cache {
    fn prepare(&mut self, frame: &Frame, view: &View, table: &[u32], animated: bool) {
        let bytes = bytemuck::bytes_of(view);
        // Moving cameras, heat and fading flashes change the whole image.
        self.direct = self.unavailable || animated || self.view != bytes || self.table.len() != table.len();
        if self.direct {
            self.dirty = None;
            self.view.clear();
            self.view.extend_from_slice(bytes);
        } else if let Some(rects) = &mut self.dirty && (!self.writes.is_empty() || self.table != table) {
            changed_strips(frame, &self.table, table, &self.writes, rects);
            // Bound draw calls on large seeks and damage held behind a clipped divider.
            const MAX_STRIPS: usize = 128;
            let area = || rects.iter().map(|[l, t, r, b]| f64::from(r - l) * f64::from(b - t)).sum::<f64>();
            if rects.len() > MAX_STRIPS || area() >= frame.size[0] * frame.size[1] {
                self.dirty = None;
            }
        }
        self.table.clear();
        self.table.extend_from_slice(table);
        self.writes.clear();
    }

    unsafe fn drop_target(&mut self, gl: &glow::Context) {
        if let Some((fbo, colour, _)) = self.target.take() {
            unsafe {
                gl.delete_framebuffer(fbo);
                gl.delete_texture(colour);
            }
        }
    }

    /// Allocate once per size. A device short on graphics memory can still draw directly.
    unsafe fn allocate(&mut self, gl: &glow::Context, [w, h]: [i32; 2], canvas: Option<glow::Framebuffer>) -> Option<(glow::Framebuffer, glow::Texture)> {
        unsafe {
            if let Some((fbo, colour, size)) = self.target && size == [w, h] {
                return Some((fbo, colour));
            }
            self.drop_target(gl);
            self.dirty = None;
            let fbo = gl.create_framebuffer().ok()?;
            let Ok(colour) = gl.create_texture() else {
                gl.delete_framebuffer(fbo);
                return None;
            };
            gl.bind_texture(glow::TEXTURE_2D, Some(colour));
            gl.tex_storage_2d(glow::TEXTURE_2D, 1, glow::RGBA8, w, h);
            gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MIN_FILTER, glow::NEAREST as i32);
            gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MAG_FILTER, glow::NEAREST as i32);
            gl.bind_framebuffer(glow::FRAMEBUFFER, Some(fbo));
            gl.framebuffer_texture_2d(glow::FRAMEBUFFER, glow::COLOR_ATTACHMENT0, glow::TEXTURE_2D, Some(colour), 0);
            self.target = Some((fbo, colour, [w, h]));
            if gl.check_framebuffer_status(glow::FRAMEBUFFER) != glow::FRAMEBUFFER_COMPLETE {
                gl.bind_framebuffer(glow::FRAMEBUFFER, canvas);
                self.drop_target(gl);
                return None;
            }
            Some((fbo, colour))
        }
    }

    unsafe fn draw(&mut self, gl: &glow::Context, bindings: Bindings, info: egui::PaintCallbackInfo, canvas: Option<glow::Framebuffer>) {
        let vp = info.viewport_in_pixels();
        let (w, h) = (vp.width_px, vp.height_px);
        unsafe {
            let target = if self.direct { None } else { self.allocate(gl, [w, h], canvas) };
            let Some((fbo, colour)) = target else {
                self.unavailable |= !self.direct;
                bindings.bind(gl);
                gl.draw_arrays(glow::TRIANGLES, 0, 3);
                return;
            };
            if self.dirty.as_ref().is_none_or(|rects| !rects.is_empty()) {
                gl.bind_framebuffer(glow::FRAMEBUFFER, Some(fbo));
                gl.viewport(0, 0, w, h);
                bindings.bind(gl);
                if let Some(rects) = &mut self.dirty {
                    for [left, top, right, bottom] in rects.drain(..) {
                        gl.scissor(left, h - bottom, right - left, bottom - top);
                        gl.draw_arrays(glow::TRIANGLES, 0, 3);
                    }
                } else {
                    gl.scissor(0, 0, w, h);
                    gl.draw_arrays(glow::TRIANGLES, 0, 3);
                    self.dirty = Some(Vec::new());
                }
            }
            let clip = info.clip_rect_in_pixels();
            gl.scissor(clip.left_px, clip.from_bottom_px, clip.width_px, clip.height_px);
            gl.bind_framebuffer(glow::FRAMEBUFFER, canvas);
            gl.viewport(vp.left_px, vp.from_bottom_px, w, h);
            gl.disable(glow::BLEND);
            gl.use_program(Some(bindings.copy));
            gl.bind_vertex_array(Some(bindings.vertex_array));
            gl.active_texture(glow::TEXTURE0);
            gl.bind_texture(glow::TEXTURE_2D, Some(colour));
            gl.draw_arrays(glow::TRIANGLES, 0, 3);
        }
    }
}

/// Project changed rectangles to the screen, including the filter footprint and up to
/// two pixels for rounding the camera and the physical viewport.
fn changed_strips(frame: &Frame, before: &[u32], table: &[u32], writes: &[(PageId, Region)], rects: &mut Vec<[i32; 4]>) {
    let [x, y] = [0, 1].map(|i| frame.reference[i] + frame.origin[i]);
    let mut entries = before.iter().zip(table);
    for grid in &frame.grids {
        let stride = f64::from(1u32 << grid.level);
        let pad = (stride / frame.scale).ceil() as i32 + 2;
        let screen = |i: i32, row: u32, origin: f64| {
            (((f64::from(i) * f64::from(PAGE) + f64::from(row)) * stride - origin) / frame.scale) as i32
        };
        // Use the unwrapped column so each visible copy gets the same update.
        for ((i, page), (old, entry)) in grid.pages().enumerate().zip(&mut entries) {
            let col = grid.columns.start + (i % grid.columns.len()) as i32;
            let row = i32::from(page.y);
            let mut add = |[cols, rows]: &Region| {
                let left = (screen(col, cols.start, x) - pad).max(0);
                let right = (screen(col, cols.end, x) + pad).min(frame.size[0].ceil() as i32);
                let top = (screen(row, rows.start, y) - pad).max(0);
                let bottom = (screen(row, rows.end, y) + pad).min(frame.size[1].ceil() as i32);
                if left < right && top < bottom {
                    rects.push([left, top, right, bottom]);
                }
            };
            // A new mapping replaces the entire cell. So does an update to an
            // ancestor standing in for it, whose samples span several cells.
            let up = ((entry & UP_MASK) >> 16) as u8;
            if old != entry {
                add(&[0..PAGE, 0..PAGE]);
            } else if up > 0 {
                let ancestor = PageId::new(page.level + up, page.x >> up, page.y >> up);
                if writes.iter().any(|(p, _)| *p == ancestor) {
                    add(&[0..PAGE, 0..PAGE]);
                }
            } else {
                for (_, region) in writes.iter().filter(|(p, _)| *p == page) {
                    add(region);
                }
            }
        }
    }
}

/// The map drawn with WebGL2.
pub struct MapGl {
    gl: Arc<glow::Context>,
    bindings: Cell<Bindings>,
    cache: Arc<Mutex<Cache>>,
    slots: Slots,
    /// Whether the heat textures are made: the first time a heatmap is drawn.
    has_heat: Cell<bool>,
    /// Whether the flash textures are made: with the first flash.
    has_flash: Cell<bool>,
    uniforms: Uniforms,
    /// Whether the program is linked and bound to its buffers and textures ([`MapGl::program`]).
    program: Cell<Program>,
}

// The comparison map can come and go without its WebGL context going away.
impl Drop for MapGl {
    fn drop(&mut self) {
        let bindings = self.bindings.get();
        // SAFETY: the map owns these objects on the context that created them.
        unsafe {
            self.cache.lock().unwrap().drop_target(&self.gl);
            for texture in bindings.textures {
                self.gl.delete_texture(texture);
            }
            for buffer in bindings.buffers {
                self.gl.delete_buffer(buffer);
            }
            self.gl.delete_vertex_array(bindings.vertex_array);
            self.gl.delete_program(bindings.program);
            self.gl.delete_program(bindings.copy);
        }
    }
}

/// Where the map's program stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Program {
    /// The browser is still linking it in the background.
    Linking,
    /// Linked and bound: it draws.
    Linked,
    /// It won't link, or the browser lost the context: it never draws.
    Broken,
}

thread_local! {
    /// Whether the browser lost the canvas's WebGL2 context; `web.rs` sets it.
    pub(crate) static LOST: Cell<bool> = const { Cell::new(false) };
}

impl MapGl {
    /// The map's resources on `gl`, in `theme`'s colours, with `pools` of page slots. Its
    /// shaders compile in the background where the browser can: the map draws from the first
    /// frame they're ready.
    pub fn new(gl: Arc<glow::Context>, theme: &Palette, pools: Slots) -> Self {
        // SAFETY: every call is on the context's own thread, with objects made on it.
        let bindings = unsafe {
            let buffer = |size: usize| {
                let buffer = gl.create_buffer().expect("creating a map buffer");
                gl.bind_buffer(glow::UNIFORM_BUFFER, Some(buffer));
                gl.buffer_data_size(glow::UNIFORM_BUFFER, size as i32, glow::DYNAMIC_DRAW);
                buffer
            };
            let buffers = [buffer(size_of::<View>()), buffer(256 * 16), buffer(MAX_ENTRIES * 4)];
            gl.bind_buffer(glow::UNIFORM_BUFFER, None);
            Bindings {
                program: link(&gl, shader::VERTEX, shader::FRAGMENT),
                copy: link(&gl, COPY_VERTEX, COPY_FRAGMENT),
                vertex_array: gl.create_vertex_array().expect("creating the map's vertex array"),
                buffers,
                textures: [
                    slots(&gl, glow::R8UI, PAGE, pools.indexed),
                    slots(&gl, glow::SRGB8_ALPHA8, PAGE, pools.color),
                    slots(&gl, glow::RGBA32F, 1, 1),
                    slots(&gl, glow::R8UI, 1, 1),
                    slots(&gl, glow::R8UI, 1, 1),
                    slots(&gl, glow::R8UI, 1, 1),
                ],
            }
        };
        Self {
            gl,
            bindings: Cell::new(bindings),
            cache: Arc::default(),
            slots: pools,
            has_heat: Cell::new(false),
            has_flash: Cell::new(false),
            // The canvas holds sRGB-encoded bytes; the shader encodes them.
            uniforms: Uniforms::new(false, theme),
            program: Cell::new(Program::Linking),
        }
    }

    /// Whether the program can draw, without waiting for it where the browser links in the
    /// background. The first time it has linked, binds its blocks and textures; a program
    /// that won't link, or a context the browser lost, never draws, and the page says why.
    fn program(&self) -> Program {
        // A context lost even after linking draws nothing again.
        if LOST.get() {
            self.program.set(Program::Broken);
            return Program::Broken;
        }
        let state = self.program.get();
        if state != Program::Linking {
            return state;
        }
        let gl = &self.gl;
        let Bindings { program, copy, .. } = self.bindings.get();
        // SAFETY: as in `new`.
        unsafe {
            if gl.supported_extensions().contains(EXTENSION_PARALLEL_COMPILE) && [program, copy].into_iter().any(|p| !gl.get_program_completion_status(p)) {
                return Program::Linking;
            }
            if !gl.get_program_link_status(program) {
                crate::commands::fail(&format!("The map can't draw here: {}", gl.get_program_info_log(program)));
                self.program.set(Program::Broken);
                return Program::Broken;
            }
            if !gl.get_program_link_status(copy) {
                self.cache.lock().unwrap().unavailable = true;
            }
            gl.use_program(Some(program));
            for &(name, binding) in shader::BLOCKS {
                if let Some(index) = gl.get_uniform_block_index(program, name) {
                    gl.uniform_block_binding(program, index, binding);
                }
            }
            for &(name, binding) in shader::TEXTURES {
                let unit = binding - FIRST_TEXTURE + FIRST_UNIT;
                gl.uniform_1_i32(gl.get_uniform_location(program, name).as_ref(), unit as i32);
            }
        }
        self.program.set(Program::Linked);
        Program::Linked
    }

    /// Makes the heat textures, the first time a heatmap is drawn.
    fn heat(&self) {
        // A lost context may make no textures at all, and draws nothing anyway.
        if LOST.get() || self.has_heat.replace(true) {
            return;
        }
        let mut bindings = self.bindings.get();
        // SAFETY: as in `new`.
        unsafe {
            bindings.textures[HEAT] = slots(&self.gl, glow::RGBA32F, HEAT_SIDE, 2);
            bindings.textures[PIXEL_HEAT] = slots(&self.gl, glow::R8UI, PAGE, self.slots.indexed);
        }
        self.bindings.set(bindings);
    }

    /// Makes the flash textures, with the first flash.
    fn flash(&self) {
        if LOST.get() || self.has_flash.replace(true) {
            return;
        }
        let mut bindings = self.bindings.get();
        for (pool, layers) in [self.slots.indexed, self.slots.color].into_iter().enumerate() {
            // SAFETY: as in `new`.
            bindings.textures[FLASH + pool] = unsafe { slots(&self.gl, glow::R8UI, PAGE, layers) };
        }
        self.bindings.set(bindings);
    }

    /// Writes a rectangle to layer `layer` of [`Bindings::textures`]`[texture]`.
    fn upload(&self, texture: usize, layer: u32, [cols, rows]: Region, [format, ty]: [u32; 2], bytes: &[u8]) {
        let gl = &self.gl;
        // Only page updates can be cropped. Heat grids are tightly packed.
        let cropped = matches!(texture, LEVEL_0 | COLOUR) && cols.len() < PAGE as usize && rows.len() > 1;
        // SAFETY: as in `new`; cropped rows are still PAGE samples apart.
        unsafe {
            gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(self.bindings.get().textures[texture]));
            if cropped {
                gl.pixel_store_i32(glow::UNPACK_ROW_LENGTH, PAGE as i32);
            }
            let (x, y) = (cols.start as i32, rows.start as i32);
            let (w, h) = (cols.len() as i32, rows.len() as i32);
            gl.tex_sub_image_3d(glow::TEXTURE_2D_ARRAY, 0, x, y, layer as i32, w, h, 1, format, ty, glow::PixelUnpackData::Slice(Some(bytes)));
            if cropped {
                gl.pixel_store_i32(glow::UNPACK_ROW_LENGTH, 0);
            }
        }
    }

    /// Writes `bytes` at the start of [`Bindings::buffers`]`[buffer]`.
    fn write_buffer(&self, buffer: usize, bytes: &[u8]) {
        let gl = &self.gl;
        // SAFETY: as in `new`; the buffers are as large as their blocks.
        unsafe {
            gl.bind_buffer(glow::UNIFORM_BUFFER, Some(self.bindings.get().buffers[buffer]));
            gl.buffer_sub_data_u8_slice(glow::UNIFORM_BUFFER, 0, bytes);
            gl.bind_buffer(glow::UNIFORM_BUFFER, None);
        }
    }
}

/// The formats and types of each texture's texels as uploaded.
const INDICES: [u32; 2] = [glow::RED_INTEGER, glow::UNSIGNED_BYTE];
const COLOURS: [u32; 2] = [glow::RGBA, glow::UNSIGNED_BYTE];
const COUNTS: [u32; 2] = [glow::RGBA, glow::FLOAT];

impl Map for MapGl {
    fn set_theme(&mut self, palette: &Palette) {
        self.uniforms.set_theme(palette);
    }

    fn set_see_through(&mut self, see_through: bool) {
        self.uniforms.set_see_through(see_through);
    }

    fn set_palette(&self, palette: &[[u8; 4]]) {
        self.cache.lock().unwrap().dirty = None;
        self.write_buffer(PALETTE, bytemuck::cast_slice(&palette_colours(palette)));
    }

    fn write(&self, page: PageId, slot: u32, region: Region, bytes: &[u8]) {
        self.cache.lock().unwrap().writes.push((page, region.clone()));
        let (texture, format) = if page.level == 0 { (LEVEL_0, INDICES) } else { (COLOUR, COLOURS) };
        self.upload(texture, slot, region, format, bytes);
    }

    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]) {
        self.heat();
        self.upload(PIXEL_HEAT, slot, [0..PAGE, rows], INDICES, counts);
    }

    fn write_flash(&self, (pool, slot): Slot, rows: Range<u32>, stamps: &[u8]) {
        self.flash();
        self.upload(FLASH + pool, slot, [0..PAGE, rows], INDICES, stamps);
    }

    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>) {
        let uniforms = self.uniforms.frame(frame, table, overlay);
        self.cache.lock().unwrap().prepare(frame, &uniforms.view, &uniforms.table, uniforms.heat || overlay.flash != 0.0);
        if uniforms.heat {
            self.heat();
        }
        if let Some(grid) = uniforms.upload {
            let [width, height] = grid.size();
            for (layer, texels) in (0..).zip(&grid.texels) {
                self.upload(HEAT, layer, [0..width, 0..height], COUNTS, bytemuck::cast_slice(texels));
            }
        }
        self.write_buffer(VIEW, bytemuck::bytes_of(&uniforms.view));
        if !uniforms.table.is_empty() {
            self.write_buffer(TABLE, bytemuck::cast_slice(&uniforms.table));
        }
    }

    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback> {
        let program = self.program();
        if program == Program::Linking {
            return None;
        }
        let bindings = self.bindings.get();
        let cache = self.cache.clone();
        let draw = move |info: egui::PaintCallbackInfo, painter: &egui_glow::Painter| {
            // A broken program has nothing to wait for: it draws nothing, and asks no frames.
            if program == Program::Linked {
                // SAFETY: egui runs the callback on the context's thread.
                unsafe { cache.lock().unwrap().draw(painter.gl(), bindings, info, painter.intermediate_fbo()) }
            }
        };
        Some(egui::PaintCallback { rect, callback: Arc::new(egui_glow::CallbackFn::new(draw)) })
    }

    fn slots(&self) -> Slots {
        self.slots
    }
}

/// A 2D array of `layers` textures `side` texels square in `format`, read texel by texel.
/// WebGL2 zeroes it.
unsafe fn slots(gl: &glow::Context, format: u32, side: u32, layers: u32) -> glow::Texture {
    unsafe {
        let texture = gl.create_texture().expect("creating a map texture");
        gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(texture));
        gl.tex_storage_3d(glow::TEXTURE_2D_ARRAY, 1, format, side as i32, side as i32, layers as i32);
        // Integer and float textures can't be filtered; unfiltered, they need no mip levels.
        gl.tex_parameter_i32(glow::TEXTURE_2D_ARRAY, glow::TEXTURE_MIN_FILTER, glow::NEAREST as i32);
        gl.tex_parameter_i32(glow::TEXTURE_2D_ARRAY, glow::TEXTURE_MAG_FILTER, glow::NEAREST as i32);
        texture
    }
}
