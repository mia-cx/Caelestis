//! The player window: the map filling the window, and a control bar with play backward,
//! play forward, a timeline of activity to scrub, the current time and the playback speed.
//!
//! It plays a [`chain`] of timelapses as one timeline. While one built from someone else's
//! archive is on screen, a credit naming the archive and its maintainer sits in the map's
//! corner, and the timeline tints that span.
//!
//! Keys: Space pauses or plays on; J plays backward and L forward (again: faster); K
//! pauses; ← and → skip a second of viewing; [ and ] change the speed; H cycles the heatmap
//! (none, activity, contested); G toggles the tile grid; B the basemap.
//!
//! The layer controls beside the speed picker stand in until the web app sets
//! [`PlayerApp::layers`] itself.
//!
//! The page talks to it through [`commands`]: it moves the view and the clock, reads the view
//! back, and may put a basemap under the map, which shows through unpainted canvas.

use eframe::egui::{self, Color32, CornerRadius, Id, Key, LayerId, Order, Pos2, Rect, Sense, Stroke, UiBuilder, Vec2};
use eframe::egui_wgpu;
use wpa_codec::manifest::{Manifest, Provenance, TileBounds};
use wpa_pyramid::{PAGE, PageId, TILE};

use crate::camera::Camera;
use crate::chain;
use crate::commands::{self, Command, Place, TileDone, View};
use crate::fly::Flight;
use crate::gpu::MapGpu;
use crate::heat::{self, Heat, Layers, Legend, Window};
use crate::heatmap::Heatmap;
use crate::loader::{Fetched, Loader};
use crate::pages::Pages;
use crate::playback::{Direction, Playback, SPEEDS};
use crate::view::Frame;

/// How far one notch of scroll zooms.
const SCROLL_ZOOM: f32 = 0.0025;

/// Behind the map and the controls, and showing through unpainted canvas.
pub const BACKGROUND_RGB: [u8; 3] = [0x14, 0x15, 0x18];
const BACKGROUND: Color32 = Color32::from_rgb(BACKGROUND_RGB[0], BACKGROUND_RGB[1], BACKGROUND_RGB[2]);
// The app's colour roles; apps/timelapse/DESIGN.md names the same ones for the page.
/// The control bar, menus and popups.
const SURFACE: Color32 = Color32::from_rgb(0x1b, 0x1c, 0x20);
/// A control resting on the surface.
const RAISED: Color32 = Color32::from_rgb(0x24, 0x26, 0x2b);
/// A control under the pointer, or the item picked in a list.
const HOVER: Color32 = Color32::from_rgb(0x2a, 0x2c, 0x32);
/// A toggle that is on, or the item picked in a menu.
const SELECTED: Color32 = Color32::from_rgb(0x3a, 0x3d, 0x46);
/// Edges between surfaces.
const BORDER: Color32 = Color32::from_rgb(0x2c, 0x2e, 0x34);
const TEXT: Color32 = Color32::from_rgb(0xe4, 0xe4, 0xe7);
/// Secondary text: the time, hints.
const MUTED: Color32 = Color32::from_rgb(0x8b, 0x8d, 0x94);
const TRACK: Color32 = RAISED;
const ACTIVITY: Color32 = Color32::from_rgb(0x5f, 0xb3, 0xa8);
/// The track and activity where a credited archive plays.
const ARCHIVED_TRACK: Color32 = Color32::from_rgb(0x2b, 0x28, 0x38);
const ARCHIVED_ACTIVITY: Color32 = Color32::from_rgb(0xa8, 0x96, 0xe0);
const UNWATCHED: Color32 = Color32::from_rgba_premultiplied(0x60, 0x48, 0x20, 0x60);
const PLAYHEAD: Color32 = Color32::from_rgb(0xf2, 0xf2, 0xf2);
/// Behind the credit, so it reads over any canvas.
const CREDIT_FILL: Color32 = Color32::from_rgba_premultiplied(0x10, 0x11, 0x13, 0xd8);
/// How far the map's corner overlays sit from its edges, and apart when stacked.
const INSET: f32 = 12.0;
const STACK_GAP: f32 = 8.0;
/// Narrower maps than this stack the archive's credit over the basemap's, which would collide.
const NARROW: f32 = 640.0;

/// The embedded view the page's basemap shows in.
fn basemap_id() -> Id {
    Id::unique("basemap")
}

