//! The player window: the map filling the window, and a control bar with play backward,
//! play forward, a timeline of activity to scrub, the current time and the playback speed.
//!
//! It plays a [`chain`] of timelapses as one timeline. Each snapshot line takes its
//! source's colour and the view names the archive for the page to credit.
//!
//! Keys: Space plays forward and Shift+Space backward (again: pause); J plays backward and
//! L forward (again: faster); K pauses; ← and → skip a second of viewing; [ and ] change the speed; H cycles the heatmap
//! (none, activity, contested); G toggles the tile grid.
//!
//! The page around it draws the rest of the interface (`apps/museum`): it talks to the
//! player through [`commands`], setting the [`Layers`] and reading back the view, the layers
//! and the heatmap's legend, and may put a basemap under the map, which shows through
//! unpainted canvas.

use eframe::egui::{self, Color32, CornerRadius, Id, Key, LayerId, Order, Pos2, Rect, Sense, Stroke, UiBuilder, Vec2};
use wpa_codec::manifest::{Manifest, TileBounds};
use wpa_pyramid::TILE;

use crate::camera::Camera;
use crate::chain;
use crate::commands::{self, Command, Place, View};
use crate::export::{Job, Source};
use crate::fly::Flight;
use crate::inertia::Inertia;
use crate::kept::Patch;
use crate::gpu::{Map, MapGpu, Slots};
use crate::flash::Flashes;
use crate::heat::{DAY_MS, Heat, Layers, Legend};
use crate::heatmap::Heatmap;
use crate::loader::{Fetched, Loader};
use crate::pages::{Beyond, Pages};
use crate::playback::{self, Direction, Playback, SPEEDS};
use crate::theme::{self, Fade, Palette};
use crate::timeline::Timeline;
use crate::view::Frame;

/// How far one notch of scroll zooms.
const SCROLL_ZOOM: f32 = 0.0025;
/// The control bar's height in points; the page keeps clear of it (`BAR` in its
/// `+page.svelte`).
const BAR_HEIGHT: f32 = 76.0;
/// Below this width in points, as on a phone held upright, the bar stacks, `STACKED_BAR_HEIGHT`
/// tall: the time at the right, the timeline across the whole width, then the fit button at
/// the left and the transport centred. The page matches both (`STACKED_BELOW` and
/// `STACKED_BAR` in its `+page.svelte`).
const STACKED_BELOW: f32 = 600.0;
const STACKED_BAR_HEIGHT: f32 = 140.0;
/// Points left for the timeline and the time below which the time drops its year, seconds
/// and zone.
const NARROW_BAR: f32 = 400.0;
/// Points the full time needs in a stacked bar.
const FULL_TIME: f32 = 180.0;
/// Time an export may take of each frame the player draws, so the map stays usable while it
/// runs; a large frame's encoding can run past it.
const EXPORT_BUDGET: std::time::Duration = std::time::Duration::from_millis(25);

/// Seconds of viewing one frame moves playback on at most: the first frame after the browser
/// stopped drawing (a hidden tab, an embed scrolled away) carries on where playback was.
const MAX_STEP: f64 = 1.0;

/// The embedded view the page's basemap shows in.
fn basemap_id() -> Id {
    Id::unique("basemap")
}

/// One timelapse of the chain: its files and its pages.
struct Part {
    /// Where it is: a directory or a URL.
    source: String,
    loader: Loader,
    pages: Pages,
    heatmap: Heatmap,
    manifest: Option<Manifest>,
    /// Its source holds no timelapse, so it drops out of the chain.
    missing: bool,
}

impl Part {
    /// The timelapse at `source`, its manifest asked for, drawn into pools of `slots`.
    fn new(source: &str, ctx: &egui::Context, slots: Slots) -> Self {
        let ctx = ctx.clone();
        let mut loader = Loader::new(source, move || ctx.request_repaint());
        loader.manifest();
        Self {
            source: source.to_owned(),
            loader,
            pages: Pages::new(slots),
            heatmap: Heatmap::default(),
            manifest: None,
            missing: false,
        }
    }
}

/// A pinned moment shares the playhead's camera, but each decoder and texture slot
/// can only show one time. Allocate the second set only while comparing.
struct PinnedMap {
    source: String,
    loader: Loader,
    pages: Pages,
    gpu: Box<dyn Map>,
}

impl PinnedMap {
    fn new(part: &Part, backend: &eframe::Frame, palette: &Palette, slots: Slots) -> Self {
        let gpu: Box<dyn Map> = match backend.wgpu_render_state() {
            Some(render) => Box::new(MapGpu::new(&render.device, &render.queue, render.target_format, palette, slots)),
            #[cfg(target_arch = "wasm32")]
            None => Box::new(crate::gl::MapGl::new(backend.gl().expect("WebGL2").clone(), palette, slots)),
            #[cfg(not(target_arch = "wasm32"))]
            None => unreachable!("native player uses wgpu"),
        };
        gpu.set_palette(&part.manifest.as_ref().expect("a chained part has a manifest").palette);
        Self { source: part.source.clone(), loader: part.loader.for_comparison(), pages: Pages::new(slots), gpu }
    }

    /// Draws the map at `at` into `clip`. Whether pages are still loading.
    #[allow(clippy::too_many_arguments)]
    fn draw(&mut self, ui: &egui::Ui, frame: &Frame, clip: Rect, tiles: TileBounds, at: u64, layers: Layers, background: Color32) -> bool {
        for fetched in self.loader.drain() {
            if let Some(error) = self.pages.receive(fetched) {
                eprintln!("wpa-player: {error}");
            }
        }
        let beyond = Beyond { stand_in: frame.stand_in(), ..Beyond::default() };
        let gpu = &*self.gpu;
        let mut write = |page, slot, area, bytes: &[u8]| gpu.write(page, slot, area, bytes);
        let table = self.pages.table(frame, None, &beyond, tiles, at, playback::Lead::Still, &mut self.loader, &mut write);
        gpu.set_frame(frame, &table, crate::gpu::Overlay { art: layers.art, grid: layers.grid, ..Default::default() });
        paint_map(ui, gpu, clip, background);
        if self.loader.busy() {
            ui.ctx().request_repaint();
        }
        if let Some(after) = self.pages.next_frame() {
            ui.ctx().request_repaint_after(after);
        }
        self.pages.waiting() > 0 || self.pages.stalled() > 0
    }
}

