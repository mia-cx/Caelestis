//! Rendering without a window: one frame of a timelapse to a PNG (`wpa-player --frame`),
//! and the render test.

use std::path::Path;
use std::time::Duration;

use anyhow::Context;
use wpa_pyramid::level_for;

use crate::app::{fit_tiles, page_rect};
use crate::gpu::MapGpu;
use crate::loader::{Fetched, Loader};
use crate::pages::{Pages, wanted};

/// The offscreen target's format: plain 8-bit RGBA, so palette colours come back exactly.
pub const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
/// What unpainted canvas looks like in a saved frame: the player's background.
const BACKGROUND: [u8; 4] = [0x14, 0x15, 0x18, 0xff];
/// How long to wait between checks on loading files.
const POLL: Duration = Duration::from_millis(2);

/// Which moment of the timelapse to render.
pub enum At {
    Start,
    End,
    Ms(u64),
}

pub struct Headless {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
}

impl Headless {
    /// A GPU device with no window, on whatever adapter the system offers.
    pub fn new() -> anyhow::Result<Self> {
        pollster::block_on(async {
            let instance = wgpu::Instance::default();
            let adapter = instance
                .request_adapter(&wgpu::RequestAdapterOptions::default())
                .await
                .context("no GPU adapter")?;
            let (device, queue) = adapter
                .request_device(&wgpu::DeviceDescriptor::default())
                .await
                .context("opening the GPU")?;
            Ok(Self { device, queue })
        })
    }

    /// Draw `count` instances set on `gpu` into a `size` image over `clear`, and read it
    /// back as rows of RGBA.
    pub fn render(&self, gpu: &MapGpu, size: [u32; 2], count: u32, clear: [u8; 4]) -> Vec<u8> {
        let extent = wgpu::Extent3d { width: size[0], height: size[1], depth_or_array_layers: 1 };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("frame"),
            size: extent,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let row = (size[0] * 4).next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let readback = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("frame readback"),
            size: u64::from(row * size[1]),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let view = texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        {
            let [r, g, b, a] = clear.map(|c| f64::from(c) / 255.0);
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("frame"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r, g, b, a }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            gpu.draw(&mut pass, count);
        }
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None },
            },
            extent,
        );
        self.queue.submit([encoder.finish()]);
        readback.slice(..).map_async(wgpu::MapMode::Read, |result| result.expect("mapping the frame"));
        self.device.poll(wgpu::PollType::wait_indefinitely()).expect("waiting for the frame");
        let mapped = readback.slice(..).get_mapped_range().expect("reading the frame");
        mapped
            .chunks(row as usize)
            .flat_map(|r| &r[..size[0] as usize * 4])
            .copied()
            .collect()
    }
}

/// Render the timelapse at `source` at moment `at`, fitted to its tiles, to a `size` PNG.
pub fn frame(source: &str, at: At, size: [u32; 2], out: &Path) -> anyhow::Result<()> {
    let headless = Headless::new()?;
    let gpu = MapGpu::new(&headless.device, FORMAT);
    let mut loader = Loader::new(source, || {});
    loader.manifest();
    let manifest = loop {
        if let Some(Fetched::Manifest(manifest)) = loader.drain().pop() {
            break manifest?;
        }
        std::thread::sleep(POLL);
    };
    gpu.set_palette(&headless.queue, &manifest.palette);
    let t = match at {
        At::Start => manifest.start_ms,
        At::End => manifest.end_ms,
        At::Ms(ms) => ms,
    };
    let area = [f64::from(size[0]), f64::from(size[1])];
    let camera = fit_tiles(&manifest, area);
    let pages = wanted(level_for(1.0 / camera.zoom), manifest.tiles, camera.visible(area));

    let mut resident = Pages::default();
    let queue = &headless.queue;
    let count = loop {
        resident.begin_frame();
        for fetched in loader.drain() {
            if let Some(error) = resident.receive(fetched) {
                eprintln!("wpa-player: {error}");
            }
        }
        let instances = resident.instances(
            &pages,
            t,
            &mut loader,
            &mut |slot, offset, bytes| gpu.write(queue, slot, offset, bytes),
            |page| page_rect(&camera, page, area),
        );
        if resident.settled() && !loader.busy() {
            gpu.set_frame(queue, [area[0] as f32, area[1] as f32], &instances);
            break instances.len() as u32;
        }
        std::thread::sleep(POLL);
    };
    let pixels = headless.render(&gpu, size, count, BACKGROUND);
    let file = std::io::BufWriter::new(std::fs::File::create(out).with_context(|| format!("creating {}", out.display()))?);
    let mut png = png::Encoder::new(file, size[0], size[1]);
    png.set_color(png::ColorType::Rgba);
    png.write_header()?.write_image_data(&pixels)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::{Instance, WHOLE_PAGE, uploads};
    use wpa_codec::{Decoder, PAGE_SAMPLES, SegmentWriter};

    const CLEAR: [u8; 4] = [1, 2, 3, 255];
    const PALETTE: [[u8; 4]; 6] =
        [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [250, 250, 250, 255], [9, 99, 199, 255]];

    fn expect_frame(pixels: &[u8], state: &[u8]) {
        for (i, (pixel, &index)) in pixels.chunks(4).zip(state).enumerate() {
            let want = if index == 0 { CLEAR } else { PALETTE[index as usize] };
            assert_eq!(pixel, want, "sample {i} (index {index})");
        }
    }

    /// A frame at time t shows exactly the decoded page at t: after a whole-page upload,
    /// and after the partial writes a later seek reports.
    #[test]
    fn a_rendered_frame_shows_the_decoded_page() {
        let Ok(headless) = Headless::new() else {
            eprintln!("skipped: no GPU adapter");
            return;
        };
        let gpu = MapGpu::new(&headless.device, FORMAT);
        gpu.set_palette(&headless.queue, &PALETTE);

        let first: Vec<u8> = (0..PAGE_SAMPLES).map(|i| ((i / 7 + i / 1000) % 6) as u8).collect();
        let mut later = first.clone();
        for i in (0..PAGE_SAMPLES).step_by(997) {
            later[i] = (later[i] + 1) % 6;
        }
        later[123_456..140_000].fill(4);
        let mut writer = SegmentWriter::new(1_000, &first);
        writer.push(2_000, &later);
        let mut decoder = Decoder::new(&writer.encode()).unwrap();

        const SLOT: u32 = 3;
        let instance = Instance { rect: [0.0, 0.0, 1000.0, 1000.0], uv: [0.0, 0.0, 1000.0, 1000.0], slot: SLOT, _pad: [0; 3] };
        gpu.set_frame(&headless.queue, [1000.0, 1000.0], &[instance]);

        decoder.seek(1_000);
        for (offset, bytes) in uploads(std::slice::from_ref(&WHOLE_PAGE), decoder.state()) {
            gpu.write(&headless.queue, SLOT, offset, bytes);
        }
        expect_frame(&headless.render(&gpu, [1000, 1000], 1, CLEAR), &first);

        for (offset, bytes) in uploads(&decoder.seek(2_000), decoder.state()) {
            gpu.write(&headless.queue, SLOT, offset, bytes);
        }
        expect_frame(&headless.render(&gpu, [1000, 1000], 1, CLEAR), &later);
    }
}
