//! Peak CPU memory of a phone-sized player through a scripted session, against the
//! published timelapses: `cargo run --release -p wpa-player --example memory [base URL]`.
//!
//! It plays the chain the site plays (Eralyon's history, then the live archive) in a
//! 390×844 view at 3× (1170×2532 physical pixels), with the GPU slots and decoder budget
//! the phone gets, and counts every heap byte the player holds (natively: the decode
//! threads' buffers count too, where the web's workers have heaps of their own). The
//! GPU and the heat layers are left out. The session pans, zooms between levels,
//! plays both ways, scrubs back and forth across segment boundaries, and crosses from one
//! timelapse of the chain to the other and back. Each step runs frames until the pages
//! settle (or a timeout), as a visitor who waits for the map to load.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use wpa_codec::manifest::Manifest;
use wpa_player::camera::Camera;
use wpa_player::chain;
use wpa_player::gpu::Slots;
use wpa_player::loader::{Fetched, Loader};
use wpa_player::pages::{self, Beyond, Pages};
use wpa_player::playback::{Direction, Playback};
use wpa_player::view::Frame;

/// Every heap allocation, counted: the bytes held now and the most ever held.
struct Counting;

static HELD: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            let held = HELD.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
            PEAK.fetch_max(held, Ordering::Relaxed);
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) };
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let new = unsafe { System.realloc(ptr, layout, new_size) };
        if !new.is_null() {
            HELD.fetch_sub(layout.size(), Ordering::Relaxed);
            let held = HELD.fetch_add(new_size, Ordering::Relaxed) + new_size;
            PEAK.fetch_max(held, Ordering::Relaxed);
        }
        new
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A phone's screen in physical pixels: 390×844 points at 3×.
const POINTS: [f64; 2] = [390.0, 844.0];
/// Its physical pixels, at 3×.
const PHONE: [f64; 2] = [POINTS[0] * 3.0, POINTS[1] * 3.0];
/// A frame's time at 60 frames a second.
const FRAME: Duration = Duration::from_micros(16_667);
/// The longest a step waits for its pages to settle.
const SETTLE: Duration = Duration::from_secs(30);
/// Paris, a busy part of the canvas.
const PARIS: [f64; 2] = [1_036_000.0, 704_000.0];
const HOUR: f64 = 3_600_000.0;
const MB: f64 = (1 << 20) as f64;

struct Part {
    loader: Loader,
    pages: Pages,
    manifest: Manifest,
}

struct Session {
    parts: Vec<Part>,
    drawing: usize,
    camera: Camera,
    playback: Playback,
    /// Bytes every part's decoders may hold together.
    decoders: usize,
}

impl Session {
    /// One frame: take in what landed, advance playback by a frame, and draw the pages of
    /// the timelapse playing, as the app does.
    fn frame(&mut self) {
        for part in &mut self.parts {
            for fetched in part.loader.drain() {
                if let Some(error) = part.pages.receive(fetched) {
                    eprintln!("  {error}");
                }
            }
        }
        self.playback.advance(FRAME.as_secs_f64());
        let manifests: Vec<&Manifest> = self.parts.iter().map(|part| &part.manifest).collect();
        let t = self.playback.t as u64;
        let now = chain::playing(&manifests, t);
        if now != self.drawing {
            self.parts[self.drawing].pages.release_slots();
            self.drawing = now;
        }
        let frame = Frame::new(&self.camera, PHONE);
        let Part { loader, pages, manifest } = &mut self.parts[now];
        let lead = self.playback.lead(loader.latency());
        // As the app: the stand-in, and the look-ahead around the centre, as a phone has no pointer.
        let beyond = Beyond { stand_in: frame.stand_in(), finer: frame.finer(None), ..Beyond::default() };
        pages.table(&frame, None, &beyond, manifest.tiles, t, lead, loader, &mut |_, _, _, _| {});
        let (before, rest) = self.parts.split_at_mut(now);
        let (drawing, after) = rest.split_first_mut().expect("the part playing is in the chain");
        let others = before.iter_mut().chain(after).map(|part| &mut part.pages);
        pages::keep_decoders_within(&mut drawing.pages, others, self.decoders);
        std::thread::sleep(FRAME);
    }

    /// Frames until the pages in view have loaded and nothing is fetching. Past [`SETTLE`] the
    /// run stops, since its peak would be from an incomplete session.
    fn settle(&mut self) {
        let began = Instant::now();
        loop {
            self.frame();
            let part = &self.parts[self.drawing];
            if part.pages.settled() && part.pages.stalled() == 0 && !part.loader.busy() {
                return;
            }
            assert!(began.elapsed() <= SETTLE, "the view didn't load within {SETTLE:?}: the run is incomplete");
        }
    }

    fn frames(&mut self, n: usize) {
        (0..n).for_each(|_| self.frame());
    }