/// Keep one viewport for both sides. Only the scissor changes as the divider moves.
/// Every pixel of `clip` is written: by the map, or with `background` until its shaders are
/// ready.
fn paint_map(ui: &egui::Ui, gpu: &dyn Map, clip: Rect, background: Color32) {
    let painter = ui.painter().with_clip_rect(clip);
    if !clip.is_positive() {
        // egui leaves the paint out, and Compare's other side may draw over where this was.
        gpu.hidden();
        return;
    }
    let Some(paint) = gpu.paint(ui.max_rect()) else {
        painter.rect_filled(clip, CornerRadius::ZERO, background);
        ui.ctx().request_repaint();
        return;
    };
    painter.add(paint);
    if gpu.unready() {
        ui.ctx().request_repaint();
    }
}

/// The pixels of `map` that `shapes` draw over, but for the maps themselves.
fn drawn_over(map: Rect, shapes: &[egui::epaint::ClippedShape], pixels_per_point: f32) -> Vec<Patch> {
    let over = shapes.iter().filter(|shape| !matches!(shape.shape, egui::Shape::Callback(_)));
    over.filter_map(|shape| {
        let clip = shape.clip_rect.intersect(map);
        if !clip.is_positive() {
            return None;
        }
        // A pixel more all round, for the feathered edges.
        let rect = shape.shape.visual_bounding_rect().expand(1.0 / pixels_per_point).intersect(clip);
        let [left, top] = [rect.left() - map.left(), rect.top() - map.top()].map(|v| (v * pixels_per_point).floor() as u32);
        let [right, bottom] = [rect.right() - map.left(), rect.bottom() - map.top()].map(|v| (v * pixels_per_point).ceil() as u32);
        rect.is_positive().then(|| [left, top, right - left, bottom - top])
    })
    .collect()
}

/// Where the playhead stands to the moment the player opened on.
#[derive(Clone, Copy, PartialEq)]
enum Opened {
    /// Nothing has drawn yet.
    Loading,
    /// On it still.
    At(f64),
    Left,
}

pub struct PlayerApp {
    /// Oldest first. Once every manifest has loaded or turned out missing, only the loaded
    /// remain, and playback starts.
    parts: Vec<Part>,
    /// Timelapses built from someone else's archive, out of the chain while `archives` is
    /// off. It's on until the page turns it off, so the desktop player plays every source.
    set_aside: Vec<Part>,
    /// Sources of timelapses built from someone else's archive, fetched only once `archives`
    /// turns on, which starts off while there are any.
    later: Vec<String>,
    archives: bool,
    /// What the page last asked of `archives`, applied before the next frame draws.
    asked_archives: Option<bool>,
    sources: String,
    /// The part whose pages are in the GPU's slots.
    drawing: usize,
    /// The last moment drawn from those slots, held while the next recording loads.
    drawn_at: Option<u64>,
    /// Bytes every part's decoders may hold together, unless the pages in view alone hold more.
    decoders: usize,
    gpu: Box<dyn Map>,
    comparison: Option<commands::Comparison>,
    pinned: Option<PinnedMap>,
    error: Option<String>,
    camera: Option<Camera>,
    /// The camera's flight to a place the page asked for, and when it began (egui time).
    flight: Option<(Flight, f64)>,
    /// The map carrying on after a drag let go of it while moving.
    inertia: Inertia,
    /// The clock, once the manifests say how long the timeline is.
    playback: Option<Playback>,
    /// The moment the map first drew, until the playhead leaves it ([`playback::Lead::Opened`]).
    opened_at: Opened,
    /// Whether a pointer or finger has been over the map.
    reached: bool,
    /// Where this frame paints the map, over every pixel there; `None` before there is one.
    map_drawn: Option<Rect>,
    /// What is drawn over the timelapse: the page sets it, keys change it.
    layers: Layers,
    flashes: Flashes,
    /// How to read the heatmap on screen, if one is.
    legend: Option<Legend>,
    /// The control bar's timeline: what stretch of the archive it shows.
    timeline: Timeline,
    /// The export the page asked for, while it runs.
    export: Option<Job>,
    /// The colours drawn in: the theme's, or partway to it while a change fades.
    shown: Palette,
    fade: Option<Fade>,
    /// Whether egui's widgets are in the pixel style ([`theme::restyle`]).
    pixel: bool,
}

