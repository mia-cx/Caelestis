//! The GPU side: page slots in two texture arrays (level 0's palette indices, and the RGBA
//! of every coarser level), a page table naming the slot behind each page in view, and one
//! full-screen draw that filters them (see `map.wgsl`). Pan and zoom only change the view
//! and the table, so they never wait on decoding.

use std::ops::Range;

use bytemuck::{Pod, Zeroable};
use wpa_pyramid::{PAGE, PageId};

use crate::view::Frame;

/// Level-0 page slots: 1 MB each.
pub const INDEXED_SLOTS: u32 = 64;
/// Slots for pages of level 1 and up: 4 MB each. Enough for the two levels a 4K screen
/// blends; past that the finer level falls back to the coarser one.
pub const COLOR_SLOTS: u32 = 80;
/// Page table entries per frame, over both levels.
pub const MAX_ENTRIES: usize = 2048;
/// An entry for a page that has a slot.
pub const PRESENT: u32 = 1 << 31;
/// Changed rows this close together are uploaded as one write.
const JOIN_ROWS: u32 = 4;

/// Bytes per sample at `level`: a palette index at level 0, RGBA above.
pub fn sample_bytes(level: u8) -> u32 {
    if level == 0 { 1 } else { 4 }
}

/// A page table entry: `page`'s samples are in `slot`, `up` levels above it (0: itself).
pub fn entry(slot: u32, up: u8) -> u32 {
    PRESENT | u32::from(up) << 16 | slot
}

#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct Grid {
    pub page0: [u32; 2],
    pub size: [u32; 2],
    pub offset: [f32; 2],
    pub level: u32,
    pub base: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct View {
    background: [f32; 4],
    origin: [f32; 2],
    size: [f32; 2],
    scale: f32,
    lod: f32,
    srgb_target: u32,
    _pad: u32,
    grids: [Grid; 2],
}

/// The map's GPU resources. Every handle is shared, so a clone draws into the same slots.
#[derive(Clone)]
pub struct MapGpu {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    indexed: wgpu::Texture,
    color: wgpu::Texture,
    palette: wgpu::Buffer,
    view: wgpu::Buffer,
    table: wgpu::Buffer,
    srgb_target: bool,
    background: [f32; 4],
}

