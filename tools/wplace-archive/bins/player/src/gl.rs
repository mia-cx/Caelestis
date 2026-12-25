//! The map drawn with WebGL2, for browsers without WebGPU: `map.wgsl` translated to GLSL by
//! `build.rs`, drawn straight into the canvas from egui's glow painter. wgpu's own WebGL2
//! back-end renders each frame offscreen and copies it to the canvas, and replays every
//! command through hundreds of GL calls; this draws in about fifteen. The canvas keeps
//! its pixels, so while the view holds still only what changed is drawn again (`kept.rs`).

use std::cell::Cell;
use std::ops::Range;
use std::sync::{Arc, Mutex, PoisonError};

use eframe::egui;
use eframe::egui_glow;
use eframe::glow::{self, HasContext as _};
use wpa_pyramid::{PAGE, PageId, sample_bytes};

use crate::flash::Slot;
use crate::gpu::{Area, MAX_ENTRIES, Map, Overlay, Slots, Uniforms, Variant, View, palette_colours};
use crate::heat::HEAT_SIDE;
use crate::kept::{Kept, Patch, strips};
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
    /// Empty: the vertex shader makes its triangle from the vertex index.
    vertex_array: glow::VertexArray,
    /// At WGSL bindings 0 to 2: view, palette, page table.
    buffers: [glow::Buffer; 3],
    /// At WGSL bindings 3 to 8: level 0, colour, heat, pixel heat, and each pool's flashes; tiny
    /// stand-ins for the heat and flash textures until those are drawn.
    textures: [glow::Texture; 6],
}

impl Bindings {
    /// Binds only the buffers and texture units that `variant` actually reads. egui restores its
    /// own state after the callback.
    unsafe fn bind(&self, gl: &glow::Context, program: glow::Program, variant: Variant) {
        unsafe {
            gl.use_program(Some(program));
            gl.bind_vertex_array(Some(self.vertex_array));
            gl.disable(glow::BLEND);
            gl.bind_buffer_base(glow::UNIFORM_BUFFER, VIEW as u32, Some(self.buffers[VIEW]));
            if !matches!(variant, Variant::Mips | Variant::MipsResident) {
                gl.bind_buffer_base(glow::UNIFORM_BUFFER, PALETTE as u32, Some(self.buffers[PALETTE]));
            }
            gl.bind_buffer_base(glow::UNIFORM_BUFFER, TABLE as u32, Some(self.buffers[TABLE]));
            let textures: Range<usize> = match variant {
                Variant::Mips | Variant::MipsResident => COLOUR..COLOUR + 1,
                Variant::IndexedResident => LEVEL_0..LEVEL_0 + 1,
                Variant::Plain => LEVEL_0..COLOUR + 1,
                Variant::Full => LEVEL_0..self.textures.len(),
            };
            for slot in textures {
                gl.active_texture(glow::TEXTURE0 + FIRST_UNIT + slot as u32);
                gl.bind_texture(glow::TEXTURE_2D_ARRAY, Some(self.textures[slot]));
            }
        }
    }
}


/// The map's picture on the canvas, which keeps its pixels between frames (see `kept.rs`).
#[derive(Default)]
struct Picture {
    kept: Kept,
    /// The canvas's size and the part of it the map last drew in: another size empties the
    /// canvas, and Compare's divider uncovers more of the map.
    drawn_in: ([u32; 2], [i32; 4]),
    drawn_with: Option<glow::Program>,
}