impl PlayerApp {
    /// A player for the timelapses at `sources`, oldest first: directories, or URLs. One
    /// that holds no timelapse is left out. Those at `later`, built from someone else's
    /// archive, are fetched once the page shows them. Pages draw into pools of `slots`, and
    /// their decoders hold `decoders` bytes ([`crate::pages::decoder_budget`]).
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        sources: &[String],
        later: &[String],
        slots: Slots,
        decoders: usize,
    ) -> Self {
        let palette = theme::palette(commands::theme());
        let gpu: Box<dyn Map> = match &cc.wgpu_render_state {
            Some(render) => Box::new(MapGpu::new(&render.device, &render.queue, render.target_format, palette, slots)),
            #[cfg(target_arch = "wasm32")]
            None => Box::new(crate::gl::MapGl::new(cc.gl.clone().expect("the player draws with wgpu or WebGL2"), palette, slots)),
            #[cfg(not(target_arch = "wasm32"))]
            None => panic!("the player draws with wgpu"),
        };
        theme::add_pixel_font(&cc.egui_ctx);
        theme::restyle(&cc.egui_ctx, commands::theme(), palette);
        // The page's theme, not the system's: night until the page sets one.
        cc.egui_ctx.set_theme(commands::theme());
        commands::attach(&cc.egui_ctx);
        Self {
            parts: sources.iter().map(|source| Part::new(source, &cc.egui_ctx, slots)).collect(),
            set_aside: Vec::new(),
            later: later.to_vec(),
            archives: later.is_empty(),
            asked_archives: None,
            sources: sources.join(", "),
            drawing: 0,
            drawn_at: None,
            decoders,
            gpu,
            comparison: None,
            pinned: None,
            error: None,
            camera: None,
            flight: None,
            inertia: Inertia::default(),
            playback: None,
            opened_at: Opened::Loading,
            reached: false,
            map_drawn: None,
            layers: Layers::default(),
            flashes: Flashes::default(),
            legend: None,
            timeline: Timeline::default(),
            export: None,
            shown: *theme::palette(commands::theme()),
            fade: None,
            pixel: commands::pixel(),
        }
    }

    fn take_fetched(&mut self, ctx: &egui::Context) {
        let mut landed = false;
        for part in &mut self.parts {
            for fetched in part.loader.drain() {
                match fetched {
                    Fetched::Manifest(Ok(manifest)) => {
                        part.missing = manifest.is_none();
                        part.manifest = manifest;
                        landed = true;
                    }
                    Fetched::Manifest(Err(error)) if self.playback.is_some() => {
                        // Keep playing. Turning Other archives back on retries the failed source.
                        eprintln!("wpa-player: {error:#}");
                        self.later.push(part.source.clone());
                        part.missing = true;
                        landed = true;
                    }
                    Fetched::Manifest(Err(error)) => {
                        let message = format!("{error:#}");
                        commands::fail(&message);
                        self.error = Some(message);
                    }
                    trend @ (Fetched::TrendIndex(_) | Fetched::Trend(..)) => {
                        if let Some(error) = part.heatmap.trends.receive(trend) {
                            eprintln!("wpa-player: {error}");
                        }
                    }
                    other => {
                        if let Some(error) = part.pages.receive(other) {
                            eprintln!("wpa-player: {error}");
                        }
                    }
                }
            }
        }
        // A timelapse asked for once playing joins the chain as its manifest lands.
        if self.playback.is_some() && landed {
            self.parts.retain(|part| !part.missing);
            self.rechain();
        }
        if self.playback.is_some() || !self.parts.iter().all(|part| part.manifest.is_some() || part.missing) {
            return;
        }
        self.parts.retain(|part| part.manifest.is_some());
        if self.parts.is_empty() {
            // A missing live recording leaves no first frame to trigger deferred history.
            if !self.later.is_empty() && commands::archives_requested() {
                self.show_archives(true, ctx);
                return;
            }
            let message = format!("There's no timelapse at {}.", self.sources);
            commands::fail(&message);
            self.error = Some(message);
            return;
        }
        self.arrange();
        let chain = manifests(&self.parts);
        let [start, end] = chain::bounds(&chain);
        self.drawing = chain::playing(&chain, start);
        self.gpu.set_palette(&chain[self.drawing].palette);
        self.playback = Some(Playback::new(start, end));
    }

    /// Chains the timelapses built from someone else's archive before the archive's own when
    /// `archives` is on, and sets them aside when it's off, unless they're all there is. Those
    /// whose manifest is still loading go last, out of the chain's way.
    fn arrange(&mut self) {
        let mut all: Vec<Part> = self.set_aside.drain(..).chain(self.parts.drain(..)).collect();
        all.sort_by_key(|part| part.manifest.as_ref().map_or(u64::MAX, |manifest| manifest.start_ms));
        let credited = |part: &Part| part.manifest.as_ref().is_some_and(|manifest| manifest.source.is_some());
        if !self.archives && !all.iter().all(credited) {
            let (aside, kept) = all.into_iter().partition(credited);
            (self.set_aside, all) = (aside, kept);
        }
        self.parts = all;
    }

    /// Shows or sets aside the timelapses built from someone else's archive, fetching those
    /// not fetched yet.
    fn show_archives(&mut self, shown: bool, ctx: &egui::Context) {
        // Off and on can arrive in one frame. Still retry a failed manifest.
        if shown == self.archives && (!shown || self.later.is_empty()) {
            return;
        }
        self.archives = shown;
        if shown {
            let (later, slots) = (std::mem::take(&mut self.later), self.gpu.slots());
            self.parts.extend(later.iter().map(|source| Part::new(source, ctx, slots)));
        }
        if self.playback.is_some() {
            self.rechain();
        }
    }

    /// Chains the timelapses anew. The playhead stays where it was, within the timeline
    /// that's left.
    fn rechain(&mut self) {
        let drawing = self.parts[self.drawing].source.clone();
        self.arrange();
        let chain = manifests(&self.parts);
        let [start, end] = chain::bounds(&chain).map(|ms| ms as f64);
        let playback = self.playback.as_mut().expect("checked above");
        playback.set_bounds(start, end);
        self.drawing = chain::playing(&chain, playback.t as u64);
        // Adding earlier dates shifts the index of the live recording. Its tiles
        // are still on screen and should stay sharp while the timeline expands.
        if self.parts[self.drawing].source == drawing {
            return;
        }
        self.gpu.set_palette(&chain[self.drawing].palette);
        self.drawn_at = None;
        if let Some(part) = self.parts.iter_mut().chain(&mut self.set_aside).find(|part| part.source == drawing) {
            part.pages.release_slots();
            part.heatmap.release_slots();
        }
    }

    /// Keyboard control of playback. While snapshots play, the arrows step from one to the
    /// next.
    fn keys(&mut self, ui: &egui::Ui) {
        let Some(p) = &mut self.playback else { return };
        let chain = manifests(&self.parts);
        if ui.ctx().egui_wants_keyboard_input() {
            return;
        }
        let layers = &mut self.layers;
        ui.input(|i| {
            if i.key_pressed(Key::H) {
                layers.heat = match layers.heat {
                    None => Some(Heat::Activity),
                    Some(Heat::Activity) => Some(Heat::Contested),
                    Some(Heat::Contested) => None,
                };
            }
            if i.key_pressed(Key::G) {
                layers.grid = !layers.grid;
            }
            if i.key_pressed(Key::Space) {
                p.play_or_pause(if i.modifiers.shift { Direction::Backward } else { Direction::Forward });
            }
            if i.key_pressed(Key::J) {
                p.play(Direction::Backward);
            }
            if i.key_pressed(Key::K) {
                p.playing = false;
            }
            if i.key_pressed(Key::L) {
                p.play(Direction::Forward);
            }
            if i.key_pressed(Key::ArrowLeft) {
                match chain::step(&chain, p.t, false) {
                    Some(t) => p.seek(t),
                    None => p.skip(-1.0),
                }
            }
            if i.key_pressed(Key::ArrowRight) {
                match chain::step(&chain, p.t, true) {
                    Some(t) => p.seek(t),
                    None => p.skip(1.0),
                }
            }
            if i.key_pressed(Key::OpenBracket) {
                p.slower();
            }
            if i.key_pressed(Key::CloseBracket) {
                p.faster();
            }
        });
    }

    /// The control bar: reverse, play or pause, the speed,
    /// the timeline and its fit button, and the time at the playhead. `stacked` as the
    /// window is narrower than [`STACKED_BELOW`], they stack: the time, the timeline, then
    /// the buttons.
    fn controls(&mut self, ui: &mut egui::Ui, palette: &Palette, stacked: bool) {
        let Some(p) = &mut self.playback else { return };
        let chain = manifests(&self.parts);
        // While snapshots play, the playhead sits on the one the map shows.
        let shown = chain::shown(&chain, p.t);
        let full = format_time(shown as u64);
        // `MM-DD HH:MM`, where the full time doesn't fit.
        let short = full.get(5..16).unwrap_or(&full);
        let timeline = &mut self.timeline;
        if stacked {
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Min), |ui| {
                time_label(ui, palette, if ui.available_width() < FULL_TIME { short } else { &full });
            });
            if let Some(t) = timeline.show(ui, palette, &chain, shown, p.playing) {
                p.seek(chain::snap(&chain, t));
            }
            // The fit button at the left and the transport centred, each in its own part of
            // the row.
            let (_, row) = ui.allocate_space(Vec2::new(ui.available_width(), BUTTON));
            let in_row = |rect| UiBuilder::new().max_rect(rect).layout(egui::Layout::left_to_right(egui::Align::Center));
            ui.scope_builder(in_row(row), |ui| timeline.fit(ui, palette, &chain));
            let centre = Rect::from_center_size(row.center(), Vec2::new(TRANSPORT, BUTTON));
            ui.scope_builder(in_row(centre), |ui| transport(ui, palette, p));
            return;
        }
        ui.horizontal_centered(|ui| {
            transport(ui, palette, p);
            ui.add_space(12.0);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                time_label(ui, palette, if ui.available_width() < NARROW_BAR { short } else { &full });
                ui.add_space(8.0);
                timeline.fit(ui, palette, &chain);
                ui.add_space(4.0);
                if let Some(t) = timeline.show(ui, palette, &chain, shown, p.playing) {
                    p.seek(chain::snap(&chain, t));
                }
            });
        });
    }

    fn map(&mut self, ui: &mut egui::Ui, palette: &Palette, backend: &eframe::Frame) {
        let rect = ui.max_rect();
        // The map takes the pointer in a layer in front of the basemap's embedded view, so egui
        // keeps the input where the basemap shows through.
        let input = UiBuilder::new().layer_id(LayerId::new(Order::Middle, Id::unique("map input"))).max_rect(rect);
        let response = ui.scope_builder(input, |ui| ui.allocate_rect(rect, Sense::click_and_drag())).inner;
        self.map_drawn = None;
        let Some(playback) = &mut self.playback else {
            ui.painter().rect_filled(rect, CornerRadius::ZERO, palette.background);
            // While it loads the page shows its throbber here.
            if let Some(text) = &self.error {
                ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, text, theme::font(14.0), palette.muted);
            }
            return;
        };
        let chain = manifests(&self.parts);
        let ppp = f64::from(ui.ctx().pixels_per_point());
        let size = [f64::from(rect.width()) * ppp, f64::from(rect.height()) * ppp];
        let camera = self.camera.get_or_insert_with(|| fit_tiles(chain::tiles(&chain), size));

        let now_s = ui.input(|i| i.time);
        for command in commands::drain() {
            match command {
                Command::FlyTo { place, animate } => {
                    self.inertia.stop();
                    let to = place.camera(ppp).clamped(size);
                    self.flight = animate.then(|| (Flight::new(*camera, to, size), now_s));
                    if !animate {
                        *camera = to;
                    }
                }
                Command::Seek(t) => playback.seek(chain::snap(&chain, t)),
                Command::ReturnTo(t) => playback.seek(t),
                Command::StartComparison => {
                    playback.playing = false;
                    self.layers.heat = None;
                    // Across a gap, rounding yesterday to the nearest snapshot can give us
                    // today's picture on both sides. Step between recorded moments instead.
                    let t = playback.t;
                    let at = chain::step(&chain, t, false)
                        .or_else(|| chain::step(&chain, t, true))
                        .unwrap_or_else(|| {
                            let day = DAY_MS as f64;
                            if t == playback.start {
                                (t + day).min(playback.end)
                            } else {
                                chain::shown(&chain, (t - day).max(playback.start))
                            }
                        });
                    self.comparison = Some(commands::Comparison { at, split: 0.5, pinned_left: true });
                }
                Command::Compare(comparison) => {
                    self.comparison = comparison.map(|pin| commands::Comparison {
                        at: chain::snap(&chain, pin.at),
                        ..pin
                    });
                    if self.comparison.is_some() {
                        self.layers.heat = None;
                    }
                }
                Command::SetPlaying(playing) => {
                    if playing != playback.playing {
                        playback.toggle();
                    }
                }
                Command::SetSpeed(speed) => playback.set_speed(speed),
                Command::Loop { from, to } => playback.set_span(from, to),
                Command::SetLayers(layers) => self.layers = layers,
                // The chain changes before the next frame, so ask for one.
                Command::SetArchives(shown) => {
                    self.asked_archives = Some(shown);
                    ui.ctx().request_repaint();
                }
                Command::Export(export) => {
                    if let Some(job) = self.export.take() {
                        job.cancel();
                    }
                    let sources = self.parts.iter().filter_map(|part| {
                        let manifest = part.manifest.clone()?;
                        Some(Source { base: part.source.clone(), manifest })
                    });
                    let ctx = ui.ctx().clone();
                    self.export = Job::start(export, sources.collect(), move || ctx.request_repaint());
                }
                Command::CancelExport => {
                    if let Some(job) = self.export.take() {
                        job.cancel();
                    }
                }
            }
        }
        let t = playback.t as u64;
        let jumped = playback.take_jump();
        let now = chain::playing(&chain, t);
        let shown = chain::shown(&chain, playback.t);
        if let Some((flight, began)) = &self.flight {
            *camera = flight.at(now_s - began).clamped(size);
            ui.ctx().request_repaint();
        }
        if self.flight.as_ref().is_some_and(|(flight, began)| now_s - began >= flight.seconds) {
            self.flight = None;
        }

        // Dragging or zooming takes the camera back from a flight or a throw. Letting go of a
        // moving map throws it on.
        let dt = f64::from(ui.input(|i| i.stable_dt));
        // A pinch moves and zooms the map by its fingers' centre, so the map point under the
        // centre stays there; the pointer follows only the first finger.
        let pinch = ui.input(|i| i.multi_touch());
        if response.dragged() {
            self.flight = None;
            let d = pinch.map_or(response.drag_delta(), |touch| touch.translation_delta);
            let delta = [f64::from(d.x) * ppp, f64::from(d.y) * ppp];
            self.inertia.drag(now_s, dt, delta);
            camera.pan(delta, size);
        } else if response.drag_stopped() {
            self.inertia.release(now_s);
        } else if let Some(delta) = self.inertia.step(dt) {
            camera.pan(delta, size);
            ui.ctx().request_repaint();
        }
        // Where a zoom holds still, in physical pixels of the map: a pinch's centre, else the
        // pointer over the map. The pages loaded ahead gather there too.
        let anchor = response.hover_pos().map(|pointer| {
            let p = pinch.map_or(pointer, |touch| touch.center_pos);
            [p.x - rect.left(), p.y - rect.top()].map(|v| f64::from(v) * ppp)
        });
        self.reached |= anchor.is_some();
        if let Some(at) = anchor {
            let (scroll, spread) = ui.input(|i| (i.smooth_scroll_delta.y, i.zoom_delta()));
            let factor = f64::from(spread * (scroll * SCROLL_ZOOM).exp());
            if factor != 1.0 {
                self.flight = None;
                self.inertia.stop();
                camera.zoom_at(factor, at, size);
            }
        }
        // A resized window can leave the view past the limits.
        *camera = camera.clamped(size);

        let basemap = commands::basemap().is_some();
        if basemap {
            // The map below writes every pixel, so egui needn't clear the view's rect.
            egui::EmbeddedView::new(basemap_id()).clear(false).show_in(ui, rect);
        }
        self.gpu.set_see_through(basemap);

        let frame = Frame::new(camera, size);
        let mut active = rect;
        let mut pin_loading = false;
        let mut pin_credit = None;
        if self.layers.heat.is_some() {
            self.comparison = None;
        }
        if let Some(pin) = &mut self.comparison {
            pin.at = pin.at.clamp(playback.start, playback.end);
            let at = pin.at as u64;
            pin_credit = chain::credit(&chain, at).cloned();
            let part = &self.parts[chain::playing(&chain, at)];
            let manifest = part.manifest.as_ref().expect("a chained part has a manifest");
            let pinned = self.pinned.get_or_insert_with(|| PinnedMap::new(part, backend, palette, self.gpu.slots()));
            if pinned.source != part.source {
                pinned.source.clone_from(&part.source);
                pinned.loader = part.loader.for_comparison();
                pinned.pages = Pages::new(pinned.gpu.slots());
                pinned.gpu.set_palette(&manifest.palette);
            }
            pinned.gpu.set_theme(palette);
            pinned.gpu.set_see_through(basemap);
            let mut clip = rect;
            let divider = rect.left() + rect.width() * pin.split;
            if pin.pinned_left {
                clip.max.x = divider;
                active.min.x = divider;
            } else {
                clip.min.x = divider;
                active.max.x = divider;
            }
            pin_loading = pinned.draw(ui, &frame, clip, manifest.tiles, at, self.layers, palette.background);
        } else {
            self.pinned = None;
        }
        // Keep the old image aligned with the camera until the incoming recording
        // can draw. A seek back to the current recording cancels the switch.
        let mut held = None;
        if matches!(self.opened_at, Opened::At(at) if at != playback.t) {
            self.opened_at = Opened::Left;
        }
        let mut lead = playback.lead(self.parts[now].loader.latency());
        if lead == playback::Lead::Still && self.opened_at != Opened::Left {
            lead = playback::Lead::Opened;
        }
        if now != self.drawing {
            let incoming = &mut self.parts[now];
            let manifest = incoming.manifest.as_ref().expect("a chained part has a manifest");
            if let Some(previous) = self.drawn_at
                && !incoming.pages.prepare_handoff(&frame, manifest.tiles, t, lead, &mut incoming.loader)
            {
                held = Some(previous);
                lead = playback::Lead::Still;
                if let Some(after) = incoming.pages.next_frame() {
                    ui.ctx().request_repaint_after(after);
                }
            } else {
                self.gpu.set_palette(&manifest.palette);
                let part = &mut self.parts[self.drawing];
                part.pages.release_slots();
                part.heatmap.release_slots();
                self.drawing = now;
            }
        }
        let draw_t = held.unwrap_or(t);
        let landing = self.flight.as_ref().map(|(flight, _)| Frame::new(&flight.destination().clamped(size), size));
        // Stand in for where the view is headed, the place a flight lands, else here; load
        // ahead around the zoom's anchor, unless flying.
        let beyond = Beyond {
            stand_in: landing.as_ref().unwrap_or(&frame).stand_in(),
            finer: if landing.is_some() { Vec::new() } else { frame.finer(anchor) },
            untouched: !self.reached,
        };
        let sources = self.parts.iter().filter(|part| part.manifest.is_some()).map(|part| part.source.clone()).collect();
        let Part { loader, pages, heatmap, manifest, .. } = &mut self.parts[self.drawing];
        let manifest = manifest.as_ref().expect("a chained part has a manifest");
        let credit = manifest.source.as_ref().map(|source| source.at(draw_t).clone()).or(pin_credit);
        let tiles = manifest.tiles;
        let gpu = &*self.gpu;
        let mut write = |page, slot, area, bytes: &[u8]| gpu.write(page, slot, area, bytes);
        pages.flash(self.layers.flash, jumped);
        let table = pages.table(&frame, landing.as_ref(), &beyond, tiles, draw_t, lead, loader, &mut write);
        self.drawn_at = table.iter().any(|&entry| entry != 0).then_some(draw_t);
        // A link's own seek and speed come before the first picture.
        if self.opened_at == Opened::Loading && self.drawn_at.is_some() {
            self.opened_at = Opened::At(playback.t);
        }
        let flashed = pages.take_flashed();
        let (mut overlay, legend) = heatmap.update(&self.layers, &frame, draw_t, pages, loader, gpu);
        if self.layers.flash {
            self.flashes.update(flashed, now_s, gpu);
            if self.flashes.any() {
                overlay.flash = Flashes::now(now_s);
                ui.ctx().request_repaint();
            }
        } else {
            self.flashes.stop(gpu);
        }
        self.legend = legend;
        gpu.set_frame(&frame, &table, overlay);
        paint_map(ui, gpu, active, palette.background);
        self.map_drawn = Some(rect);

        // Once the view is in, or as soon as flashes are on: the first one fades in half a second.
        if self.layers.flash || pages.waiting() == 0 && self.drawn_at.is_some() {
            gpu.warm();
        }

        self.export = self.export.take().and_then(|job| job.work(EXPORT_BUDGET));

        let window = self.timeline.window([playback.start, playback.end]);
        commands::report(View {
            sources,
            place: Place::of(camera, ppp),
            t: shown,
            comparison: self.comparison,
            newest: playback.end,
            clock: playback.t,
            window: [window.from, window.to],
            span: playback.span,
            playing: playback.playing,
            popup: egui::Popup::is_any_open(ui.ctx()),
            speed: playback.speed,
            // Not the loader's own busyness: while playing it is always fetching ahead.
            loading: held.is_some() || pin_loading || pages.waiting() > 0 || pages.stalled() > 0,
            layers: self.layers,
            legend: self.legend,
            credit,
        });

        // Every timelapse's decoders share one budget; what this frame drew stays.
        let (before, rest) = self.parts.split_at_mut(self.drawing);
        let (drawing, after) = rest.split_first_mut().expect("the part playing is in the chain");
        let others = before.iter_mut().chain(after).chain(&mut self.set_aside).map(|part| &mut part.pages);
        let other_pages = others.chain(self.pinned.iter_mut().map(|pin| &mut pin.pages));
        crate::pages::keep_decoders_within(&mut drawing.pages, other_pages, self.decoders);
    }
}