/// One timelapse of the chain: its files and its pages.
struct Part {
    loader: Loader,
    pages: Pages,
    heatmap: Heatmap,
    manifest: Option<Manifest>,
    /// Its source holds no timelapse, so it drops out of the chain.
    missing: bool,
}

pub struct PlayerApp {
    /// Oldest first. Once every manifest has loaded or turned out missing, only the loaded
    /// remain, and playback starts.
    parts: Vec<Part>,
    sources: String,
    /// The part whose pages are in the GPU's slots.
    drawing: usize,
    gpu: MapGpu,
    queue: eframe::wgpu::Queue,
    error: Option<String>,
    camera: Option<Camera>,
    /// The camera's flight to a place the page asked for, and when it began (egui time).
    flight: Option<(Flight, f64)>,
    /// The clock, once the manifests say how long the timeline is.
    playback: Option<Playback>,
    /// What is drawn over the timelapse.
    pub layers: Layers,
    /// How to read the heatmap on screen, if one is.
    legend: Option<Legend>,
    /// Whether the page's basemap, when it gave one, shows under the timelapse.
    basemap: bool,
    /// Level-0 tiles the page asked for ([`Command::Tile`]), waiting for their pages to load.
    tiles: Vec<(PageId, TileDone)>,
}

impl PlayerApp {
    /// A player for the timelapses at `sources`, oldest first: directories, or URLs. One
    /// that holds no timelapse is left out.
    pub fn new(cc: &eframe::CreationContext<'_>, sources: &[String]) -> Self {
        let render = cc.wgpu_render_state.as_ref().expect("the player draws with wgpu");
        let gpu = MapGpu::new(&render.device, render.target_format, BACKGROUND_RGB);
        render.renderer.write().callback_resources.insert(gpu.clone());
        // Dark whatever the system's theme: the canvas reads best against near-black.
        cc.egui_ctx.set_visuals_of(egui::Theme::Dark, visuals());
        cc.egui_ctx.set_theme(egui::ThemePreference::Dark);
        commands::attach(&cc.egui_ctx);
        let parts = sources
            .iter()
            .map(|source| {
                let ctx = cc.egui_ctx.clone();
                let mut loader = Loader::new(source, move || ctx.request_repaint());
                loader.manifest();
                Part { loader, pages: Pages::default(), heatmap: Heatmap::default(), manifest: None, missing: false }
            })
            .collect();
        Self {
            parts,
            sources: sources.join(", "),
            drawing: 0,
            gpu,
            queue: render.queue.clone(),
            error: None,
            camera: None,
            flight: None,
            playback: None,
            layers: Layers::default(),
            legend: None,
            basemap: true,
            tiles: Vec::new(),
        }
    }

