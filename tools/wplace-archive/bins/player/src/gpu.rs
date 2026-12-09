//! The GPU side: a pool of page slots in one storage buffer, and one instanced draw of the
//! visible pages. Pan and zoom only change the instances, so they never wait on decoding.

use std::ops::Range;

use bytemuck::{Pod, Zeroable};
use wgpu::util::DeviceExt;
use wpa_codec::PAGE_SAMPLES;

/// Page slots on the GPU: about 120 MB, enough for every page on a 4K screen plus the
/// ancestors standing in while they load.
pub const SLOTS: u32 = 120;
/// Bytes per slot: one palette index per sample.
pub const SLOT_BYTES: u64 = PAGE_SAMPLES as u64;
/// The most pages drawn in one frame.
pub const MAX_INSTANCES: usize = 4096;
/// Every sample of a page, for writing one whole.
pub const WHOLE_PAGE: Range<u32> = 0..PAGE_SAMPLES as u32;
/// Changed ranges closer than this are uploaded as one write: a write costs more than
/// re-sending a few unchanged bytes.
const JOIN_GAP: usize = 256;

/// One page on screen.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Pod, Zeroable)]
pub struct Instance {
    /// x0, y0, x1, y1 in physical pixels from the drawing area's top left.
    pub rect: [f32; 4],
    /// u0, v0, u1, v1 in page samples.
    pub uv: [f32; 4],
    pub slot: u32,
    pub _pad: [u32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct View {
    size: [f32; 2],
    _pad: [f32; 2],
}

/// The map's GPU resources. Every handle is shared, so a clone draws into the same pool.
#[derive(Clone)]
pub struct MapGpu {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    pool: wgpu::Buffer,
    palette: wgpu::Buffer,
    view: wgpu::Buffer,
    instances: wgpu::Buffer,
    /// Whether the target stores linear colour, so sRGB palette colours need converting.
    linear_target: bool,
}

impl MapGpu {
    pub fn new(device: &wgpu::Device, target: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::include_wgsl!("map.wgsl"));
        let pool = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("page pool"),
            size: SLOTS as u64 * SLOT_BYTES,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let palette = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("palette"),
            size: 256 * 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let view = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("view"),
            contents: bytemuck::bytes_of(&View { size: [1.0, 1.0], _pad: [0.0; 2] }),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let instances = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("page instances"),
            size: (MAX_INSTANCES * size_of::<Instance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
            ty,
            count: None,
        };
        let uniform = wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: false,
            min_binding_size: None,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("map"),
            entries: &[
                entry(0, uniform),
                entry(1, uniform),
                entry(
                    2,
                    wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                ),
            ],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("map"),
            layout: &layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: view.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: palette.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: pool.as_entire_binding() },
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
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: size_of::<Instance>() as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Uint32],
                })],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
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
        Self {
            pipeline,
            bind_group,
            pool,
            palette,
            view,
            instances,
            linear_target: target.is_srgb(),
        }
    }

    /// Set the palette: index → sRGB RGBA, as in the manifest.
    pub fn set_palette(&self, queue: &wgpu::Queue, palette: &[[u8; 4]]) {
        let colours: Vec<[f32; 4]> = palette
            .iter()
            .take(256)
            .map(|&[r, g, b, a]| {
                let channel = |c: u8| {
                    let c = f32::from(c) / 255.0;
                    if self.linear_target { srgb_to_linear(c) } else { c }
                };
                [channel(r), channel(g), channel(b), f32::from(a) / 255.0]
            })
            .collect();
        queue.write_buffer(&self.palette, 0, bytemuck::cast_slice(&colours));
    }

    /// Write `bytes` into `slot` at byte `offset`. Both are multiples of four.
    pub fn write(&self, queue: &wgpu::Queue, slot: u32, offset: u64, bytes: &[u8]) {
        queue.write_buffer(&self.pool, u64::from(slot) * SLOT_BYTES + offset, bytes);
    }

    /// Set this frame's drawing area size (physical pixels) and pages.
    pub fn set_frame(&self, queue: &wgpu::Queue, size: [f32; 2], instances: &[Instance]) {
        queue.write_buffer(&self.view, 0, bytemuck::bytes_of(&View { size, _pad: [0.0; 2] }));
        let instances = &instances[..instances.len().min(MAX_INSTANCES)];
        if !instances.is_empty() {
            queue.write_buffer(&self.instances, 0, bytemuck::cast_slice(instances));
        }
    }

    /// Draw the first `count` instances set by [`MapGpu::set_frame`].
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, count: u32) {
        if count == 0 {
            return;
        }
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.instances.slice(..));
        pass.draw(0..4, 0..count.min(MAX_INSTANCES as u32));
    }
}

/// The writes that carry `ranges` of `state` (a page's indices) to its slot: each widened
/// to whole words, as buffer writes need, and joined when close together.
pub fn uploads<'a>(
    ranges: &[Range<u32>],
    state: &'a [u8],
) -> impl Iterator<Item = (u64, &'a [u8])> + 'a {
    let mut joined: Vec<Range<usize>> = Vec::new();
    for range in ranges {
        let start = range.start as usize & !3;
        let end = (range.end as usize).next_multiple_of(4).min(state.len());
        match joined.last_mut() {
            Some(last) if start <= last.end + JOIN_GAP => last.end = last.end.max(end),
            _ => joined.push(start..end),
        }
    }
    joined.into_iter().map(move |r| (r.start as u64, &state[r]))
}

fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