impl MapGpu {
    /// The map's resources, drawing into `target` over `background` (sRGB).
    pub fn new(device: &wgpu::Device, target: wgpu::TextureFormat, background: [u8; 3]) -> Self {
        let shader = device.create_shader_module(wgpu::include_wgsl!("map.wgsl"));
        let slots = |label, format, layers| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d { width: PAGE, height: PAGE, depth_or_array_layers: layers },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            })
        };
        let indexed = slots("level 0 slots", wgpu::TextureFormat::R8Uint, INDEXED_SLOTS);
        let color = slots("colour slots", wgpu::TextureFormat::Rgba8UnormSrgb, COLOR_SLOTS);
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
        let table = buffer("page table", (MAX_ENTRIES * 4) as u64, wgpu::BufferUsages::STORAGE);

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
                entry(2, buffer_binding(wgpu::BufferBindingType::Storage { read_only: true })),
                entry(3, texture_binding(wgpu::TextureSampleType::Uint)),
                entry(4, texture_binding(wgpu::TextureSampleType::Float { filterable: false })),
            ],
        });
        let array_view = |texture: &wgpu::Texture| {
            texture.create_view(&wgpu::TextureViewDescriptor {
                dimension: Some(wgpu::TextureViewDimension::D2Array),
                ..Default::default()
            })
        };
        let (indexed_view, color_view) = (array_view(&indexed), array_view(&color));
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("map"),
            layout: &layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: view.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: palette.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: table.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&indexed_view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&color_view) },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("map"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("map"),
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
        let [r, g, b] = background.map(|c| srgb_to_linear(f32::from(c) / 255.0));
        Self {
            pipeline,
            bind_group,
            indexed,
            color,
            palette,
            view,
            table,
            srgb_target: target.is_srgb(),
            background: [r, g, b, 1.0],
        }
    }

    /// Set the palette: index → sRGB RGBA with straight alpha, as in the manifest.
    pub fn set_palette(&self, queue: &wgpu::Queue, palette: &[[u8; 4]]) {
        let colours: Vec<[f32; 4]> = palette
            .iter()
            .take(256)
            .map(|&[r, g, b, a]| {
                let a = f32::from(a) / 255.0;
                let [r, g, b] = [r, g, b].map(|c| srgb_to_linear(f32::from(c) / 255.0) * a);
                [r, g, b, a]
            })
            .collect();
        queue.write_buffer(&self.palette, 0, bytemuck::cast_slice(&colours));
    }

    /// Write `rows` of `page`'s samples (`bytes`, whole rows) into `slot`.
    pub fn write(&self, queue: &wgpu::Queue, page: PageId, slot: u32, rows: Range<u32>, bytes: &[u8]) {
        let texture = if page.level == 0 { &self.indexed } else { &self.color };
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: wgpu::Origin3d { x: 0, y: rows.start, z: slot },
                aspect: wgpu::TextureAspect::All,
            },
            bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(PAGE * sample_bytes(page.level)),
                rows_per_image: None,
            },
            wgpu::Extent3d { width: PAGE, height: rows.len() as u32, depth_or_array_layers: 1 },
        );
    }

    /// Set this frame's view and page table (each grid's entries in turn, as `frame.grids`).
    pub fn set_frame(&self, queue: &wgpu::Queue, frame: &Frame, table: &[u32]) {
        let mut view = View {
            background: self.background,
            origin: frame.origin.map(|v| v as f32),
            size: frame.size.map(|v| v as f32),
            scale: frame.scale as f32,
            lod: frame.lod as f32,
            srgb_target: u32::from(self.srgb_target),
            ..Default::default()
        };
        let mut base = 0;
        for (grid, out) in frame.grids.iter().zip(&mut view.grids) {
            let stride = f64::from(1u32 << grid.level);
            let first = [grid.columns.start, grid.rows.start];
            let size = [grid.columns.len() as u32, grid.rows.len() as u32];
            *out = Grid {
                page0: first.map(u32::from),
                size,
                offset: [0, 1].map(|i| (frame.reference[i] / stride - f64::from(first[i]) * f64::from(PAGE)) as f32),
                level: u32::from(grid.level),
                base,
            };
            base += size[0] * size[1];
        }
        queue.write_buffer(&self.view, 0, bytemuck::bytes_of(&view));
        let table = &table[..table.len().min(MAX_ENTRIES)];
        if !table.is_empty() {
            queue.write_buffer(&self.table, 0, bytemuck::cast_slice(table));
        }
    }

    /// Draw the frame set by [`MapGpu::set_frame`].
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.draw(0..3, 0..1);
    }
}

/// The writes that carry `ranges` (bytes) of `state` (a page at `level`) to its slot: the
/// rows they touch, joined when close together, with those rows' bytes.
pub fn uploads<'a>(
    ranges: &[Range<u32>],
    level: u8,
    state: &'a [u8],
) -> impl Iterator<Item = (Range<u32>, &'a [u8])> + 'a {
    let row = PAGE * sample_bytes(level);
    let mut joined: Vec<Range<u32>> = Vec::new();
    for range in ranges {
        let rows = range.start / row..range.end.div_ceil(row);
        match joined.last_mut() {
            Some(last) if rows.start <= last.end + JOIN_ROWS => last.end = last.end.max(rows.end),
            _ => joined.push(rows),
        }
    }
    joined
        .into_iter()
        .map(move |rows| (rows.clone(), &state[(rows.start * row) as usize..(rows.end * row) as usize]))
}

fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