    fn take_fetched(&mut self) {
        for part in &mut self.parts {
            for fetched in part.loader.drain() {
                match fetched {
                    Fetched::Manifest(Ok(manifest)) => {
                        part.missing = manifest.is_none();
                        part.manifest = manifest;
                    }
                    Fetched::Manifest(Err(error)) => self.error = Some(format!("{error:#}")),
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
        if self.playback.is_some() || !self.parts.iter().all(|part| part.manifest.is_some() || part.missing) {
            return;
        }
        self.parts.retain(|part| part.manifest.is_some());
        if self.parts.is_empty() {
            self.error = Some(format!("There's no timelapse at {}.", self.sources));
            return;
        }
        let chain = manifests(&self.parts);
        let [start, end] = chain::bounds(&chain);
        self.drawing = chain::playing(&chain, start);
        self.gpu.set_palette(&self.queue, &chain[self.drawing].palette);
        self.playback = Some(Playback::new(start, end));
    }

    /// Keyboard control of playback.
    fn keys(&mut self, ui: &egui::Ui) {
        let Some(p) = &mut self.playback else { return };
        if ui.ctx().egui_wants_keyboard_input() {
            return;
        }
        let layers = &mut self.layers;
        let basemap = commands::basemap().is_some().then_some(&mut self.basemap);
        ui.input(|i| {
            if let Some(basemap) = basemap
                && i.key_pressed(Key::B)
            {
                *basemap = !*basemap;
            }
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
                p.toggle();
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
                p.skip(-1.0);
            }
            if i.key_pressed(Key::ArrowRight) {
                p.skip(1.0);
            }
            if i.key_pressed(Key::OpenBracket) {
                p.slower();
            }
            if i.key_pressed(Key::CloseBracket) {
                p.faster();
            }
        });
    }

    /// The control bar: play backward and forward (each pausing while it plays), the speed,
    /// the timeline, and the time at the playhead.
    fn controls(&mut self, ui: &mut egui::Ui) {
        let Some(p) = &mut self.playback else { return };
        let layers = &mut self.layers;
        let basemap = commands::basemap().is_some().then_some(&mut self.basemap);
        let chain = manifests(&self.parts);
        ui.horizontal_centered(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            let backward = p.playing && p.direction == Direction::Backward;
            let icon = if backward { Icon::Pause } else { Icon::Backward };
            if icon_button(ui, icon, if backward { "Pause (K)" } else { "Play backward (J)" }) {
                if backward { p.playing = false } else { p.play(Direction::Backward) }
            }
            let forward = p.playing && p.direction == Direction::Forward;
            let icon = if forward { Icon::Pause } else { Icon::Forward };
            if icon_button(ui, icon, if forward { "Pause (K)" } else { "Play forward (L)" }) {
                if forward { p.playing = false } else { p.play(Direction::Forward) }
            }
            ui.add_space(4.0);
            egui::ComboBox::from_id_salt("speed")
                .width(84.0)
                .selected_text(SPEEDS[p.speed].1)
                .show_ui(ui, |ui| {
                    for (i, (_, name)) in SPEEDS.iter().enumerate().rev() {
                        ui.selectable_value(&mut p.speed, i, *name);
                    }
                })
                .response
                .on_hover_text("Playback speed ([ and ])");
            layer_controls(ui, layers, basemap);
            ui.add_space(8.0);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(egui::RichText::new(format_time(p.t as u64)).monospace().size(12.0).color(MUTED));
                ui.add_space(8.0);
                if let Some(t) = timeline(ui, &chain, p.t) {
                    p.seek(t);
                }
            });
        });
    }

    fn map(&mut self, ui: &mut egui::Ui) {
        let rect = ui.max_rect();
        // The map takes the pointer in a layer in front of the basemap's embedded view, so egui
        // keeps the input where the basemap shows through.
        let input = UiBuilder::new().layer_id(LayerId::new(Order::Middle, Id::unique("map input"))).max_rect(rect);
        let response = ui.scope_builder(input, |ui| ui.allocate_rect(rect, Sense::click_and_drag())).inner;
        let Some(playback) = &mut self.playback else {
            let text = self.error.as_deref().unwrap_or("Loading…");
            ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, text, egui::FontId::proportional(14.0), Color32::GRAY);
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
                    let to = place.camera(ppp).clamped(size);
                    self.flight = animate.then(|| (Flight::new(*camera, to, size), now_s));
                    if !animate {
                        *camera = to;
                    }
                }
                Command::Seek(t) => playback.seek(t),
                Command::SetPlaying(playing) => {
                    if playing != playback.playing {
                        playback.toggle();
                    }
                }
                Command::SetSpeed(rate) => {
                    if let Some(speed) = SPEEDS.iter().position(|&(r, _)| r == rate) {
                        playback.speed = speed;
                    }
                }
                Command::Tile { x, y, done } => self.tiles.push((PageId { level: 0, x, y }, done)),
            }
        }
        let t = playback.t as u64;
        let (now, credit) = (chain::playing(&chain, t), chain::credit(&chain, t).cloned());
        if let Some((flight, began)) = &self.flight {
            *camera = flight.at(now_s - began).clamped(size);
            ui.ctx().request_repaint();
        }
        if self.flight.as_ref().is_some_and(|(flight, began)| now_s - began >= flight.seconds) {
            self.flight = None;
        }

        // Dragging or zooming takes the camera back from a flight.
        if response.dragged() {
            self.flight = None;
            let d = response.drag_delta();
            camera.pan([f64::from(d.x) * ppp, f64::from(d.y) * ppp], size);
        }
        if let Some(pointer) = response.hover_pos() {
            let (scroll, pinch) = ui.input(|i| (i.smooth_scroll_delta.y, i.zoom_delta()));
            let factor = f64::from(pinch * (scroll * SCROLL_ZOOM).exp());
            if factor != 1.0 {
                self.flight = None;
                let at = [f64::from(pointer.x - rect.left()) * ppp, f64::from(pointer.y - rect.top()) * ppp];
                camera.zoom_at(factor, at, size);
            }
        }
        // A resized window can leave the view past the limits.
        *camera = camera.clamped(size);

        let basemap = commands::basemap().filter(|_| self.basemap);
        if basemap.is_some() {
            // The map below writes every pixel, so egui needn't clear the view's rect.
            egui::EmbeddedView::new(basemap_id()).clear(false).show_in(ui, rect);
        }
        self.gpu.set_see_through(basemap.is_some());
        commands::report(View {
            place: Place::of(camera, ppp),
            t: playback.t,
            newest: playback.end,
            playing: playback.playing,
            speed: SPEEDS[playback.speed].0,
            basemap: basemap.is_some(),
        });

        // Another timelapse takes over the GPU's slots.
        if now != self.drawing {
            self.parts[self.drawing].pages.release_slots();
            self.drawing = now;
            let palette = &self.parts[now].manifest.as_ref().expect("a chained part has a manifest").palette;
            self.gpu.set_palette(&self.queue, palette);
        }
        let frame = Frame::new(camera, size);
        let Part { loader, pages, heatmap, manifest, .. } = &mut self.parts[now];
        let manifest = manifest.as_ref().expect("a chained part has a manifest");
        let tiles = manifest.tiles;
        let (gpu, queue) = (&self.gpu, &self.queue);
        let lead = playback.lead(loader.latency());
        let table = pages.table(&frame, tiles, t, lead, loader, &mut |page, slot, rows, bytes| gpu.write(queue, page, slot, rows, bytes));
        let (overlay, legend) = heatmap.update(&self.layers, &frame, t, pages, loader, gpu, queue);
        self.legend = legend;
        gpu.set_frame(queue, &frame, &table, overlay);
        ui.painter().add(egui_wgpu::Callback::new_paint_callback(rect, MapPaint));

        for (page, done) in std::mem::take(&mut self.tiles) {
            let inside = (tiles.x[0]..=tiles.x[1]).contains(&page.x) && (tiles.y[0]..=tiles.y[1]).contains(&page.y);
            match if inside { pages.samples(page, t, loader) } else { Some(None) } {
                Some(samples) => done(rgba(samples, &manifest.palette)),
                None => self.tiles.push((page, done)),
            }
        }

        // Bottom right, the basemap's credit with the legend over it; bottom left, the
        // archive's credit, over the basemap's where they would collide.
        let corner = rect.right_bottom() + Vec2::new(-INSET, -INSET);
        let mut bottom = [corner.y; 2];
        if let Some(basemap) = &basemap {
            bottom[1] = show_basemap_credit(ui.ctx(), corner, &basemap.credit).top() - STACK_GAP;
            if rect.width() < NARROW {
                bottom[0] = bottom[1];
            }
        }
        if let Some(legend) = &self.legend {
            show_legend(ui.ctx(), Pos2::new(corner.x, bottom[1]), legend);
        }
        // Not the loader's own busyness: while playing it is always fetching ahead.
        if pages.waiting() > 0 || pages.stalled() > 0 {
            let corner = rect.right_top() + Vec2::new(-INSET, INSET);
            ui.painter().text(corner, egui::Align2::RIGHT_TOP, "Loading…", egui::FontId::proportional(12.0), Color32::GRAY);
        }
        if let Some(source) = credit {
            show_credit(ui.ctx(), Pos2::new(rect.left() + INSET, bottom[0]), &source);
        }
    }
}

