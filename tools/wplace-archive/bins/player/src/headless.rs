//! Rendering without a window: one frame of a timelapse to a PNG (`wpa-player --frame`),
//! and the render tests.

use std::path::Path;
use std::time::Duration;

use anyhow::Context;

use crate::app::{BACKGROUND_RGB, fit_tiles};
use crate::camera::Camera;
use crate::chain;
use crate::gpu::{MapGpu, Overlay};
use crate::heat::Layers;
use crate::loader::{Fetched, Loader};
use crate::pages::Pages;
use crate::trends::Trends;
use crate::view::Frame;

/// The offscreen target's format: plain 8-bit RGBA, so colours come back as sRGB bytes.
pub const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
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

    /// Draw the frame set on `gpu` into a `size` image, and read it back as rows of RGBA.
    pub fn render(&self, gpu: &MapGpu, size: [u32; 2]) -> Vec<u8> {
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
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("frame"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            gpu.draw(&mut pass);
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

/// Render the chain of timelapses at `sources` (oldest first, as the player plays them) at
/// moment `at`, fitted to their tiles, or seen by `camera`, with `layers` over it, to a
/// `size` PNG.
pub fn frame(
    sources: &[String],
    at: At,
    camera: Option<Camera>,
    layers: Layers,
    size: [u32; 2],
    out: &Path,
) -> anyhow::Result<()> {
    let headless = Headless::new()?;
    let gpu = MapGpu::new(&headless.device, FORMAT, BACKGROUND_RGB);
    let mut parts = Vec::new();
    for source in sources {
        let mut loader = Loader::new(source, || {});
        loader.manifest();
        let manifest = loop {
            if let Some(Fetched::Manifest(manifest)) = loader.drain().pop() {
                break manifest?;
            }
            std::thread::sleep(POLL);
        };
        parts.extend(manifest.map(|manifest| (loader, manifest)));
    }
    let chain: Vec<_> = parts.iter().map(|(_, manifest)| manifest).collect();
    anyhow::ensure!(!chain.is_empty(), "there's no timelapse at {}", sources.join(", "));
    let [start, end] = chain::bounds(&chain);
    let t = match at {
        At::Start => start,
        At::End => end,
        At::Ms(ms) => ms,
    };
    let area = [f64::from(size[0]), f64::from(size[1])];
    let camera = camera.unwrap_or_else(|| fit_tiles(chain::tiles(&chain), area));
    let view = Frame::new(&camera, area);
    let playing = chain::playing(&chain, t);
    let (mut loader, manifest) = parts.swap_remove(playing);
    gpu.set_palette(&headless.queue, &manifest.palette);

    let (mut resident, mut trends) = (Pages::default(), Trends::default());
    let queue = &headless.queue;
    loop {
        for fetched in loader.drain() {
            let error = match fetched {
                trend @ (Fetched::TrendIndex(_) | Fetched::Trend(..)) => trends.receive(trend),
                other => resident.receive(other),
            };
            if let Some(error) = error {
                eprintln!("wpa-player: {error}");
            }
        }
        let table = resident.table(&view, manifest.tiles, t, &mut loader, &mut |page, slot, rows, bytes| {
            gpu.write(queue, page, slot, rows, bytes)
        });
        trends.grid(&layers, &view, t, &mut loader);
        if resident.settled() && trends.settled() && !loader.busy() {
            let heat = trends.grid(&layers, &view, t, &mut loader);
            if let Some(legend) = heat.map(|grid| &grid.legend) {
                eprintln!("{}: {} to {}", legend.title(), legend.label(0.0), legend.label(1.0));
            }
            gpu.set_frame(queue, &view, &table, Overlay { grid: layers.grid, heat });
            break;
        }
        std::thread::sleep(POLL);
    }
    let pixels = headless.render(&gpu, size);
    let file = std::io::BufWriter::new(std::fs::File::create(out).with_context(|| format!("creating {}", out.display()))?);
    let mut png = png::Encoder::new(file, size[0], size[1]);
    png.set_color(png::ColorType::Rgba);
    png.write_header()?.write_image_data(&pixels)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::{entry, uploads};
    use wpa_codec::{Decoder, PAGE_SAMPLES, SegmentWriter};
    use wpa_pyramid::{PAGE, PageId};

    const PALETTE: [[u8; 4]; 6] =
        [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [250, 250, 250, 255], [9, 99, 199, 255]];
    const SIZE: [u32; 2] = [PAGE, PAGE];
    const SLOT: u32 = 3;
    const BACKGROUND: [u8; 4] = [BACKGROUND_RGB[0], BACKGROUND_RGB[1], BACKGROUND_RGB[2], 255];

    /// One GPU test at a time: devices opened and polled from parallel tests sometimes hang
    /// in the driver (seen with NVIDIA's on Athena).
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn gpu() -> Option<(std::sync::MutexGuard<'static, ()>, Headless, MapGpu)> {
        let turn = ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Ok(headless) = Headless::new() else {
            eprintln!("skipped: no GPU adapter");
            return None;
        };
        let gpu = MapGpu::new(&headless.device, FORMAT, BACKGROUND_RGB);
        gpu.set_palette(&headless.queue, &PALETTE);
        Some((turn, headless, gpu))
    }

    /// A frame of `SIZE` pixels at `zoom` whose top left is `corner`'s canvas pixel, with
    /// `page` (one of the frame's finest pages) drawn from `entry` and nothing else.
    fn frame_of(gpu: &MapGpu, queue: &wgpu::Queue, corner: (u32, u32), zoom: f64, page: PageId, entry: u32) {
        let span = [0, 1].map(|i| f64::from(SIZE[i]) / zoom);
        let center = [f64::from(corner.0) + span[0] / 2.0, f64::from(corner.1) + span[1] / 2.0];
        let size = SIZE.map(f64::from);
        let view = Frame::new(&Camera { center, zoom }, size);
        let fine = &view.grids[0];
        assert_eq!(fine.level, page.level);
        let mut table = vec![0; view.grids.iter().map(|g| g.len()).sum()];
        let i = fine.pages().position(|p| p == page).expect("the page is in view");
        table[i] = entry;
        gpu.set_frame(queue, &view, &table, Overlay::default());
    }

    fn assert_pixels(pixels: &[u8], expected: impl Fn(u32, u32) -> [u8; 4]) {
        for (i, pixel) in pixels.chunks(4).enumerate() {
            let (x, y) = (i as u32 % SIZE[0], i as u32 / SIZE[0]);
            assert_eq!(pixel, expected(x, y), "pixel ({x}, {y})");
        }
    }

    /// At one screen pixel per canvas pixel, a frame at time t shows exactly the decoded
    /// level-0 page at t: after a whole-page upload, and after the rows a later seek
    /// reports. Unpainted canvas shows the background.
    #[test]
    fn a_rendered_frame_shows_the_decoded_page() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let queue = &headless.queue;
        let first: Vec<u8> = (0..PAGE_SAMPLES).map(|i| ((i / 7 + i / 1000) % 6) as u8).collect();
        let mut later = first.clone();
        for i in (0..PAGE_SAMPLES).step_by(997) {
            later[i] = (later[i] + 1) % 6;
        }
        later[123_456..140_000].fill(4);
        let mut writer = SegmentWriter::new(1_000, &first, &PALETTE).unwrap();
        writer.push(2_000, &later).unwrap();
        let mut decoder = Decoder::new(&writer.encode().unwrap(), &PALETTE).unwrap();

        let page = PageId::new(0, 1036, 703);
        frame_of(&gpu, queue, page.origin(), 1.0, page, entry(SLOT, 0));
        let colour = |state: &[u8], x: u32, y: u32| match state[(y * PAGE + x) as usize] {
            0 => BACKGROUND,
            index => PALETTE[index as usize],
        };

        decoder.seek(1_000);
        let whole = 0..decoder.state().len() as u32;
        for (rows, bytes) in uploads(std::slice::from_ref(&whole), 0, decoder.state()) {
            gpu.write(queue, page, SLOT, rows, bytes);
        }
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| colour(&first, x, y));

        for (rows, bytes) in uploads(&decoder.seek(2_000), 0, decoder.state()) {
            gpu.write(queue, page, SLOT, rows, bytes);
        }
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| colour(&later, x, y));
    }

    /// Opaque RGBA samples of a level-1 page, sRGB-encoded.
    fn colour_page() -> Vec<u8> {
        (0..PAGE_SAMPLES)
            .flat_map(|i| {
                let (x, y) = (i as u32 % PAGE, i as u32 / PAGE);
                if (x / 50 + y / 30) % 5 == 0 {
                    [0; 4]
                } else {
                    [(x % 256) as u8, (y % 256) as u8, ((x ^ y) % 256) as u8, 255]
                }
            })
            .collect()
    }

    fn sample(page: &[u8], x: u32, y: u32) -> [u8; 4] {
        let at = ((y * PAGE + x) * 4) as usize;
        match page[at..at + 4] {
            [_, _, _, 0] => BACKGROUND,
            [r, g, b, a] => [r, g, b, a],
            _ => unreachable!(),
        }
    }

    /// Zoomed out to exactly one level-1 sample per screen pixel, the frame shows that
    /// level's colours exactly, read through the sRGB colour slots.
    #[test]
    fn a_coarse_level_renders_its_colours() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let queue = &headless.queue;
        let page = PageId::new(1, 518, 351);
        let samples = colour_page();
        gpu.write(queue, page, SLOT, 0..PAGE, &samples);
        frame_of(&gpu, queue, page.origin(), 0.5, page, entry(SLOT, 0));
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| sample(&samples, x, y));
    }

    /// A level-0 page still loading is drawn from its parent: each parent sample fills the
    /// 2×2 canvas pixels it covers, from the parent's quarter that holds the child.
    #[test]
    fn a_missing_page_is_drawn_from_its_parent() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let queue = &headless.queue;
        let child = PageId::new(0, 1037, 703);
        let parent = child.parent().unwrap();
        let samples = colour_page();
        gpu.write(queue, parent, SLOT, 0..PAGE, &samples);
        frame_of(&gpu, queue, child.origin(), 1.0, child, entry(SLOT, 1));
        let quarter = [(child.x % 2) as u32 * PAGE / 2, (child.y % 2) as u32 * PAGE / 2];
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| sample(&samples, quarter[0] + x / 2, quarter[1] + y / 2));
    }
}