impl eframe::App for PlayerApp {
    fn ui(&mut self, ui: &mut egui::Ui, backend: &mut eframe::Frame) {
        crate::turn::begin_frame();
        let look = commands::theme();
        let now = ui.input(|i| i.time);
        if ui.ctx().theme() != look {
            ui.ctx().set_theme(look);
            self.fade = Some(Fade { from: self.shown, to: theme::palette(look), began: now, seconds: commands::fade() });
        }
        if let Some(fade) = &self.fade {
            let (shown, done) = fade.at(now);
            self.shown = shown;
            self.gpu.set_theme(&shown);
            ui.ctx().set_visuals_of(look, theme::visuals(look, &shown));
            if done {
                self.fade = None;
            }
            // egui's widgets take the new visuals from the next pass.
            ui.ctx().request_repaint();
        }
        if commands::pixel() != self.pixel {
            self.pixel = commands::pixel();
            theme::restyle(ui.ctx(), look, &self.shown);
            ui.ctx().request_repaint();
        }
        let palette = self.shown;
        self.take_fetched(ui.ctx());
        if let Some(shown) = self.asked_archives.take() {
            self.show_archives(shown, ui.ctx());
        }
        self.keys(ui);
        let dt = f64::from(ui.input(|i| i.stable_dt));
        if let Some(playback) = &mut self.playback {
            playback.advance(dt.min(MAX_STEP));
        }
        if commands::bar() {
            // Decided once from the window, as the page decides it, for both the panel's
            // height and its layout: inside its margin the bar is narrower.
            let stacked = ui.available_width() < STACKED_BELOW;
            let bar = egui::Panel::bottom("controls")
                .exact_size(if stacked { STACKED_BAR_HEIGHT } else { BAR_HEIGHT })
                .frame(egui::Frame::NONE.fill(palette.surface).inner_margin(egui::Margin::symmetric(10, 8)))
                .show(ui, |ui| self.controls(ui, &palette, stacked));
            // In the pixel style an ink edge parts the bar from the map, as the embed's strip.
            if self.pixel {
                let edge = Rect::from_min_size(bar.response.rect.min, Vec2::new(bar.response.rect.width(), PIXEL_EDGE));
                ui.painter().rect_filled(edge, CornerRadius::ZERO, palette.ink);
            }
        }
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE)
            .show(ui, |ui| self.map(ui, &palette, backend));