impl eframe::App for PlayerApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.take_fetched();
        self.keys(ui);
        let dt = f64::from(ui.input(|i| i.stable_dt));
        if let Some(playback) = &mut self.playback {
            playback.advance(dt);
        }
        egui::Panel::bottom("controls")
            .exact_size(48.0)
            .frame(egui::Frame::NONE.fill(SURFACE).inner_margin(egui::Margin::symmetric(10, 8)))
            .show(ui, |ui| self.controls(ui));
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(BACKGROUND))
            .show(ui, |ui| self.map(ui));

        let busy = self.parts.iter().any(|part| part.loader.busy()) || !self.tiles.is_empty();
        if self.playback.as_ref().is_some_and(|p| p.playing) || busy {
            ui.ctx().request_repaint();
        }
    }

    /// Shows the page's basemap where egui put its embedded view, or hides it.
    fn output_hook(&mut self, ctx: &egui::Context, output: &mut egui::FullOutput) {
        let Some(basemap) = commands::basemap() else { return };
        let css = ctx.zoom_factor();
        let view = output.platform_output.embedded_views.iter().find(|view| view.id == basemap_id());
        (basemap.place)(view.map(|view| {
            let r = view.rect;
            ([r.left(), r.top(), r.width(), r.height()].map(|v| v * css), view.z_index)
        }));
    }
}