    fn report(&self, step: &str) {
        let decoders: usize = self.parts.iter().map(|part| part.pages.memory()).sum();
        let held = HELD.load(Ordering::Relaxed) as f64 / MB;
        let peak = PEAK.load(Ordering::Relaxed) as f64 / MB;
        println!("{step:<36} held {held:6.1} MB, decoders {:6.1} MB, peak {peak:6.1} MB", decoders as f64 / MB);
    }

    fn zoom(&mut self, zoom: f64) {
        self.camera = Camera { zoom, ..self.camera }.clamped(PHONE);
    }

    /// Scrub from the playhead `steps` times by `by` archive milliseconds, a pause on each.
    fn scrub(&mut self, by: f64, steps: usize) {
        for _ in 0..steps {
            self.playback.seek(self.playback.t + by);
            self.frames(6);
        }
        self.settle();
    }

    fn play(&mut self, direction: Direction, speed: f64, seconds: f64) {
        self.playback.set_speed(speed);
        self.playback.play(direction);
        self.frames((seconds / FRAME.as_secs_f64()) as usize);
        self.playback.playing = false;
        self.settle();
    }
}

fn main() -> anyhow::Result<()> {
    let base = std::env::args().nth(1).unwrap_or_else(|| "https://cdn.caelest.is".into());
    let sources = [format!("{base}/eralyon"), base.clone()];
    let slots = Slots::for_screen(PHONE);
    println!("{slots:?} for {PHONE:?}");
    let mut parts = Vec::new();
    for source in &sources {
        let mut loader = Loader::new(source, || {});
        loader.manifest();
        let manifest = loop {
            if let Some(Fetched::Manifest(manifest)) = loader.drain().pop() {
                break manifest?.ok_or_else(|| anyhow::anyhow!("no timelapse at {source}"))?;
            }
            std::thread::sleep(FRAME);
        };
        parts.push(Part { loader, pages: Pages::new(slots), manifest });
    }
    let (history_end, live_start) = (parts[0].manifest.end_ms as f64, parts[1].manifest.start_ms as f64);
    // A fixed stretch of the live archive, so runs on different days play the same history.
    let live = live_start + 72.0 * HOUR;
    let mut playback = Playback::new(parts[0].manifest.start_ms, parts[1].manifest.end_ms);
    playback.seek(live);
    let camera = Camera { center: PARIS, zoom: 1.0 / 2.1 }.clamped(PHONE);
    let decoders = pages::decoder_budget(POINTS, None);
    println!("decoders hold {} MB", decoders >> 20);
    let mut s = Session { parts, drawing: 1, camera, playback, decoders };

    // Levels 1 and 2 blended: the most colour pages a phone draws.
    s.settle();
    s.report("colour levels 1+2, paused");
    s.play(Direction::Forward, HOUR, 15.0);
    s.report("played forward 15 h");
    s.play(Direction::Backward, 6.0 * HOUR, 5.0);
    s.report("played backward 30 h");
    s.scrub(20.0 * 60_000.0, 30);
    s.scrub(-20.0 * 60_000.0, 30);
    s.report("scrubbed ±10 h in 20 min steps");
    for _ in 0..4 {
        let width = PHONE[0];
        s.camera.pan([-width, 0.0], PHONE);
        s.settle();
    }
    s.report("panned four screens east");
    // Just short of each switch of level a view draws the most pages: 1.95 and 3.9 canvas
    // pixels a screen pixel are the most of level 0 and of the colour levels.
    for zoom in [1.0 / 1.4, 1.0 / 1.95, 1.5, 1.0 / 3.9, 1.0 / 6.5, 1.0 / 2.1] {
        s.zoom(zoom);
        s.settle();
        s.scrub(30.0 * 60_000.0, 8);
        s.scrub(-30.0 * 60_000.0, 8);
        s.report(&format!("zoom {zoom:.3}, scrubbed ±4 h"));
    }
    s.play(Direction::Forward, HOUR, 10.0);
    s.report("played forward 10 h");
    // Across the chain: Eralyon's last days, then back to the live archive and over again.
    for round in 0..2 {
        s.playback.seek(history_end - 24.0 * HOUR);
        s.settle();
        s.scrub(2.0 * HOUR, 6);
        s.scrub(-2.0 * HOUR, 6);
        s.play(Direction::Forward, 6.0 * HOUR, 5.0);
        s.report(&format!("history, round {round}"));
        s.playback.seek(live);
        s.settle();
        s.scrub(20.0 * 60_000.0, 10);
        s.scrub(-20.0 * 60_000.0, 10);
        s.report(&format!("live again, round {round}"));
    }
    println!("peak {:.1} MB", PEAK.load(Ordering::Relaxed) as f64 / MB);
    Ok(())
}