impl Picture {
    /// Draws what changed in the map into the viewport and scissor egui set for the callback.
    /// Skips binding GL state entirely when nothing changed on screen.
    unsafe fn paint(
        &mut self,
        gl: &glow::Context,
        bindings: &Bindings,
        program: glow::Program,
        variant: Variant,
        info: &egui::PaintCallbackInfo,
    ) {
        let (at, clip) = (info.viewport_in_pixels(), info.clip_rect_in_pixels());
        let drawn_in = (info.screen_size_px, [clip.left_px, clip.from_bottom_px, clip.width_px, clip.height_px]);
        // Another variant may draw what the last one left out.
        let other = self.drawn_with.replace(program) != Some(program);
        if std::mem::replace(&mut self.drawn_in, drawn_in) != drawn_in || other {
            self.kept.spoil();
        }
        let parts = self.kept.take_canvas().unwrap_or_else(|| vec![[0, 0, at.width_px as u32, at.height_px as u32]]);
        let mut bound = false;
        for [x, y, width, height] in parts.into_iter().flat_map(strips).map(|strip| strip.map(|v| v as i32)) {
            // GL counts rows from the bottom.
            let (x, y) = (at.left_px + x, at.from_bottom_px + at.height_px - y - height);
            let (left, right) = (x.max(clip.left_px), (x + width).min(clip.left_px + clip.width_px));
            let (bottom, top) = (y.max(clip.from_bottom_px), (y + height).min(clip.from_bottom_px + clip.height_px));
            if left < right && bottom < top {
                unsafe {
                    if !bound {
                        bindings.bind(gl, program, variant);
                        bound = true;
                    }
                    gl.scissor(left, bottom, right - left, top - bottom);
                    gl.draw_arrays(glow::TRIANGLES, 0, 3);
                }
            }
        }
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
    /// By [`Variant`], each made when first needed ([`MapGl::program`]).
    programs: Cell<[Option<Program>; Variant::COUNT]>,
    /// The last frame set's.
    variant: Cell<Variant>,
    /// The programs' vertex stage.
    vertex: glow::Shader,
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
            for program in self.programs.get().into_iter().flatten() {
                self.gl.delete_program(program.handle);
            }
            self.gl.delete_shader(self.vertex);
        }
    }
}

/// One variant of the map's shader.
#[derive(Clone, Copy)]
struct Program {
    handle: glow::Program,
    state: State,
}