/// Level-0 `samples` (palette indices) as RGBA through `palette`; all transparent for none.
fn rgba(samples: Option<&[u8]>, palette: &[[u8; 4]]) -> Vec<u8> {
    let Some(samples) = samples else { return vec![0; (PAGE * PAGE * 4) as usize] };
    samples.iter().flat_map(|&i| palette.get(usize::from(i)).copied().unwrap_or_default()).collect()
}

/// The control bar's glyphs, drawn as shapes so they look the same on every system.
#[derive(Clone, Copy)]
enum Icon {
    Forward,
    Backward,
    Pause,
    /// A tile grid; `on` shows it as a pressed toggle.
    Grid { on: bool },
    /// A folded map, for the basemap; `on` as for the grid.
    Basemap { on: bool },
}

/// A borderless square button showing `icon`, tinted on hover; true when clicked. A toggle
/// that is on rests on `selected`, as the heatmap toggles do.
fn icon_button(ui: &mut egui::Ui, icon: Icon, hint: &str) -> bool {
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(28.0), Sense::click());
    let response = response.on_hover_text(hint);
    let painter = ui.painter();
    if let Icon::Grid { on: true } | Icon::Basemap { on: true } = icon {
        painter.rect_filled(rect, CornerRadius::same(6), SELECTED);
    } else if response.hovered() {
        painter.rect_filled(rect, CornerRadius::same(6), HOVER);
    }
    let c = rect.center();
    let triangle = |tip: f32| {
        let points = vec![Pos2::new(c.x - 4.5 * tip, c.y - 6.0), Pos2::new(c.x - 4.5 * tip, c.y + 6.0), Pos2::new(c.x + 5.5 * tip, c.y)];
        egui::Shape::convex_polygon(points, TEXT, Stroke::NONE)
    };
    match icon {
        Icon::Forward => {
            painter.add(triangle(1.0));
        }
        Icon::Backward => {
            painter.add(triangle(-1.0));
        }
        Icon::Pause => {
            for x in [c.x - 4.5, c.x + 1.5] {
                let bar = Rect::from_min_size(Pos2::new(x, c.y - 6.0), Vec2::new(3.0, 12.0));
                painter.rect_filled(bar, CornerRadius::same(1), TEXT);
            }
        }
        Icon::Grid { on } => {
            let stroke = Stroke::new(1.5, if on { TEXT } else { MUTED });
            for offset in [-6.0, -2.0, 2.0, 6.0] {
                painter.line_segment([Pos2::new(c.x + offset, c.y - 6.0), Pos2::new(c.x + offset, c.y + 6.0)], stroke);
                painter.line_segment([Pos2::new(c.x - 6.0, c.y + offset), Pos2::new(c.x + 6.0, c.y + offset)], stroke);
            }
        }
        Icon::Basemap { on } => {
            // Three panels folded like a paper map, their tops and bottoms zigzagging.
            let stroke = Stroke::new(1.5, if on { TEXT } else { MUTED });
            let fold = 7.0 / 3.0;
            let top = [(-7.0, -5.0), (-fold, -7.0), (fold, -5.0), (7.0, -7.0)];
            let at = |(x, y): (f32, f32), down: f32| Pos2::new(c.x + x, c.y + y + down);
            let outline = top.iter().map(|&p| at(p, 0.0)).chain(top.iter().rev().map(|&p| at(p, 12.0))).collect();
            painter.add(egui::Shape::closed_line(outline, stroke));
            for &p in &top[1..3] {
                painter.line_segment([at(p, 0.0), at(p, 12.0)], stroke);
            }
        }
    }
    response.clicked()
}