        let busy = self.parts.iter().any(|part| part.loader.busy()) || self.export.is_some();
        if self.playback.as_ref().is_some_and(|p| p.playing) || busy {
            ui.ctx().request_repaint();
        }
        // The pages' next frame is never later than the heatmap's.
        let next = self.parts.get(self.drawing).and_then(|part| part.pages.next_frame().or(part.heatmap.trends.next_frame()));
        if let Some(after) = next {
            ui.ctx().request_repaint_after(after);
        }
    }

    /// Tells the maps what egui draws over them, and shows the page's basemap where egui put
    /// its embedded view, or hides it.
    fn output_hook(&mut self, ctx: &egui::Context, output: &mut egui::FullOutput) {
        commands::count_frame();
        if let Some(map) = self.map_drawn {
            let over = drawn_over(map, &output.shapes, output.pixels_per_point);
            if let Some(pinned) = &self.pinned {
                pinned.gpu.covered(over.clone());
            }
            self.gpu.covered(over);
        }
        let Some(basemap) = commands::basemap() else { return };
        let css = ctx.zoom_factor();
        let view = output.platform_output.embedded_views.iter().find(|view| view.id == basemap_id());
        basemap(view.map(|view| {
            let r = view.rect;
            ([r.left(), r.top(), r.width(), r.height()].map(|v| v * css), view.z_index)
        }));
    }
}

