//! The map drawn with WebGL2, for browsers without WebGPU: `map.wgsl` translated to GLSL by
//! `build.rs`, drawn straight into the canvas from egui's glow painter. wgpu's own WebGL2
//! back-end renders each frame offscreen and copies it to the canvas, and replays every
//! command through hundreds of GL calls; this draws in about fifteen.

use std::cell::Cell;
use std::ops::Range;
use std::sync::{Arc, Mutex};

use eframe::egui;
use eframe::egui_glow;
use eframe::glow::{self, HasContext as _};
use wpa_pyramid::{PAGE, PageId};

use crate::flash::Slot;
use crate::gpu::{DirtyMap, MAX_ENTRIES, Map, Overlay, Redraw, ShaderPath, Slots, Uniforms, UploadRect, View, palette_colours};
use crate::heat::HEAT_SIDE;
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
/// 1-tap `texelFetch` copy shader for blitting the cached offscreen map texture to the canvas.
/// Runs parallel across software rasterizer threads (4× faster than `blitFramebuffer` on
/// SwiftShader) and also works when the default framebuffer is multisampled.
const COPY_FRAGMENT: &str = "#version 300 es
precision highp float;
uniform sampler2D u_cache;
uniform ivec2 u_origin;
out vec4 o_color;
void main() {
    o_color = texelFetch(u_cache, ivec2(gl_FragCoord.xy) - u_origin, 0);
}
";
const COPY_VERTEX: &str = "#version 300 es
void main() {
    vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0;
    gl_Position = vec4(p, 0.0, 1.0);
}
";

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
    /// Bind the map program, UBOs, VAO, and textures with blending disabled.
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

    /// Draws the map directly into the viewport egui set for the callback.
    unsafe fn draw(&self, gl: &glow::Context) {
        unsafe {
            self.bind(gl);
            gl.draw_arrays(glow::TRIANGLES, 0, 3);
        }
    }
}

/// Persistent offscreen RGBA8 framebuffer holding the map's last drawn pixels so static-camera
/// playback only re-shades dirty screen rectangles and copies the result to the canvas.
#[derive(Default)]
struct Cache {
    dirty: DirtyMap,
    fbo: Option<glow::Framebuffer>,
    texture: Option<glow::Texture>,
    copy_program: Option<glow::Program>,
    copy_origin: Option<glow::UniformLocation>,
    size: [u32; 2],
    /// `None` until checked on the first draw; `Some(false)` disables caching.
    usable: Option<bool>,
}