/// Where a program stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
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
        // SAFETY: as above.
        let vertex = unsafe { compile(&gl, glow::VERTEX_SHADER, shader::VERTEX) };
        let map = Self {
            gl,
            bindings: Cell::new(bindings),
            slots: pools,
            has_heat: Cell::new(false),
            has_flash: Cell::new(false),
            // The canvas holds sRGB-encoded bytes; the shader encodes them.
            uniforms: Uniforms::new(false, theme),
            programs: Cell::default(),
            variant: Cell::default(),
            vertex,
            picture: Arc::default(),
        };
        // What the first views draw with; most visits never need the third.
        map.link(Variant::Mips);
        map.link(Variant::Plain);
        map
    }

    fn picture(&self) -> std::sync::MutexGuard<'_, Picture> {
        self.picture.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts linking `variant`'s program, in the background where the browser can.
    fn link(&self, variant: Variant) -> Program {
        let gl = &self.gl;
        // SAFETY: as in `new`.
        let handle = unsafe {
            let program = gl.create_program().expect("creating the map's program");
            let fragment = compile(gl, glow::FRAGMENT_SHADER, shader::FRAGMENTS[variant as usize]);
            for shader in [self.vertex, fragment] {
                gl.attach_shader(program, shader);
            }
            gl.link_program(program);
            gl.delete_shader(fragment);
            program
        };
        self.keep(variant, Program { handle, state: State::Linking })
    }

    fn keep(&self, variant: Variant, program: Program) -> Program {
        let mut programs = self.programs.get();
        programs[variant as usize] = Some(program);
        self.programs.set(programs);
        program
    }

    /// `variant`'s program, without waiting for it where the browser links in the background.
    /// Once it has linked, binds its blocks and textures; a program that won't link, or a
    /// context the browser lost, never draws, and the page says why.
    fn program(&self, variant: Variant) -> Program {
        let program = self.programs.get()[variant as usize].unwrap_or_else(|| self.link(variant));
        // A context lost even after linking draws nothing again.
        if LOST.get() {
            return self.keep(variant, Program { state: State::Broken, ..program });
        }
        if program.state != State::Linking {
            return program;
        }
        let gl = &self.gl;
        let handle = program.handle;
        // SAFETY: as in `new`.
        unsafe {
            if gl.supported_extensions().contains(EXTENSION_PARALLEL_COMPILE) && !gl.get_program_completion_status(handle) {
                return program;
            }
            if !gl.get_program_link_status(handle) {
                crate::commands::fail(&format!("The map can't draw here: {}", gl.get_program_info_log(handle)));
                return self.keep(variant, Program { state: State::Broken, ..program });
            }
            gl.use_program(Some(handle));
            for &(name, binding) in shader::BLOCKS {
                if let Some(index) = gl.get_uniform_block_index(handle, name) {
                    gl.uniform_block_binding(handle, index, binding);
                }
            }
            for &(name, binding) in shader::TEXTURES {
                let unit = binding - FIRST_TEXTURE + FIRST_UNIT;
                gl.uniform_1_i32(gl.get_uniform_location(handle, name).as_ref(), unit as i32);
            }
        }
        self.keep(variant, Program { state: State::Linked, ..program })
    }

    /// The program to draw the last frame set with, and its variant. While its own still links,
    /// one that is ready: at worst what lies over the map comes a moment later.
    fn drawable(&self) -> (Program, Variant) {
        let variant = self.variant.get();
        let wanted = self.program(variant);
        if wanted.state != State::Linking {
            return (wanted, variant);
        }
        let fallbacks: &[Variant] = match variant {
            Variant::MipsResident => &[Variant::Mips, Variant::Plain, Variant::Full],
            Variant::IndexedResident => &[Variant::Plain, Variant::Full],
            Variant::Mips => &[Variant::Plain, Variant::Full],
            Variant::Plain => &[Variant::Full],
            Variant::Full => &[Variant::Plain],
        };
        fallbacks
            .iter()
            .copied()
            .filter(|&v| self.programs.get()[v as usize].is_some())
            .map(|v| (self.program(v), v))
            .find(|(program, _)| program.state == State::Linked)
            .unwrap_or((wanted, variant))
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
        let row_bytes = area.columns.len() * sample_bytes(page.level);
        if row_bytes % 4 == 0 {
            self.upload(texture, slot, area, format, bytes);
        } else {
            // SAFETY: as in `new`; restore default 4-byte alignment after an unaligned caller.
            unsafe { self.gl.pixel_store_i32(glow::UNPACK_ALIGNMENT, 1) };
            self.upload(texture, slot, area, format, bytes);
            unsafe { self.gl.pixel_store_i32(glow::UNPACK_ALIGNMENT, 4) };
        }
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
        let (view_changed, table_changed) = self.picture().kept.set(frame, &uniforms.view, &uniforms.table);
        self.variant.set(uniforms.variant);
        if view_changed {
            self.write_buffer(VIEW, bytemuck::bytes_of(&uniforms.view));
        }
        if table_changed && !uniforms.table.is_empty() {
            self.write_buffer(TABLE, bytemuck::cast_slice(&uniforms.table));
        }
    }

    fn paint(&self, rect: egui::Rect) -> Option<egui::PaintCallback> {
        let (program, variant) = self.drawable();
        if program.state == State::Linking {
            return None;
        }
        let bindings = self.bindings.get();
        let picture = self.picture.clone();
        let draw = move |info: egui::PaintCallbackInfo, painter: &egui_glow::Painter| {
            // A broken program has nothing to wait for: it draws nothing, and asks no frames.
            if program.state == State::Linked {
                // SAFETY: egui runs the callback on the context's thread.
                unsafe {
                    picture
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .paint(painter.gl(), &bindings, program.handle, variant, &info);
                }
            }
        };
        Some(egui::PaintCallback { rect, callback: Arc::new(egui_glow::CallbackFn::new(draw)) })
    }

    fn unready(&self) -> bool {
        self.program(self.variant.get()).state == State::Linking
    }

    fn covered(&self, parts: Vec<Patch>) {
        self.picture().kept.cover(parts);
        // SAFETY: as in `new`. The clear before egui paints writes nothing then, and egui turns
        // writing back on right after it.
        unsafe { self.gl.color_mask(false, false, false, false) };
    }

    fn slots(&self) -> Slots {
        self.slots
    }
}

/// A shader of `source`, compiling in the background where the browser can.
unsafe fn compile(gl: &glow::Context, kind: u32, source: &str) -> glow::Shader {
    unsafe {
        let shader = gl.create_shader(kind).expect("creating a map shader");
        gl.shader_source(shader, source);
        gl.compile_shader(shader);
        shader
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