/// The control bar's glyphs, drawn as shapes so they look the same on every system.
#[derive(Clone, Copy)]
enum Icon {
    Forward,
    Backward,
    Pause,
    Reverse,
}

/// The side of the bar's buttons in points: the page's icon buttons' size.
const BUTTON: f32 = 40.0;
/// The ink edges of the pixel style, in points: Wplace's 2 px frames.
pub const PIXEL_EDGE: f32 = 2.0;
/// The width of [`transport`]: its three buttons, 4 points apart, and 4 more before the speed.
const TRANSPORT: f32 = 3.0 * BUTTON + 12.0;

/// Rings a focused control as the page rings its own: in the accent, or square in Wplace's
/// blue in the pixel style.
fn focus_ring(ui: &egui::Ui, palette: &Palette, response: &egui::Response, corner: CornerRadius) {
    if response.has_focus() {
        let (corner, colour) = if commands::pixel() { (CornerRadius::ZERO, theme::PRIMARY) } else { (corner, palette.accent) };
        ui.painter().rect_stroke(response.rect.expand(2.0), corner, Stroke::new(2.0, colour), egui::StrokeKind::Outside);
    }
}

/// Reverse, play or pause, and the speed. Play is the bar's one primary action; its triangle
/// points the way it plays, which Reverse turns round, playing or not.
fn transport(ui: &mut egui::Ui, palette: &Palette, p: &mut Playback) {
    ui.spacing_mut().item_spacing.x = 4.0;
    let backward = p.direction == Direction::Backward;
    if transport_button(ui, palette, Icon::Reverse, Weight::Toggle(backward), "Reverse (J and L)") {
        p.direction = if backward { Direction::Forward } else { Direction::Backward };
    }
    let (icon, hint) = match (p.playing, p.direction) {
        (true, Direction::Forward) => (Icon::Pause, "Pause (Space)"),
        (true, Direction::Backward) => (Icon::Pause, "Pause (Shift+Space)"),
        (false, Direction::Forward) => (Icon::Forward, "Play (Space)"),
        (false, Direction::Backward) => (Icon::Backward, "Play backward (Shift+Space)"),
    };
    if transport_button(ui, palette, icon, Weight::Primary, hint) {
        p.toggle();
    }
    ui.add_space(4.0);
    speed_button(ui, palette, &mut p.speed);
}

