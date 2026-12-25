//! The map drawn with WebGL2, for browsers without WebGPU: `map.wgsl` translated to GLSL by
//! `build.rs`, drawn straight into the canvas from egui's glow painter. wgpu's own WebGL2
//! back-end renders each frame offscreen and copies it to the canvas, and replays every
//! command through hundreds of GL calls; this draws in about fifteen. While the view holds
//! still it redraws only what changed, into a texture it copies to the canvas (`kept.rs`).

use std::cell::Cell;
use std::ops::Range;
use std::sync::{Arc, Mutex, PoisonError};

use eframe::egui;
use eframe::egui_glow;
use eframe::glow::{self, HasContext as _};
use wpa_pyramid::{PAGE, PageId, sample_bytes};

use crate::flash::Slot;
use crate::gpu::{Area, MAX_ENTRIES, Map, Overlay, Slots, Uniforms, View, palette_colours};
use crate::heat::HEAT_SIDE;
use crate::kept::{Kept, Redraw};
use crate::theme::Palette;
use crate::view::Frame;

/// `map.wgsl` in GLSL ES 3.00, and the names its bindings took.
mod shader {
    include!(concat!(env!("OUT_DIR"), "/map_glsl.rs"));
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
    /// Empty: the vertex shader makes its triangle from the vertex index.
    vertex_array: glow::VertexArray,
    /// At WGSL bindings 0 to 2: view, palette, page table.
    buffers: [glow::Buffer; 3],
    /// At WGSL bindings 3 to 8: level 0, colour, heat, pixel heat, and each pool's flashes; tiny
    /// stand-ins for the heat and flash textures until those are drawn.
    textures: [glow::Texture; 6],
}

impl Bindings {
    /// Binds what the map draws with. egui restores its own state after the callback.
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

/// Draws the map into the viewport and scissor set.
unsafe fn draw(gl: &glow::Context) {
    unsafe { gl.draw_arrays(glow::TRIANGLES, 0, 3) }
}

/// The map's picture kept between frames (see `kept.rs`).
#[derive(Default)]
struct Picture {
    kept: Kept,
    /// The texture, the framebuffer that draws into it, and its size: made when first drawn
    /// into, and anew for another size.
    target: Option<(glow::Texture, glow::Framebuffer, [i32; 2])>,
}

impl Picture {
    /// Draws the map into the viewport and scissor egui set for the callback: straight, or
    /// from the kept picture once that is up to date.
    unsafe fn paint(&mut self, gl: &glow::Context, bindings: &Bindings, info: &egui::PaintCallbackInfo) {
        unsafe { bindings.bind(gl) };
        let redraw = self.kept.take();
        if redraw == Redraw::Direct {
            return unsafe { draw(gl) };
        }
        let (at, clip) = (info.viewport_in_pixels(), info.clip_rect_in_pixels());
        let [width, height] = [at.width_px, at.height_px];
        unsafe {
            let resized = self.target.is_none_or(|(.., size)| size != [width, height]);
            if resized {
                self.delete(gl);
                self.target = picture_target(gl, [width, height]);
            }
            // Without a framebuffer, as on a lost context, there is nothing to keep it in.
            let Some((_, framebuffer, _)) = self.target else {
                return draw(gl);
            };
            gl.bind_framebuffer(glow::FRAMEBUFFER, Some(framebuffer));
            gl.viewport(0, 0, width, height);
            match redraw {
                Redraw::Parts(parts) if !resized => {
                    for [x, y, w, h] in parts.into_iter().map(|part| part.map(|v| v as i32)) {
                        // GL counts rows from the bottom.
                        gl.scissor(x, height - y - h, w, h);
                        draw(gl);
                    }
                }
                _ => {
                    gl.scissor(0, 0, width, height);
                    draw(gl);
                }
            }
            gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, None);
            gl.scissor(clip.left_px, clip.from_bottom_px, clip.width_px, clip.height_px);
            let (left, bottom) = (at.left_px, at.from_bottom_px);
            gl.blit_framebuffer(0, 0, width, height, left, bottom, left + width, bottom + height, glow::COLOR_BUFFER_BIT, glow::NEAREST);
            gl.bind_framebuffer(glow::READ_FRAMEBUFFER, None);
        }
    }

    unsafe fn delete(&mut self, gl: &glow::Context) {
        if let Some((texture, framebuffer, _)) = self.target.take() {
            unsafe {
                gl.delete_framebuffer(framebuffer);
                gl.delete_texture(texture);
            }
        }
    }
}

/// A texture of `size` in the canvas's own format, and a framebuffer drawing into it.
unsafe fn picture_target(gl: &glow::Context, size: [i32; 2]) -> Option<(glow::Texture, glow::Framebuffer, [i32; 2])> {
    unsafe {
        let texture = gl.create_texture().ok()?;
        gl.bind_texture(glow::TEXTURE_2D, Some(texture));
        gl.tex_storage_2d(glow::TEXTURE_2D, 1, glow::RGBA8, size[0], size[1]);
        let framebuffer = gl.create_framebuffer().ok()?;
        gl.bind_framebuffer(glow::FRAMEBUFFER, Some(framebuffer));
        gl.framebuffer_texture_2d(glow::FRAMEBUFFER, glow::COLOR_ATTACHMENT0, glow::TEXTURE_2D, Some(texture), 0);
        Some((texture, framebuffer, size))
    }
}

