//! Rendering without a window: one frame of a timelapse to a PNG (`wpa-player --frame`),
//! and the render tests.

use std::path::Path;
use std::time::Duration;

use anyhow::Context;

use crate::app::fit_tiles;
use crate::camera::Camera;
use crate::chain;
use crate::gpu::{Map, MapGpu, Slots};
use crate::heat::Layers;
use crate::loader::{Fetched, Loader, RETRY};
use crate::pages::{Beyond, Pages};
use crate::heatmap::Heatmap;
use crate::playback::Lead;
use crate::theme;
use crate::view::Frame;

/// The offscreen target's format: plain 8-bit RGBA, so colours come back as sRGB bytes.
pub const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
/// How long to wait between checks on loading files.
const POLL: Duration = Duration::from_millis(2);
/// How long a render waits for what failed to load to come in on a retry, after the first
/// failure: three retries.
const GIVE_UP: Duration = Duration::from_secs(4 * RETRY.as_secs());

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
        gpu.refresh(&mut encoder);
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
            gpu.draw(&mut pass, [0, 0, size[0], size[1]]);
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
    let gpu = MapGpu::new(&headless.device, &headless.queue, FORMAT, &theme::NIGHT, Slots::MAX);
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
    gpu.set_palette(&manifest.palette);

    let (mut resident, mut heatmap) = (Pages::default(), Heatmap::default());
    // When something first failed to load, and the last failure.
    let mut failing: Option<(web_time::Instant, String)> = None;
    loop {
        for fetched in loader.drain() {
            let error = match fetched {
                trend @ (Fetched::TrendIndex(_) | Fetched::Trend(..)) => heatmap.trends.receive(trend),
                other => resident.receive(other),
            };
            if let Some(error) = error {
                eprintln!("wpa-player: {error}");
                let since = failing.take().map_or_else(web_time::Instant::now, |(since, _)| since);
                failing = Some((since, error));
            }
        }
        let table = resident.table(&view, None, &Beyond::default(), manifest.tiles, t, Lead::Still, &mut loader, &mut |page, slot, area, bytes| {
            gpu.write(page, slot, area, bytes)
        });
        heatmap.update(&layers, &view, t, &mut resident, &mut loader, &gpu);
        // What failed to load and waits to be fetched again keeps the render waiting.
        let retrying = resident.next_frame().is_some() || heatmap.trends.next_frame().is_some();
        if resident.settled() && heatmap.trends.settled() && !retrying && !loader.busy() {
            let (overlay, legend) = heatmap.update(&layers, &view, t, &mut resident, &mut loader, &gpu);
            if let Some(legend) = legend {
                eprintln!("{}: {} to {}", legend.title(), legend.label(0.0), legend.label(1.0));
            }
            gpu.set_frame(&view, &table, overlay);
            break;
        }
        if let Some((since, error)) = &failing
            && retrying
            && since.elapsed() >= GIVE_UP
        {
            anyhow::bail!("{error}");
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
    use crate::flash::Flashes;
    use crate::gpu::{Area, Overlay, entry, pack_area, upload_areas};
    use crate::pages::Flashed;
    use crate::theme::{DAY, NIGHT};
    use crate::view::Grid;
    use wpa_codec::{Decoder, PAGE_SAMPLES, SegmentWriter};
    use wpa_pyramid::{PAGE, PageId, TILE, sample_bytes};

    const PALETTE: [[u8; 4]; 6] =
        [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [250, 250, 250, 255], [9, 99, 199, 255]];
    const SIZE: [u32; 2] = [PAGE, PAGE];
    const SLOT: u32 = 3;
    const BACKGROUND: [u8; 4] = NIGHT.background.to_array();

    /// One GPU test at a time: devices opened and polled from parallel tests sometimes hang
    /// in the driver (seen with NVIDIA's on Athena).
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn gpu() -> Option<(std::sync::MutexGuard<'static, ()>, Headless, MapGpu)> {
        let turn = ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Ok(headless) = Headless::new() else {
            eprintln!("skipped: no GPU adapter");
            return None;
        };
        let gpu = MapGpu::new(&headless.device, &headless.queue, FORMAT, &NIGHT, Slots::MAX);
        gpu.set_palette(&PALETTE);
        Some((turn, headless, gpu))
    }

    /// A frame of `SIZE` pixels at `zoom` whose top left is `corner`'s canvas pixel, with
    /// `page` (one of the frame's finest pages) drawn from `entry` and nothing else.
    fn frame_of(gpu: &MapGpu, corner: (u32, u32), zoom: f64, page: PageId, entry: u32) {
        frame_with(gpu, corner, zoom, page, entry, Overlay::default());
    }

    /// [`frame_of`] with `overlay`.
    fn frame_with(gpu: &MapGpu, corner: (u32, u32), zoom: f64, page: PageId, entry: u32, overlay: Overlay) {
        let span = [0, 1].map(|i| f64::from(SIZE[i]) / zoom);
        let center = [f64::from(corner.0) + span[0] / 2.0, f64::from(corner.1) + span[1] / 2.0];
        let size = SIZE.map(f64::from);
        let view = Frame::new(&Camera { center, zoom }, size);
        let fine = &view.grids[0];
        assert_eq!(fine.level, page.level);
        let mut table = vec![0; view.grids.iter().map(Grid::cells).sum()];
        let i = fine.pages().position(|p| p == page).expect("the page is in view");
        table[i] = entry;
        gpu.set_frame(&view, &table, overlay);
    }

    fn assert_pixels(pixels: &[u8], expected: impl Fn(u32, u32) -> [u8; 4]) {
        for (i, pixel) in pixels.chunks(4).enumerate() {
            let (x, y) = (i as u32 % SIZE[0], i as u32 / SIZE[0]);
            assert_eq!(pixel, expected(x, y), "pixel ({x}, {y})");
        }
    }

    /// Before any page arrives, the grid is still visible over the street map or the theme.
    #[test]
    fn a_map_waiting_for_art_keeps_its_background_and_grid() {
        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        let page = PageId::new(0, 1036, 703);
        for (street, theme) in [(false, &NIGHT), (false, &DAY), (true, &DAY)] {
            gpu.set_theme(theme);
            gpu.set_see_through(street);
            let background = if street { [0; 4] } else { theme.background.to_array() };
            frame_of(&gpu, page.origin(), 1.0, page, 0);
            assert_pixels(&headless.render(&gpu, SIZE), |_, _| background);
            frame_with(&gpu, page.origin(), 1.0, page, 0, Overlay { grid: true, ..Default::default() });
            let pixels = headless.render(&gpu, SIZE);
            assert_ne!(&pixels[..4], &background);
            assert_eq!(&pixels[SIZE[0] as usize * 8 + 8..][..4], &background);
        }
    }

    /// At one screen pixel per canvas pixel, a frame at time t shows exactly the decoded
    /// level-0 page at t: after a whole-page upload, and after the rows a later seek
    /// reports. Unpainted canvas shows the background.
    #[test]
    fn a_rendered_frame_shows_the_decoded_page() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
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
        frame_of(&gpu,page.origin(), 1.0, page, entry(SLOT, 0));
        let colour = |state: &[u8], x: u32, y: u32| match state[(y * PAGE + x) as usize] {
            0 => BACKGROUND,
            index => PALETTE[index as usize],
        };

        decoder.seek(1_000);
        gpu.write(page, SLOT, Area::rows(0..PAGE), decoder.state());
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| colour(&first, x, y));

        let mut scratch = Vec::new();
        for area in upload_areas(&decoder.seek(2_000), 0) {
            let packed = pack_area(&area, 0, decoder.state(), &mut scratch);
            gpu.write(page, SLOT, area, packed);
        }
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| colour(&later, x, y));
    }

    /// A changed sample is white the moment it changes, partly so while it fades, even as the
    /// stamps' clock comes round, and its own colour after. Its neighbours never flash, and
    /// neither does a slot given to another page.
    #[test]
    fn a_change_flashes_white_and_fades() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let page = PageId::new(0, 1036, 703);
        gpu.write(page, SLOT, Area::rows(0..PAGE), &vec![1; PAGE_SAMPLES]);
        let mut flashes = Flashes::default();
        // The clock comes round every 5.1 s.
        let start = 5.0;
        let changed = |sample| Flashed { refilled: Vec::new(), changed: vec![((0, SLOT), vec![sample])] };
        let mut at = |now: f64, flashed: Flashed| {
            flashes.update(flashed, now, &gpu);
            let overlay = Overlay { flash: Flashes::now(now), ..Default::default() };
            frame_with(&gpu, page.origin(), 1.0, page, entry(SLOT, 0), overlay);
            headless.render(&gpu, SIZE).chunks(4).take(2).map(|p| p[1]).collect::<Vec<u8>>()
        };
        // Green, which the page's red has none of: how white each of the first two samples is.
        assert_eq!(at(start, changed(0)), [255, 0]);
        let fading: Vec<u8> = [0.1, 0.2, 0.3].iter().map(|s| at(start + s, Flashed::default())[0]).collect();
        assert!(255 > fading[0] && fading[0] > fading[1] && fading[1] > fading[2] && fading[2] > 0, "{fading:?}");
        assert_eq!(at(start + 0.6, Flashed::default()), [0, 0]);
        // Long after, its stamp would match the clock again.
        assert_eq!(at(start + 5.1, Flashed::default()), [0, 0]);
        // Painting that never stops keeps its page's stamps, but not the old ones.
        for tenth in 60..130 {
            let now = f64::from(tenth) / 10.0;
            let whites = at(now, changed(if tenth == 60 { 0 } else { 1 }));
            assert_eq!(whites[1], if tenth == 60 { 0 } else { 255 }, "at {now}");
            assert_eq!(whites[0] > 0, tenth < 65, "at {now}");
        }
        assert_eq!(at(13.0, Flashed { refilled: vec![(0, SLOT)], changed: Vec::new() }), [0, 0]);
    }

    /// Partial flash redraws match a whole-frame redraw bit-for-bit across start, same-tick
    /// refreshes, overlapping flashes, fade, a hitch past the fade duration, and turning off.
    #[test]
    fn partial_flash_redraw_matches_whole_frame() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let size = [256u32, 256];
        let page = PageId::new(0, 1036, 703);
        let base: Vec<u8> = (0..PAGE_SAMPLES).map(|i| ((i / 11 + i / 1000) % 5 + 1) as u8).collect();
        gpu.write(page, SLOT, Area::rows(0..PAGE), &base);
        let view = Frame::new(&Camera { center: [1_036_128.0, 703_128.0], zoom: 1.0 }, size.map(f64::from));
        let table: Vec<u32> = view.grids[0].pages().map(|p| if p == page { entry(SLOT, 0) } else { 0 }).collect();
        let mut flashes = Flashes::default();

        for _ in 0..2 {
            gpu.set_frame(&view, &table, Overlay::default());
            headless.render(&gpu, size);
        }

        let steps: &[(f64, Vec<u32>, bool)] = &[
            (5.00, vec![10 * PAGE + 20, 120 * PAGE + 180], true),
            (5.01, vec![], true),
            (5.10, vec![11 * PAGE + 22], true),
            (5.25, vec![], true),
            (5.52, vec![80 * PAGE + 90], true), // first flash expires while a new one starts
            (6.80, vec![], true),               // hitch past FADE clears remaining flashes
            (6.85, vec![50 * PAGE + 60], true),
            (6.90, vec![], false),              // turning flashes off clears immediately
        ];
        for (i, (now, samples, enabled)) in steps.iter().enumerate() {
            if *enabled {
                let changed = if samples.is_empty() { vec![] } else { vec![((0, SLOT), samples.clone())] };
                flashes.update(Flashed { refilled: Vec::new(), changed }, *now, &gpu);
            } else {
                flashes.stop(&gpu);
            }
            let overlay = Overlay {
                flash: if *enabled && flashes.any() { Flashes::now(*now) } else { 0.0 },
                ..Overlay::default()
            };
            gpu.set_frame(&view, &table, overlay);
            let partly = headless.render(&gpu, size);
            gpu.set_frame(&view, &table, Overlay { art: 0.5, ..overlay });
            gpu.set_frame(&view, &table, overlay);
            let whole = headless.render(&gpu, size);
            assert_eq!(partly, whole, "step {i} (t={now}, enabled={enabled}) diverged from whole redraw");
            gpu.set_frame(&view, &table, overlay);
            headless.render(&gpu, size);
        }
    }

    /// Five adjacent pages exercise all four lanes of a page-table vector and the first
    /// lane of the next. The last vector is only partly written.
    #[test]
    fn adjacent_pages_keep_their_own_slots_across_a_table_vector() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let size = [4 * PAGE + 1, 1];
        let view = Frame::new(&Camera { center: [2500.5, 500.5], zoom: 1.0 }, size.map(f64::from));
        let table: Vec<_> = view.grids[0].pages().enumerate().map(|(i, page)| {
            let slot = SLOT + i as u32;
            gpu.write(page, slot, Area::rows(500..501), &[i as u8 + 1; PAGE as usize]);
            entry(slot, 0)
        }).collect();
        gpu.set_frame(&view, &table, Overlay::default());
        let pixels = headless.render(&gpu, size);
        for (i, colour) in PALETTE[1..].iter().enumerate() {
            let at = i * PAGE as usize * 4;
            assert_eq!(&pixels[at..at + 4], colour, "page {i}");
        }
    }

    /// A frame that redraws only what was written since the last one looks exactly as it does
    /// drawn whole: magnified, between two levels, from stand-ins, and across the antimeridian.
    #[test]
    fn a_partly_redrawn_frame_looks_like_a_whole_one() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        // A small xorshift, so the writes land anywhere yet the same each run.
        let mut state = 0x2545_f491_u32;
        let mut random = |below: u32| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state % below
        };
        // Fractional sizes, as a zoomed page gives.
        let size = [700.4, 500.6];
        let pixels = size.map(|side: f64| side.round() as u32);
        let views = [([1_036_990.3, 703_995.7], 3.3), ([1_037_000.2, 704_000.0], 0.7), ([1.5, 704_321.0], 0.37)];
        for (center, zoom) in views {
            let view = Frame::new(&Camera { center, zoom }, size);
            // Every third page is still loading, drawn from its parent. A slot of each pool a page.
            let mut slots: Vec<PageId> = Vec::new();
            let table: Vec<u32> = view.grids.iter().flat_map(|grid| grid.pages()).enumerate().map(|(i, page)| {
                let (source, up) = if i % 3 == 2 { (page.parent().unwrap(), 1) } else { (page, 0) };
                let slot = slots.iter().position(|&other| other == source).unwrap_or_else(|| {
                    slots.push(source);
                    slots.len() - 1
                });
                entry(slot as u32, up)
            }).collect();
            let mut pages: Vec<Vec<u8>> = slots.iter().map(|page| vec![0; PAGE_SAMPLES * sample_bytes(page.level)]).collect();
            for (slot, page) in slots.iter().enumerate() {
                gpu.write(*page, slot as u32, Area::rows(0..PAGE), &pages[slot]);
            }
            // The second frame of a view that holds still is the first one kept.
            for _ in 0..2 {
                gpu.set_frame(&view, &table, Overlay::default());
                headless.render(&gpu, pixels);
            }
            for round in 0..12 {
                for (slot, page) in slots.iter().enumerate() {
                    let bytes = sample_bytes(page.level);
                    for _ in 0..8 {
                        let (x, y) = (random(PAGE - 40), random(PAGE - 40));
                        let area = Area { columns: x..x + 1 + random(40), rows: y..y + 1 + random(40) };
                        let colour = [random(256) as u8, random(256) as u8, random(256) as u8, 255];
                        for row in area.rows.clone() {
                            for column in area.columns.clone() {
                                let at = (row * PAGE + column) as usize * bytes;
                                let index = [1 + (colour[0] % 5)];
                                pages[slot][at..at + bytes].copy_from_slice(if bytes == 1 { &index } else { &colour });
                            }
                        }
                        let mut scratch = Vec::new();
                        let packed = pack_area(&area, page.level, &pages[slot], &mut scratch);
                        gpu.write(*page, slot as u32, area, packed);
                    }
                }
                gpu.set_frame(&view, &table, Overlay::default());
                let partly = headless.render(&gpu, pixels);
                // Another view between two of the same draws the second straight, whole.
                gpu.set_frame(&view, &table, Overlay { art: 0.5, ..Overlay::default() });
                gpu.set_frame(&view, &table, Overlay::default());
                let whole = headless.render(&gpu, pixels);
                let wrong = partly.chunks(4).zip(whole.chunks(4)).filter(|(a, b)| a != b).count();
                assert_eq!(wrong, 0, "zoom {zoom}, round {round}: stale pixels");
                gpu.set_frame(&view, &table, Overlay::default());
                headless.render(&gpu, pixels);
            }
        }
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
        let page = PageId::new(1, 518, 351);
        let samples = colour_page();
        gpu.write(page, SLOT, Area::rows(0..PAGE), &samples);
        frame_of(&gpu,page.origin(), 0.5, page, entry(SLOT, 0));
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| sample(&samples, x, y));
    }

    /// A level-0 page still loading is drawn from its parent: each parent sample fills the
    /// 2×2 canvas pixels it covers, from the parent's quarter that holds the child.
    #[test]
    fn a_missing_page_is_drawn_from_its_parent() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let child = PageId::new(0, 1037, 703);
        let parent = child.parent().unwrap();
        let samples = colour_page();
        gpu.write(parent, SLOT, Area::rows(0..PAGE), &samples);
        frame_of(&gpu,child.origin(), 1.0, child, entry(SLOT, 1));
        let quarter = [(child.x % 2) as u32 * PAGE / 2, (child.y % 2) as u32 * PAGE / 2];
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| sample(&samples, quarter[0] + x / 2, quarter[1] + y / 2));
    }

    /// Looking across the antimeridian, the world's east edge sits left of its west edge,
    /// seamlessly: the west edge's page from its slot, the east edge's from its parent's
    /// right half while it loads, though its column lies left of the world.
    #[test]
    fn the_map_wraps_across_the_antimeridian() {
        let Some((_turn, headless, gpu)) = gpu() else { return };
        let (east, west) = (PageId::new(0, 2047, 703), PageId::new(0, 0, 703));
        let parent = east.parent().unwrap();
        let parent_samples = colour_page();
        gpu.write(parent, SLOT, Area::rows(0..PAGE), &parent_samples);
        let indices: Vec<u8> = (0..PAGE_SAMPLES).map(|i| ((i / 7 + i / 1000) % 6) as u8).collect();
        gpu.write(west, SLOT + 1, Area::rows(0..PAGE), &indices);

        let view = Frame::new(&Camera { center: [0.0, 703_500.0], zoom: 1.0 }, SIZE.map(f64::from));
        let table: Vec<u32> = view.grids[0]
            .pages()
            .map(|page| match page {
                p if p == east => entry(SLOT, 1),
                p if p == west => entry(SLOT + 1, 0),
                _ => 0,
            })
            .collect();
        gpu.set_frame(&view, &table, Overlay::default());

        let half = PAGE / 2;
        assert_pixels(&headless.render(&gpu, SIZE), |x, y| {
            if x < half {
                sample(&parent_samples, half + (x + half) / 2, half + y / 2)
            } else {
                match indices[(y * PAGE + x - half) as usize] {
                    0 => BACKGROUND,
                    index => PALETTE[index as usize],
                }
            }
        });
    }

    /// With a street map under it, the canvas hands the browser the colour and alpha whose
    /// sRGB blend over the map's background looks as the canvas does without the map, in
    /// either theme: faint coverage, like a mip's one painted pixel in sixteen, stays as
    /// visible.
    #[test]
    fn faint_art_looks_the_same_over_the_street_map() {
        use crate::heat::linear_to_srgb;

        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        let page = PageId::new(1, 518, 351);
        // Columns of white, black, red and blue, covering a sixteenth, a quarter or half of
        // each pixel: premultiplied linear, as the colour slots hold it, sRGB-encoded.
        let colours = [[1.0, 1.0, 1.0], [0.0, 0.0, 0.0], [0.8, 0.05, 0.05], [0.02, 0.1, 0.9]];
        let samples: Vec<u8> = (0..PAGE_SAMPLES)
            .flat_map(|i| {
                let x = i as u32 % PAGE;
                let rgb: [f32; 3] = colours[(x % 4) as usize];
                let a = [1.0 / 16.0, 0.25, 0.5][(x / 4 % 3) as usize];
                let [r, g, b] = rgb.map(|c| (linear_to_srgb(c * a) * 255.0).round() as u8);
                [r, g, b, (a * 255.0).round() as u8]
            })
            .collect();
        gpu.write(page, SLOT, Area::rows(0..PAGE), &samples);
        for palette in [&NIGHT, &DAY] {
            gpu.set_theme(palette);
            gpu.set_see_through(false);
            frame_of(&gpu,page.origin(), 0.5, page, entry(SLOT, 0));
            let without = headless.render(&gpu, SIZE);
            gpu.set_see_through(true);
            frame_of(&gpu,page.origin(), 0.5, page, entry(SLOT, 0));
            let over = headless.render(&gpu, SIZE);
            // The browser's blend over the map's background: premultiplied, in sRGB bytes.
            let under = palette.background.to_array().map(|c| f32::from(c) / 255.0);
            for (i, (seen, want)) in over.chunks(4).zip(without.chunks(4)).take(PAGE as usize).enumerate() {
                let alpha = f32::from(seen[3]) / 255.0;
                for c in 0..3 {
                    let blended = f32::from(seen[c]) + under[c] * 255.0 * (1.0 - alpha);
                    assert!((blended - f32::from(want[c])).abs() <= 1.5, "pixel {i}: {seen:?} over {under:?} vs {want:?}");
                }
            }
        }
    }

    /// Art at half opacity is half art, half background, blended in linear light, in either
    /// theme; and over the street map the browser's blend gives the same look.
    #[test]
    fn faded_art_shows_the_background_through_it() {
        use crate::heat::{linear_to_srgb, srgb_to_linear};

        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        let page = PageId::new(0, 1036, 703);
        let indices: Vec<u8> = (0..PAGE_SAMPLES).map(|i| (i % PALETTE.len()) as u8).collect();
        gpu.write(page, SLOT, Area::rows(0..PAGE), &indices);
        let half = Overlay { art: 0.5, ..Overlay::default() };
        let linear = |c: [u8; 4]| c.map(|v| srgb_to_linear(f32::from(v) / 255.0));
        for palette in [&NIGHT, &DAY] {
            gpu.set_theme(palette);
            gpu.set_see_through(false);
            frame_with(&gpu,page.origin(), 1.0, page, entry(SLOT, 0), half);
            let without = headless.render(&gpu, SIZE);
            let background = linear(palette.background.to_array());
            for (i, seen) in without.chunks(4).take(PAGE as usize).enumerate() {
                let art = linear(PALETTE[i % PALETTE.len()]);
                let cover = if i % PALETTE.len() == 0 { 0.0 } else { 0.5 };
                for c in 0..3 {
                    let want = linear_to_srgb(art[c] * cover + background[c] * (1.0 - cover)) * 255.0;
                    assert!((f32::from(seen[c]) - want).abs() <= 1.0, "pixel {i}: {seen:?}, channel {c} wants {want}");
                }
            }

            gpu.set_see_through(true);
            frame_with(&gpu,page.origin(), 1.0, page, entry(SLOT, 0), half);
            let over = headless.render(&gpu, SIZE);
            let under = palette.background.to_array().map(|c| f32::from(c) / 255.0);
            for (i, (seen, want)) in over.chunks(4).zip(without.chunks(4)).take(PAGE as usize).enumerate() {
                let alpha = f32::from(seen[3]) / 255.0;
                for c in 0..3 {
                    let blended = f32::from(seen[c]) + under[c] * 255.0 * (1.0 - alpha);
                    assert!((blended - f32::from(want[c])).abs() <= 1.5, "pixel {i}: {seen:?} over {under:?} vs {want:?}");
                }
            }
        }
    }

    /// With a street map behind the canvas, turning on a heatmap must not reveal streets
    /// through painted pixels where there is no heat.
    #[test]
    fn heat_opacity_leaves_unheated_art_opaque() {
        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        let page = PageId::new(0, 1036, 703);
        gpu.write(page, SLOT, Area::rows(0..PAGE), &vec![1; PAGE_SAMPLES]);
        gpu.set_see_through(true);
        let overlay = Overlay {
            heat: Some(crate::heat::Heat::Activity),
            heat_opacity: 0.5,
            ..Overlay::default()
        };
        frame_with(&gpu, page.origin(), 1.0, page, entry(SLOT, 0), overlay);
        assert_eq!(&headless.render(&gpu, SIZE)[..4], &PALETTE[1]);
    }

    /// The GPU colours each area by the legend's ramp over the map, in either theme's
    /// ramp: changes per tile on a log scale to the legend's top; the overpaint share where
    /// an area has enough pixel changes, nothing where it has too few or none.
    #[test]
    fn heat_colours_areas_by_the_legends_ramp() {
        use crate::heat::{Heat, Legend, Window, areas_in_view, linear_to_srgb, ramp, srgb_to_linear};
        use crate::theme::Palette;
        use crate::trends::{CONTESTED_SUPPORT, HeatGrid};

        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        // Tiles 8 screen pixels wide; the view's top left at tile (1000, 700).
        let zoom = 8.0 / f64::from(TILE);
        let center = [0, 1].map(|i| [1_000.0, 700.0][i] * f64::from(TILE) + f64::from(SIZE[i]) / zoom / 2.0);
        let view = Frame::new(&Camera { center, zoom }, SIZE.map(f64::from));
        let (columns, rows) = areas_in_view(0, 1_000_000.0..1_125_000.0, 700_000.0..825_000.0);
        let width = columns.len();
        let texel = |tile: (i32, i32)| (tile.1 - rows.start) as usize * width + (tile.0 - columns.start) as usize;
        let mut texels = [vec![[0.0; 4]; width * rows.len()], vec![[0.0; 4]; width * rows.len()]];
        let (end, start) = (0.5, 0.25);
        let top = 100.0;
        // Tile (1001, 700): 40 changes in whole periods, 8 on the last day, 16 on the first.
        texels[0][texel((1001, 700))] = [40.0, 8.0, 16.0, 0.0];
        texels[0][texel((1003, 700))] = [top, 0.0, 0.0, 0.0];
        let mut grid = HeatGrid {
            heat: Heat::Activity,
            level: 0,
            columns: columns.clone(),
            rows: rows.clone(),
            texels: texels.clone(),
            end,
            start,
            legend: Legend { heat: Heat::Activity, window: Window::Week, top, per_pixel: false, since_ms: None },
            version: 0,
        };
        let table = vec![0; view.grids.iter().map(Grid::cells).sum()];
        let expected = |palette: &Palette, v: f32| {
            let background = palette.background.to_array().map(|c| srgb_to_linear(f32::from(c) / 255.0));
            let [r, g, b, a] = ramp(&palette.ramp, v);
            let rgb = [0, 1, 2].map(|i| background[i] + ([r, g, b][i] - background[i]) * a);
            let [r, g, b] = rgb.map(|c| (linear_to_srgb(c) * 255.0).round() as u8);
            [r, g, b, 255]
        };
        let at = |pixels: &[u8], tile: (u32, u32)| {
            let i = (((tile.1 - 700) * 8 + 4) * SIZE[0] + (tile.0 - 1000) * 8 + 4) as usize * 4;
            <[u8; 4]>::try_from(&pixels[i..i + 4]).unwrap()
        };
        let near = |actual: [u8; 4], expected: [u8; 4]| actual.iter().zip(expected).all(|(a, e)| a.abs_diff(e) <= 1);

        let full = Overlay { heat_opacity: 1.0, ..Overlay::default() };
        let counted = 40.0 + 8.0 * end + 16.0 * start;
        let activity = (1.0 + counted).ln() / (1.0f32 + top).ln();
        for palette in [&DAY, &NIGHT] {
            gpu.set_theme(palette);
            gpu.set_frame(&view, &table, Overlay { heat: Some(Heat::Activity), areas: Some(&grid), ..full });
            let pixels = headless.render(&gpu, SIZE);
            let busy = at(&pixels, (1001, 700));
            assert!(near(busy, expected(palette, activity)), "{busy:?} vs {:?}", expected(palette, activity));
            assert!(near(at(&pixels, (1003, 700)), expected(palette, 1.0)));
            assert_eq!(at(&pixels, (1002, 700)), palette.background.to_array(), "no changes, no heat");
        }

        texels[0][texel((1001, 700))] = [CONTESTED_SUPPORT, 0.0, 0.0, 0.0];
        texels[1][texel((1001, 700))] = [CONTESTED_SUPPORT / 4.0, 0.0, 0.0, 0.0];
        texels[0][texel((1003, 700))] = [CONTESTED_SUPPORT - 1.0, 0.0, 0.0, 0.0];
        texels[1][texel((1003, 700))] = [CONTESTED_SUPPORT - 1.0, 0.0, 0.0, 0.0];
        grid.heat = Heat::Contested;
        grid.texels = texels;
        grid.legend.top = 0.5;
        grid.version = 1;
        gpu.set_frame(&view, &table, Overlay { heat: Some(Heat::Contested), areas: Some(&grid), ..full });
        let pixels = headless.render(&gpu, SIZE);
        assert!(near(at(&pixels, (1001, 700)), expected(&NIGHT, 0.25 / 0.5)));
        assert_eq!(at(&pixels, (1003, 700)), BACKGROUND, "too few pixel changes for a share");
    }

    /// Resident branchless shader variants (`IndexedResident` and `MipsResident`) render
    /// bit-for-bit identical pixels to `Full` across page seams, opacity, and street-map alpha.
    #[test]
    fn resident_variants_match_full_shader() {
        use crate::gpu::Variant;

        let Some((_turn, headless, mut gpu)) = gpu() else { return };
        let size = [256u32, 256];
        for (i, (dx, dy)) in [(0, 0), (1, 0), (0, 1), (1, 1)].into_iter().enumerate() {
            let page = PageId::new(0, 1036 + dx, 703 + dy);
            let samples: Vec<u8> = (0..PAGE_SAMPLES).map(|p| ((p / 5 + p / 1000 + i) % PALETTE.len()) as u8).collect();
            gpu.write(page, SLOT + i as u32, Area::rows(0..PAGE), &samples);
        }
        let view_l0 = Frame::new(&Camera { center: [1_037_000.25, 704_000.75], zoom: 1.75 }, size.map(f64::from));
        let table_l0: Vec<u32> = view_l0.grids[0]
            .pages()
            .map(|p| entry(SLOT + u32::from((p.y - 703) * 2 + (p.x - 1036)), 0))
            .collect();
        for (see_through, art) in [(false, 1.0), (true, 1.0), (false, 0.5)] {
            gpu.set_see_through(see_through);
            gpu.set_frame(&view_l0, &table_l0, Overlay { art, ..Overlay::default() });
            assert_eq!(gpu.variant(), Variant::IndexedResident);
            let fast = headless.render(&gpu, size);
            gpu.set_variant(Variant::Full);
            let full = headless.render(&gpu, size);
            assert_eq!(fast, full, "IndexedResident mismatch (see_through={see_through}, art={art})");
        }

        let view_c = Frame::new(&Camera { center: [1_038_000.5, 704_000.5], zoom: 0.35 }, size.map(f64::from));
        let mut table_c = Vec::new();
        let mut next_slot = SLOT;
        for grid in &view_c.grids {
            for page in grid.pages() {
                let mut samples = colour_page();
                let bump = (next_slot * 37) as u8;
                for px in samples.chunks_exact_mut(4) {
                    if px[3] != 0 {
                        px[0] = px[0].wrapping_add(bump);
                    }
                }
                gpu.write(page, next_slot, Area::rows(0..PAGE), &samples);
                table_c.push(entry(next_slot, 0));
                next_slot += 1;
            }
        }
        for (see_through, art) in [(false, 1.0), (true, 1.0), (false, 0.5)] {
            gpu.set_see_through(see_through);
            gpu.set_frame(&view_c, &table_c, Overlay { art, ..Overlay::default() });
            assert_eq!(gpu.variant(), Variant::MipsResident);
            let fast = headless.render(&gpu, size);
            gpu.set_variant(Variant::Full);
            let full = headless.render(&gpu, size);
            assert_eq!(fast, full, "MipsResident mismatch (see_through={see_through}, art={art})");
        }
    }
}