/// How a round transport button rests.
#[derive(Clone, Copy)]
enum Weight {
    /// Filled in the text colour, so it leads the bar.
    Primary,
    /// Tinted only on hover while off; raised, its icon in the accent, while on.
    Toggle(bool),
}

/// The time at the playhead.
fn time_label(ui: &mut egui::Ui, palette: &Palette, time: &str) {
    let text = egui::RichText::new(time).color(palette.muted);
    // FalseType's digits are all one width, so the time doesn't jitter as it runs.
    ui.label(if commands::pixel() { text.font(theme::font(12.0)) } else { text.monospace().size(12.0) });
}

/// A round button showing `icon`, resting as `weight` says; true when clicked.
fn transport_button(ui: &mut egui::Ui, palette: &Palette, icon: Icon, weight: Weight, hint: &str) -> bool {
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(BUTTON), Sense::click());
    let response = response.on_hover_text(hint);
    response.widget_info(|| match weight {
        Weight::Primary => egui::WidgetInfo::labeled(egui::Role::Button, true, hint),
        Weight::Toggle(on) => egui::WidgetInfo::selected(egui::Role::Button, true, on, hint),
    });
    let painter = ui.painter();
    let c = rect.center();
    let hovered = response.hovered();
    let ink = if commands::pixel() {
        // Wplace's buttons: Play its blue one, Reverse pressed in while on.
        let (bevel, ink) = match weight {
            Weight::Primary => (theme::Bevel::primary(palette), Color32::WHITE),
            Weight::Toggle(true) => (theme::Bevel::on(palette), palette.text),
            Weight::Toggle(false) => (theme::Bevel::button(palette), palette.text),
        };
        theme::bevel(painter, rect, bevel.interact(&response));
        ink
    } else {
        let (fill, ink) = match weight {
            Weight::Primary if hovered => (Some(palette.text.lerp_to_gamma(palette.muted, 0.2)), palette.surface),
            Weight::Primary => (Some(palette.text), palette.surface),
            Weight::Toggle(on) => {
                let fill = if hovered { Some(palette.hover) } else { on.then_some(palette.raised) };
                (fill, if on { palette.accent } else { palette.text })
            }
        };
        if let Some(fill) = fill {
            painter.circle_filled(c, BUTTON / 2.0, fill);
        }
        ink
    };
    focus_ring(ui, palette, &response, CornerRadius::same(u8::MAX));
    // A triangle's weight sits towards its base, so it is nudged towards its tip to look centred.
    let triangle = |tip: f32| {
        let (base, point) = (c.x - 5.0 * tip, c.x + 7.0 * tip);
        let points = vec![Pos2::new(base, c.y - 7.0), Pos2::new(base, c.y + 7.0), Pos2::new(point, c.y)];
        egui::Shape::convex_polygon(points, ink, Stroke::NONE)
    };
    match icon {
        Icon::Forward => {
            painter.add(triangle(1.0));
        }
        Icon::Backward => {
            painter.add(triangle(-1.0));
        }
        Icon::Pause => {
            for x in [c.x - 5.0, c.x + 1.5] {
                let bar = Rect::from_min_size(Pos2::new(x, c.y - 7.0), Vec2::new(3.5, 14.0));
                painter.rect_filled(bar, theme::corner(1), ink);
            }
        }
        // Two arrows passing each other: right above, left below.
        Icon::Reverse => {
            let stroke = Stroke::new(1.75, ink);
            for (y, side) in [(c.y - 4.0, 1.0), (c.y + 4.0, -1.0)] {
                let tip = Pos2::new(c.x + 7.0 * side, y);
                painter.line_segment([Pos2::new(c.x - 7.0 * side, y), tip], stroke);
                painter.line_segment([tip, Pos2::new(tip.x - 3.5 * side, y - 3.5)], stroke);
                painter.line_segment([tip, Pos2::new(tip.x - 3.5 * side, y + 3.5)], stroke);
            }
        }
    }
    response.clicked()
}