/// The map drawn with WebGL2.
pub struct MapGl {
    gl: Arc<glow::Context>,
    bindings: Cell<Bindings>,
    slots: Slots,
    /// Whether the heat textures are made: the first time a heatmap is drawn.
    has_heat: Cell<bool>,
    /// Whether the flash textures are made: with the first flash.
    has_flash: Cell<bool>,
    uniforms: Uniforms,
    /// Whether the program is linked and bound to its buffers and textures ([`MapGl::program`]).
    program: Cell<Program>,
    picture: Arc<Mutex<Picture>>,
}

// The comparison map can come and go without its WebGL context going away.
impl Drop for MapGl {
    fn drop(&mut self) {
        let bindings = self.bindings.get();
        // SAFETY: the map owns these objects on the context that created them.
        unsafe {
            for texture in bindings.textures {
                self.gl.delete_texture(texture);
            }
            for buffer in bindings.buffers {
                self.gl.delete_buffer(buffer);
            }
            self.gl.delete_vertex_array(bindings.vertex_array);
            self.gl.delete_program(bindings.program);
            self.picture().delete(&self.gl);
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
            let program = gl.create_program().expect("creating the map's program");
            let shaders = [(glow::VERTEX_SHADER, shader::VERTEX), (glow::FRAGMENT_SHADER, shader::FRAGMENT)].map(|(kind, source)| {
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
            let buffer = |size: usize| {
                let buffer = gl.create_buffer().expect("creating a map buffer");
                gl.bind_buffer(glow::UNIFORM_BUFFER, Some(buffer));
                gl.buffer_data_size(glow::UNIFORM_BUFFER, size as i32, glow::DYNAMIC_DRAW);
                buffer
            };
            let buffers = [buffer(size_of::<View>()), buffer(256 * 16), buffer(MAX_ENTRIES * 4)];
            gl.bind_buffer(glow::UNIFORM_BUFFER, None);
            Bindings {
                program,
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
            slots: pools,
            has_heat: Cell::new(false),
            has_flash: Cell::new(false),
            // The canvas holds sRGB-encoded bytes; the shader encodes them.
            uniforms: Uniforms::new(false, theme),
            program: Cell::new(Program::Linking),
            picture: Arc::default(),
        }
    }

    fn picture(&self) -> std::sync::MutexGuard<'_, Picture> {
        self.picture.lock().unwrap_or_else(PoisonError::into_inner)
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
        let program = self.bindings.get().program;
        // SAFETY: as in `new`.
        unsafe {
            if gl.supported_extensions().contains(EXTENSION_PARALLEL_COMPILE) && !gl.get_program_completion_status(program) {
                return Program::Linking;
            }
            if !gl.get_program_link_status(program) {
                crate::commands::fail(&format!("The map can't draw here: {}", gl.get_program_info_log(program)));
                self.program.set(Program::Broken);
                return Program::Broken;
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

    /// Writes `area` of layer `layer` of [`Bindings::textures`]`[texture]`.
    fn upload(&self, texture: usize, layer: u32, area: Area, [format, ty]: [u32; 2], bytes: &[u8]) {
        let gl = &self.gl;
        // SAFETY: as in `new`; `bytes` holds the area.
        unsafe {
            gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(self.bindings.get().textures[texture]));
            let [x, y, width, height] = [area.columns.start, area.rows.start, area.columns.len() as u32, area.rows.len() as u32].map(|v| v as i32);
            gl.tex_sub_image_3d(glow::TEXTURE_2D_ARRAY, 0, x, y, layer as i32, width, height, 1, format, ty, glow::PixelUnpackData::Slice(Some(bytes)));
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
        self.picture().kept.spoil();
        self.write_buffer(PALETTE, bytemuck::cast_slice(&palette_colours(palette)));
    }

    fn write(&self, page: PageId, slot: u32, area: Area, bytes: &[u8]) {
        self.picture().kept.wrote((usize::from(page.level > 0), slot), area.clone());
        let (texture, format) = if page.level == 0 { (LEVEL_0, INDICES) } else { (COLOUR, COLOURS) };
        let bytes = area.of(bytes, sample_bytes(page.level));
        // SAFETY: as in `new`. Everything else uploads its rows whole, as by default.
        unsafe { self.gl.pixel_store_i32(glow::UNPACK_ROW_LENGTH, PAGE as i32) };
        self.upload(texture, slot, area, format, bytes);
        unsafe { self.gl.pixel_store_i32(glow::UNPACK_ROW_LENGTH, 0) };
    }

    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]) {
        self.heat();
        self.picture().kept.spoil();
        self.upload(PIXEL_HEAT, slot, Area::rows(rows), INDICES, counts);
    }

    fn write_flash(&self, (pool, slot): Slot, rows: Range<u32>, stamps: &[u8]) {
        self.flash();
        self.upload(FLASH + pool, slot, Area::rows(rows), INDICES, stamps);
    }

    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>) {
        let uniforms = self.uniforms.frame(frame, table, overlay);
        if uniforms.heat {
            self.heat();
        }
        if let Some(grid) = uniforms.upload {
            self.picture().kept.spoil();
            let [width, height] = grid.size();
            for (layer, texels) in (0..).zip(&grid.texels) {
                self.upload(HEAT, layer, Area { columns: 0..width, rows: 0..height }, COUNTS, bytemuck::cast_slice(texels));
            }
        }
        self.picture().kept.set(frame, &uniforms.view, &uniforms.table);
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
        let picture = self.picture.clone();
        let draw = move |info: egui::PaintCallbackInfo, painter: &egui_glow::Painter| {
            // A broken program has nothing to wait for: it draws nothing, and asks no frames.
            if program == Program::Linked {
                // SAFETY: egui runs the callback on the context's thread.
                unsafe { picture.lock().unwrap_or_else(PoisonError::into_inner).paint(painter.gl(), &bindings, &info) }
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