impl Cache {
    unsafe fn ensure(&mut self, gl: &glow::Context, size: [u32; 2]) -> Option<(glow::Framebuffer, glow::Texture, glow::Program)> {
        if size[0] == 0 || size[1] == 0 {
            return None;
        }
        unsafe {
            if self.usable == Some(false) {
                return None;
            }
            if self.copy_program.is_none() {
                let Some(vs) = gl.create_shader(glow::VERTEX_SHADER).ok() else {
                    self.usable = Some(false);
                    return None;
                };
                let Some(fs) = gl.create_shader(glow::FRAGMENT_SHADER).ok() else {
                    gl.delete_shader(vs);
                    self.usable = Some(false);
                    return None;
                };
                let Some(program) = gl.create_program().ok() else {
                    gl.delete_shader(vs);
                    gl.delete_shader(fs);
                    self.usable = Some(false);
                    return None;
                };
                gl.shader_source(vs, COPY_VERTEX);
                gl.compile_shader(vs);
                gl.shader_source(fs, COPY_FRAGMENT);
                gl.compile_shader(fs);
                gl.attach_shader(program, vs);
                gl.attach_shader(program, fs);
                gl.link_program(program);
                gl.delete_shader(vs);
                gl.delete_shader(fs);
                if !gl.get_program_link_status(program) {
                    gl.delete_program(program);
                    self.usable = Some(false);
                    return None;
                }
                gl.use_program(Some(program));
                gl.uniform_1_i32(gl.get_uniform_location(program, "u_cache").as_ref(), FIRST_UNIT as i32);
                self.copy_origin = gl.get_uniform_location(program, "u_origin");
                self.copy_program = Some(program);
            }
            if let (Some(fbo), Some(tex), Some(prog)) = (self.fbo, self.texture, self.copy_program)
                && self.size == size
            {
                return Some((fbo, tex, prog));
            }
            self.destroy_surface(gl);
            let Some(texture) = gl.create_texture().ok() else {
                self.usable = Some(false);
                return None;
            };
            let Some(fbo) = gl.create_framebuffer().ok() else {
                gl.delete_texture(texture);
                self.usable = Some(false);
                return None;
            };
            gl.bind_texture(glow::TEXTURE_2D, Some(texture));
            gl.tex_storage_2d(glow::TEXTURE_2D, 1, glow::RGBA8, size[0] as i32, size[1] as i32);
            gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MIN_FILTER, glow::NEAREST as i32);
            gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MAG_FILTER, glow::NEAREST as i32);
            gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, Some(fbo));
            gl.framebuffer_texture_2d(glow::DRAW_FRAMEBUFFER, glow::COLOR_ATTACHMENT0, glow::TEXTURE_2D, Some(texture), 0);
            let complete = gl.check_framebuffer_status(glow::DRAW_FRAMEBUFFER) == glow::FRAMEBUFFER_COMPLETE;
            gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, None);
            if !complete {
                gl.delete_framebuffer(fbo);
                gl.delete_texture(texture);
                self.usable = Some(false);
                return None;
            }
            self.fbo = Some(fbo);
            self.texture = Some(texture);
            self.size = size;
            self.usable = Some(true);
            self.dirty.invalidate();
            Some((fbo, texture, self.copy_program?))
        }
    }

    unsafe fn destroy_surface(&mut self, gl: &glow::Context) {
        unsafe {
            if let Some(fbo) = self.fbo.take() {
                gl.delete_framebuffer(fbo);
            }
            if let Some(texture) = self.texture.take() {
                gl.delete_texture(texture);
            }
            self.size = [0, 0];
        }
    }

    unsafe fn destroy(&mut self, gl: &glow::Context) {
        unsafe {
            self.destroy_surface(gl);
            if let Some(program) = self.copy_program.take() {
                gl.delete_program(program);
            }
            self.copy_origin = None;
        }
    }

    /// Update the cached FBO for `size` (only re-shading dirty rects when static) and copy into
    /// the default framebuffer at `vp` clipped to `clip`.
    unsafe fn draw_and_blit(&mut self, gl: &glow::Context, bindings: &Bindings, info: &egui::PaintCallbackInfo) {
        let vp = info.viewport_in_pixels();
        let clip = info.clip_rect_in_pixels();
        let size = [vp.width_px.max(0) as u32, vp.height_px.max(0) as u32];
        unsafe {
            let Some((fbo, tex, copy_prog)) = self.ensure(gl, size) else {
                bindings.draw(gl);
                return;
            };
            match self.dirty.take_redraw(size) {
                Redraw::Full => {
                    gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, Some(fbo));
                    gl.viewport(0, 0, vp.width_px, vp.height_px);
                    gl.disable(glow::SCISSOR_TEST);
                    bindings.bind(gl);
                    gl.draw_arrays(glow::TRIANGLES, 0, 3);
                }
                Redraw::Partial(rects) if !rects.is_empty() => {
                    gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, Some(fbo));
                    gl.viewport(0, 0, vp.width_px, vp.height_px);
                    gl.enable(glow::SCISSOR_TEST);
                    bindings.bind(gl);
                    for r in rects {
                        let gl_y = vp.height_px - (r.y + r.height) as i32;
                        gl.scissor(r.x as i32, gl_y, r.width as i32, r.height as i32);
                        gl.draw_arrays(glow::TRIANGLES, 0, 3);
                    }
                }
                Redraw::Partial(_) => {}
            }
            gl.bind_framebuffer(glow::DRAW_FRAMEBUFFER, None);
            gl.viewport(vp.left_px, vp.from_bottom_px, vp.width_px, vp.height_px);
            gl.enable(glow::SCISSOR_TEST);
            gl.scissor(clip.left_px, clip.from_bottom_px, clip.width_px, clip.height_px);
            gl.use_program(Some(copy_prog));
            gl.bind_vertex_array(Some(bindings.vertex_array));
            gl.disable(glow::BLEND);
            gl.uniform_2_i32(self.copy_origin.as_ref(), vp.left_px, vp.from_bottom_px);
            gl.active_texture(glow::TEXTURE0 + FIRST_UNIT);
            gl.bind_texture(glow::TEXTURE_2D, Some(tex));
            gl.draw_arrays(glow::TRIANGLES, 0, 3);
        }
    }
}