/// A square button showing the playback speed's short name. It opens the offered speeds above
/// it, and a field for any other: a number and a unit, such as `2h` or `45m`.
fn speed_button(ui: &mut egui::Ui, palette: &Palette, speed: &mut f64) {
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(BUTTON), Sense::click());
    let label = format!("Playback speed: {}", playback::name(*speed));
    response.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, &label));
    let open = egui::Popup::is_id_open(ui.ctx(), egui::Popup::default_response_id(&response));
    let corner = CornerRadius::same(6);
    if commands::pixel() {
        theme::bevel(ui.painter(), rect, theme::Bevel::button(palette).interact(&response));
    } else {
        let fill = if open || response.hovered() { palette.hover } else { palette.raised };
        ui.painter().rect_filled(rect, corner, fill);
    }
    focus_ring(ui, palette, &response, corner);
    let short = playback::short_name(*speed);
    ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, short, theme::font(13.0), palette.text);
    let response = if open { response } else { response.on_hover_text(format!("{label} ([ and ])")) };
    // What's typed in the field, and whether Enter found no speed in it.
    let typed = response.id.with("typed");
    egui::Popup::menu(&response)
        .align(egui::RectAlign::TOP_START)
        .gap(6.0)
        .close_behavior(egui::PopupCloseBehavior::CloseOnClickOutside)
        .show(|ui| {
            ui.set_width(152.0);
            for offered in SPEEDS.iter().rev().copied() {
                if ui.selectable_label(*speed == offered, playback::name(offered)).clicked() {
                    *speed = offered;
                    ui.close();
                }
            }
            ui.separator();
            let (mut text, mut wrong) = ui.data_mut(|d| d.get_temp::<(String, bool)>(typed)).unwrap_or_default();
            let field = ui.add(egui::TextEdit::singleline(&mut text).hint_text("Other, like 2h or 45m").desired_width(f32::INFINITY));
            if field.changed() {
                wrong = false;
            }
            if field.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
                match playback::parse_speed(&text) {
                    Some(chosen) => {
                        *speed = chosen;
                        text.clear();
                        ui.close();
                    }
                    None => wrong = !text.trim().is_empty(),
                }
            }
            if wrong {
                let range = format!("A number and a unit, from {} to {}", playback::short_name(playback::SLOWEST), playback::short_name(playback::FASTEST));
                ui.label(egui::RichText::new(range).size(12.0).color(palette.muted));
            }
            ui.data_mut(|d| d.insert_temp(typed, (text, wrong)));
        });
}

/// The chain's manifests, oldest first: every part's, once playback has started.
fn manifests(parts: &[Part]) -> Vec<&Manifest> {
    parts.iter().filter_map(|part| part.manifest.as_ref()).collect()
}


/// A camera showing `tiles`, in a drawing area `size` physical pixels.
pub fn fit_tiles(tiles: TileBounds, size: [f64; 2]) -> Camera {
    let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
    Camera::fit([edge(tiles.x[0]), edge(tiles.y[0])], [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)], size)
}

/// A Unix millisecond time as `YYYY-MM-DD HH:MM:SS UTC`.
pub fn format_time(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64)
        .map(|t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string())
        .unwrap_or_default()
}