/// egui's dark look, in the app's colours (apps/timelapse/DESIGN.md).
fn visuals() -> egui::Visuals {
    let mut visuals = egui::Visuals::dark();
    visuals.override_text_color = Some(TEXT);
    visuals.panel_fill = SURFACE;
    visuals.window_fill = SURFACE;
    visuals.window_stroke = Stroke::new(1.0, BORDER);
    visuals.window_corner_radius = CornerRadius::same(8);
    visuals.menu_corner_radius = CornerRadius::same(8);
    visuals.selection.bg_fill = SELECTED;
    visuals.selection.stroke = Stroke::new(1.0, TEXT);
    let widgets = &mut visuals.widgets;
    // Panel edges and separators.
    widgets.noninteractive.bg_stroke = Stroke::new(1.0, BORDER);
    for (state, fill) in [(&mut widgets.inactive, RAISED), (&mut widgets.hovered, HOVER), (&mut widgets.active, HOVER), (&mut widgets.open, HOVER)] {
        state.bg_fill = fill;
        state.weak_bg_fill = fill;
        state.bg_stroke = Stroke::new(1.0, BORDER);
        state.fg_stroke = Stroke::new(1.0, TEXT);
        state.corner_radius = CornerRadius::same(6);
        state.expansion = 0.0;
    }
    visuals
}

/// The chain's manifests, oldest first: every part's, once playback has started.
fn manifests(parts: &[Part]) -> Vec<&Manifest> {
    parts.iter().filter_map(|part| part.manifest.as_ref()).collect()
}

/// Draws the map into egui's render pass.
struct MapPaint;

impl egui_wgpu::CallbackTrait for MapPaint {
    fn paint(
        &self,
        _info: egui::PaintCallbackInfo,
        pass: &mut eframe::wgpu::RenderPass<'static>,
        resources: &egui_wgpu::CallbackResources,
    ) {
        if let Some(gpu) = resources.get::<MapGpu>() {
            gpu.draw(pass);
        }
    }
}

/// The credit for an archive someone else collected, its bottom left at `at`: the archive
/// and its maintainer, each linking to their page.
fn show_credit(ctx: &egui::Context, at: Pos2, source: &Provenance) {
    egui::Area::new(egui::Id::unique("credit"))
        .order(egui::Order::Foreground)
        .fixed_pos(at)
        .pivot(egui::Align2::LEFT_BOTTOM)
        .show(ctx, |ui| {
            egui::Frame::NONE
                .fill(CREDIT_FILL)
                .corner_radius(CornerRadius::same(4))
                .inner_margin(egui::Margin::symmetric(8, 4))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 4.0;
                        let link = |name: &str, url: &str| egui::Hyperlink::from_label_and_url(name, url).open_in_new_tab(true);
                        ui.label("Snapshots from");
                        ui.add(link(&source.name, &source.url));
                        ui.label("by");
                        ui.add(link(&source.maintainer, &source.maintainer_url));
                    });
                })
                .response
                .on_hover_text(&source.note);
        });
}

/// The heatmap and grid toggles beside the speed picker: one toggle per heatmap (picking one
/// turns the other off; picking it again turns it off), and while one shows, its window and
/// opacity; then the basemap toggle, when the page gave a basemap.
fn layer_controls(ui: &mut egui::Ui, layers: &mut Layers, basemap: Option<&mut bool>) {
    ui.add_space(4.0);
    for (heat, name, hint) in [
        (Heat::Activity, "Activity", "Heatmap of where the canvas changes most (H)"),
        (Heat::Contested, "Contested", "Heatmap of pixels painted over again and again (H)"),
    ] {
        let on = layers.heat == Some(heat);
        if ui.add(egui::Button::selectable(on, name)).on_hover_text(hint).clicked() {
            layers.heat = if on { None } else { Some(heat) };
        }
    }
    if layers.heat.is_some() {
        ui.spacing_mut().slider_width = 72.0;
        ui.add(egui::Slider::new(&mut layers.opacity, 0.0..=1.0).show_value(false).trailing_fill(true))
            .on_hover_text("Heatmap opacity");
        egui::ComboBox::from_id_salt("window")
            .width(84.0)
            .selected_text(layers.window.label())
            .show_ui(ui, |ui| {
                for window in Window::ALL {
                    ui.selectable_value(&mut layers.window, window, window.label());
                }
            })
            .response
            .on_hover_text("Time the heatmap counts, up to now");
    }
    let hint = if layers.grid { "Hide the tile grid (G)" } else { "Show the tile grid (G)" };
    if icon_button(ui, Icon::Grid { on: layers.grid }, hint) {
        layers.grid = !layers.grid;
    }
    if let Some(on) = basemap {
        let hint = if *on { "Hide the street map (B)" } else { "Show the street map (B)" };
        if icon_button(ui, Icon::Basemap { on: *on }, hint) {
            *on = !*on;
        }
    }
}