/// The map drawn with WebGL2.
pub struct MapGl {
    gl: Arc<glow::Context>,
    bindings: Cell<Bindings>,
    /// Programs for `[ShaderPath::Full, ShaderPath::Indexed, ShaderPath::Color]`.
    programs: [glow::Program; 3],
    /// Link state of each program ([`MapGl::program_for`]).
    states: Cell<[Program; 3]>,
    /// Which shader path [`Map::set_frame`] selected for the next draw.
    path: Cell<ShaderPath>,
    /// Persistent offscreen cache for partial dirty-rect redraws.
    cache: Arc<Mutex<Cache>>,
    slots: Slots,
    /// Whether the heat textures are made: the first time a heatmap is drawn.
    has_heat: Cell<bool>,
    /// Whether the flash textures are made: with the first flash.
    has_flash: Cell<bool>,
    uniforms: Uniforms,
}

// The comparison map can come and go without its WebGL context going away.
impl Drop for MapGl {
    fn drop(&mut self) {
        let bindings = self.bindings.get();
        // SAFETY: the map owns these objects on the context that created them.
        unsafe {
            if let Ok(mut cache) = self.cache.lock() {
                cache.destroy(&self.gl);
            }
            for texture in bindings.textures {
                self.gl.delete_texture(texture);
            }
            for buffer in bindings.buffers {
                self.gl.delete_buffer(buffer);
            }
            self.gl.delete_vertex_array(bindings.vertex_array);
            for program in self.programs {
                self.gl.delete_program(program);
            }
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
        let (programs, bindings) = unsafe {
            let vs = gl.create_shader(glow::VERTEX_SHADER).expect("creating map vertex shader");
            gl.shader_source(vs, shader::VERTEX);
            gl.compile_shader(vs);
            let programs = [shader::FRAGMENT, shader::FRAGMENT_INDEXED, shader::FRAGMENT_COLOR].map(|source| {
                let program = gl.create_program().expect("creating a map program");
                let fs = gl.create_shader(glow::FRAGMENT_SHADER).expect("creating a map fragment shader");
                gl.shader_source(fs, source);
                gl.compile_shader(fs);
                gl.attach_shader(program, vs);
                gl.attach_shader(program, fs);
                gl.link_program(program);
                gl.delete_shader(fs);
                program
            });
            gl.delete_shader(vs);
            let buffer = |size: usize| {
                let buffer = gl.create_buffer().expect("creating a map buffer");
                gl.bind_buffer(glow::UNIFORM_BUFFER, Some(buffer));
                gl.buffer_data_size(glow::UNIFORM_BUFFER, size as i32, glow::DYNAMIC_DRAW);
                buffer
            };
            let buffers = [buffer(size_of::<View>()), buffer(256 * 16), buffer(MAX_ENTRIES * 4)];
            gl.bind_buffer(glow::UNIFORM_BUFFER, None);
            let bindings = Bindings {
                program: programs[0],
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
            };
            (programs, bindings)
        };
        Self {
            gl,
            bindings: Cell::new(bindings),
            programs,
            states: Cell::new([Program::Linking; 3]),
            path: Cell::new(ShaderPath::Full),
            cache: Arc::default(),
            slots: pools,
            has_heat: Cell::new(false),
            has_flash: Cell::new(false),
            // The canvas holds sRGB-encoded bytes; the shader encodes them.
            uniforms: Uniforms::new(false, theme),
        }
    }

    /// Link state of program `slot` (`ShaderPath as usize`), binding its blocks and textures
    /// once linked. Only the primary (`Full`) program failing is fatal; a specialized program
    /// that fails or is still linking falls back to `Full`.
    fn program_for(&self, slot: usize) -> Program {
        if LOST.get() {
            self.states.set([Program::Broken; 3]);
            return Program::Broken;
        }
        let mut states = self.states.get();
        if states[slot] != Program::Linking {
            return states[slot];
        }
        let gl = &self.gl;
        let program = self.programs[slot];
        let (blocks, textures) = match slot {
            1 => (shader::FRAGMENT_INDEXED_BLOCKS, shader::FRAGMENT_INDEXED_TEXTURES),
            2 => (shader::FRAGMENT_COLOR_BLOCKS, shader::FRAGMENT_COLOR_TEXTURES),
            _ => (shader::FRAGMENT_BLOCKS, shader::FRAGMENT_TEXTURES),
        };
        // SAFETY: as in `new`.
        unsafe {
            if gl.supported_extensions().contains(EXTENSION_PARALLEL_COMPILE) && !gl.get_program_completion_status(program) {
                return Program::Linking;
            }
            if !gl.get_program_link_status(program) {
                if slot == 0 {
                    crate::commands::fail(&format!("The map can't draw here: {}", gl.get_program_info_log(program)));
                }
                states[slot] = Program::Broken;
                self.states.set(states);
                return Program::Broken;
            }
            gl.use_program(Some(program));
            for &(name, binding) in blocks {
                if let Some(index) = gl.get_uniform_block_index(program, name) {
                    gl.uniform_block_binding(program, index, binding);
                }
            }
            for &(name, binding) in textures {
                let unit = binding - FIRST_TEXTURE + FIRST_UNIT;
                gl.uniform_1_i32(gl.get_uniform_location(program, name).as_ref(), unit as i32);
            }
        }
        states[slot] = Program::Linked;
        self.states.set(states);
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

    /// Writes `rect` of layer `layer` of [`Bindings::textures`]`[texture]`.
    fn upload_rect(&self, texture: usize, layer: u32, rect: UploadRect, [format, ty]: [u32; 2], bytes: &[u8]) {
        let gl = &self.gl;
        // SAFETY: as in `new`; `bytes` holds `rect` tightly packed, with 4-byte-aligned rows.
        unsafe {
            gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(self.bindings.get().textures[texture]));
            let [x, y, width, height] = [rect.x, rect.y, rect.width, rect.height].map(|v| v as i32);
            gl.tex_sub_image_3d(glow::TEXTURE_2D_ARRAY, 0, x, y, layer as i32, width, height, 1, format, ty, glow::PixelUnpackData::Slice(Some(bytes)));
        }
    }

    /// Writes `rows` of layer `layer` of [`Bindings::textures`]`[texture]`, `width` texels wide.
    fn upload(&self, texture: usize, layer: u32, rows: Range<u32>, width: u32, format: [u32; 2], bytes: &[u8]) {
        self.upload_rect(texture, layer, UploadRect { x: 0, y: rows.start, width, height: rows.len() as u32 }, format, bytes);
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
        self.write_buffer(PALETTE, bytemuck::cast_slice(&palette_colours(palette)));
        self.cache.lock().expect("cache").dirty.invalidate();
    }

    fn write(&self, page: PageId, slot: u32, rect: UploadRect, bytes: &[u8]) {
        let (texture, format) = if page.level == 0 { (LEVEL_0, INDICES) } else { (COLOUR, COLOURS) };
        self.upload_rect(texture, slot, rect, format, bytes);
        self.cache.lock().expect("cache").dirty.record_write(page, slot, rect);
    }

    fn write_pixel_heat(&self, slot: u32, rows: Range<u32>, counts: &[u8]) {
        self.heat();
        self.upload(PIXEL_HEAT, slot, rows, PAGE, INDICES, counts);
        self.cache.lock().expect("cache").dirty.invalidate();
    }

    fn write_flash(&self, (pool, slot): Slot, rows: Range<u32>, stamps: &[u8]) {
        self.flash();
        self.upload(FLASH + pool, slot, rows, PAGE, INDICES, stamps);
        self.cache.lock().expect("cache").dirty.invalidate();
    }

    fn set_frame(&self, frame: &Frame, table: &[u32], overlay: Overlay<'_>) {
        let uniforms = self.uniforms.frame(frame, table, overlay);
        if uniforms.heat {
            self.heat();
        }
        if let Some(grid) = uniforms.upload {
            let [width, height] = grid.size();
            for (layer, texels) in (0..).zip(&grid.texels) {
                self.upload(HEAT, layer, 0..height, width, COUNTS, bytemuck::cast_slice(texels));
            }
            self.cache.lock().expect("cache").dirty.invalidate();
        }
        self.path.set(uniforms.path);
        if self.cache.lock().expect("cache").dirty.set_frame(&uniforms.view, &uniforms.table) {
            self.write_buffer(VIEW, bytemuck::bytes_of(&uniforms.view));
            if !uniforms.table.is_empty() {
                self.write_buffer(TABLE, bytemuck::cast_slice(&uniforms.table));
            }
        }
    }

    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback> {
        let wanted = self.path.get() as usize;
        let (slot, program) = if wanted != 0 && self.program_for(wanted) == Program::Linked {
            (wanted, Program::Linked)
        } else {
            (0, self.program_for(0))
        };
        if program == Program::Linking {
            return None;
        }
        let mut bindings = self.bindings.get();
        bindings.program = self.programs[slot];
        let cache = self.cache.clone();
        let draw = move |info: egui::PaintCallbackInfo, painter: &egui_glow::Painter| {
            // A broken program has nothing to wait for: it draws nothing, and asks no frames.
            if program == Program::Linked {
                // SAFETY: egui runs the callback on the context's thread.
                unsafe { cache.lock().expect("cache").draw_and_blit(painter.gl(), &bindings, &info) }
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