/// The basemap's credit, its bottom right at `at`: `credit`'s text, its Markdown links
/// (`[name](url)`) as links. Returns where it went.
fn show_basemap_credit(ctx: &egui::Context, at: Pos2, credit: &str) -> Rect {
    egui::Area::new(Id::unique("basemap credit"))
        .order(egui::Order::Foreground)
        .fixed_pos(at)
        .pivot(egui::Align2::RIGHT_BOTTOM)
        .show(ctx, |ui| {
            egui::Frame::NONE.fill(CREDIT_FILL).corner_radius(CornerRadius::same(4)).inner_margin(egui::Margin::symmetric(6, 2)).show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 3.0;
                    let small = |text: &str| egui::RichText::new(text).size(11.0).color(MUTED);
                    for (text, url) in markdown_links(credit) {
                        match url {
                            Some(url) => ui.add(egui::Hyperlink::from_label_and_url(small(text), url).open_in_new_tab(true)),
                            None => ui.label(small(text)),
                        };
                    }
                });
            });
        })
        .response
        .rect
}

/// `text` split into its words and Markdown links (`[name](url)`), in order, each link's name
/// with its URL.
fn markdown_links(text: &str) -> Vec<(&str, Option<&str>)> {
    let mut parts = Vec::new();
    let mut rest = text;
    loop {
        let link = rest.find('[').and_then(|open| {
            let close = open + rest[open..].find("](")?;
            let end = close + rest[close..].find(')')?;
            Some((open, &rest[open + 1..close], &rest[close + 2..end], end + 1))
        });
        let Some((open, name, url, end)) = link else {
            parts.extend(rest.split_whitespace().map(|word| (word, None)));
            return parts;
        };
        parts.extend(rest[..open].split_whitespace().map(|word| (word, None)));
        parts.push((name, Some(url)));
        rest = &rest[end..];
    }
}

/// The heatmap's legend, its bottom right at `at`: what it measures, and the ramp with its
/// values.
fn show_legend(ctx: &egui::Context, at: Pos2, legend: &Legend) {
    const RAMP_SIZE: Vec2 = Vec2::new(180.0, 10.0);
    const STEPS: usize = 48;
    egui::Area::new(egui::Id::unique("legend"))
        .order(egui::Order::Foreground)
        .fixed_pos(at)
        .pivot(egui::Align2::RIGHT_BOTTOM)
        .interactable(false)
        .show(ctx, |ui| {
            egui::Frame::NONE
                .fill(SURFACE)
                .stroke(Stroke::new(1.0, BORDER))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(egui::Margin::symmetric(10, 8))
                .show(ui, |ui| {
                    ui.label(egui::RichText::new(legend.title()).size(12.0).color(TEXT));
                    let (rect, _) = ui.allocate_exact_size(RAMP_SIZE, Sense::hover());
                    let step = rect.width() / STEPS as f32;
                    for i in 0..STEPS {
                        let [r, g, b, _] = heat::ramp((i as f32 + 0.5) / STEPS as f32).map(heat::linear_to_srgb);
                        let colour = Color32::from_rgb((r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8);
                        let x = rect.left() + i as f32 * step;
                        ui.painter().rect_filled(Rect::from_x_y_ranges(x..=x + step + 0.5, rect.y_range()), 0.0, colour);
                    }
                    ui.horizontal(|ui| {
                        ui.set_width(RAMP_SIZE.x);
                        let small = |text: String| egui::RichText::new(text).size(11.0).color(MUTED);
                        ui.label(small(legend.label(0.0)));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            ui.label(small(legend.label(1.0)));
                        });
                    });
                    if let (Heat::Contested, Some(since)) = (legend.heat, legend.since_ms) {
                        let day = format_time(since);
                        let day = day.split(' ').next().unwrap_or_default();
                        ui.label(egui::RichText::new(format!("Counted since {day}")).size(11.0).color(MUTED));
                    }
                });
        });
}

/// A camera showing `tiles`, in a drawing area `size` physical pixels.
pub fn fit_tiles(tiles: TileBounds, size: [f64; 2]) -> Camera {
    let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
    Camera::fit([edge(tiles.x[0]), edge(tiles.y[0])], [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)], size)
}

/// The timeline: activity over the whole chain, each timelapse's only over the span it
/// plays, spans from a credited archive tinted, unwatched spans shaded, and the playhead at
/// `t`. Returns the time clicked or dragged to; playback carries on from there.
fn timeline(ui: &mut egui::Ui, chain: &[&Manifest], t: f64) -> Option<f64> {
    let size = Vec2::new(ui.available_width().max(80.0), 28.0);
    let (rect, response) = ui.allocate_exact_size(size, Sense::click_and_drag());
    let painter = ui.painter_at(rect);
    painter.rect_filled(rect, CornerRadius::same(4), TRACK);

    let [start, end] = chain::bounds(chain).map(|ms| ms as f64);
    let span = (end - start).max(1.0);
    let x_of = |ms: f64| rect.left() + ((ms - start) / span).clamp(0.0, 1.0) as f32 * rect.width();

    let columns = rect.width().max(1.0) as usize;
    let mut heights = vec![0u64; columns];
    let mut colours = vec![ACTIVITY; columns];
    for (i, manifest) in chain.iter().enumerate() {
        let [from, to] = chain::span(chain, i).map(|ms| ms as f64);
        let colour = match manifest.source {
            Some(_) => {
                let band = Rect::from_x_y_ranges(x_of(from)..=x_of(to), rect.y_range());
                painter.rect_filled(band, CornerRadius::same(4), ARCHIVED_TRACK);
                ARCHIVED_ACTIVITY
            }
            None => ACTIVITY,
        };
        for [gap_from, gap_to] in &manifest.unwatched {
            let (gap_from, gap_to) = ((*gap_from as f64).max(from), (*gap_to as f64).min(to));
            if gap_from < gap_to {
                let band = Rect::from_x_y_ranges(x_of(gap_from)..=x_of(gap_to), rect.y_range());
                painter.rect_filled(band, CornerRadius::ZERO, UNWATCHED);
            }
        }
        let activity = &manifest.activity;
        for (bucket, &count) in activity.counts.iter().enumerate() {
            let at = manifest.start_ms as f64 + (bucket as f64 + 0.5) * activity.bucket_ms as f64;
            // The last timelapse keeps what it records after its end.
            if count == 0 || at < from || (at >= to && i + 1 < chain.len()) {
                continue;
            }
            let column = ((x_of(at) - rect.left()) as usize).min(columns - 1);
            heights[column] += count;
            colours[column] = colour;
        }
    }
    let tallest = heights.iter().copied().max().unwrap_or(0).max(1) as f32;
    for (column, &h) in heights.iter().enumerate().filter(|(_, h)| **h > 0) {
        let x = rect.left() + column as f32 + 0.5;
        let bar = (h as f32 / tallest).sqrt() * (rect.height() - 6.0) + 1.0;
        painter.line_segment([Pos2::new(x, rect.bottom() - 3.0), Pos2::new(x, rect.bottom() - 3.0 - bar)], Stroke::new(1.0, colours[column]));
    }

    let x = x_of(t);
    painter.line_segment([Pos2::new(x, rect.top() + 2.0), Pos2::new(x, rect.bottom() - 2.0)], Stroke::new(2.0, PLAYHEAD));

    let time_at = |pointer: Pos2| start + f64::from((pointer.x - rect.left()) / rect.width()).clamp(0.0, 1.0) * span;
    let seek = response.interact_pointer_pos().map(time_at);
    response.on_hover_ui_at_pointer(|ui| {
        if let Some(pointer) = ui.ctx().pointer_hover_pos() {
            let at = time_at(pointer);
            ui.label(format_time(at as u64));
            if let Some(source) = chain::credit(chain, at as u64) {
                ui.label(format!("Snapshots from {}", source.name));
            }
        }
    });
    seek
}

/// A Unix millisecond time as `YYYY-MM-DD HH:MM:SS UTC`.
pub fn format_time(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64)
        .map(|t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The basemap's credit keeps the links its licence asks for, wherever they sit.
    #[test]
    fn a_credit_reads_its_links() {
        let credit = "[OpenFreeMap](https://openfreemap.org) [© OpenMapTiles](https://www.openmaptiles.org/) Data from [OpenStreetMap](https://www.openstreetmap.org/copyright)";
        assert_eq!(
            markdown_links(credit),
            [
                ("OpenFreeMap", Some("https://openfreemap.org")),
                ("© OpenMapTiles", Some("https://www.openmaptiles.org/")),
                ("Data", None),
                ("from", None),
                (
                    "OpenStreetMap",
                    Some("https://www.openstreetmap.org/copyright")
                ),
            ]
        );
        assert_eq!(
            markdown_links("Plain [text"),
            [("Plain", None), ("[text", None)]
        );
    }
}
