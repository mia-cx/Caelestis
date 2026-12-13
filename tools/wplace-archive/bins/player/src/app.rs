//! The player window: the map filling the window, and a control bar with play backward,
//! play forward, a timeline of activity to scrub, the current time and the playback speed.
//!
//! It plays a [`chain`] of timelapses as one timeline. While one built from someone else's
//! archive is on screen, a credit naming the archive and its maintainer sits in the map's
//! corner, and the timeline tints that span.
//!
//! Keys: Space pauses or plays on; J plays backward and L forward (again: faster); K
//! pauses; ← and → skip a second of viewing; [ and ] change the speed.

use eframe::egui::{self, Color32, CornerRadius, Key, Pos2, Rect, Sense, Stroke, Vec2};
use eframe::egui_wgpu;
use wpa_codec::manifest::{Manifest, Provenance, TileBounds};
use wpa_pyramid::TILE;

use crate::camera::Camera;
use crate::chain;
use crate::commands;
use crate::fly::Flight;
use crate::gpu::MapGpu;
use crate::loader::{Fetched, Loader};
use crate::pages::Pages;
use crate::playback::{Direction, Playback, SPEEDS};
use crate::view::Frame;

/// How far one notch of scroll zooms.
const SCROLL_ZOOM: f32 = 0.0025;

/// Behind the map and the controls, and showing through unpainted canvas.
pub const BACKGROUND_RGB: [u8; 3] = [0x14, 0x15, 0x18];
const BACKGROUND: Color32 =
    Color32::from_rgb(BACKGROUND_RGB[0], BACKGROUND_RGB[1], BACKGROUND_RGB[2]);
const TRACK: Color32 = Color32::from_rgb(0x24, 0x26, 0x2b);
const ACTIVITY: Color32 = Color32::from_rgb(0x5f, 0xb3, 0xa8);
/// The track and activity where a credited archive plays.
const ARCHIVED_TRACK: Color32 = Color32::from_rgb(0x2b, 0x28, 0x38);
const ARCHIVED_ACTIVITY: Color32 = Color32::from_rgb(0xa8, 0x96, 0xe0);
const UNWATCHED: Color32 = Color32::from_rgba_premultiplied(0x60, 0x48, 0x20, 0x60);
const PLAYHEAD: Color32 = Color32::from_rgb(0xf2, 0xf2, 0xf2);
/// Behind the credit, so it reads over any canvas.
const CREDIT_FILL: Color32 = Color32::from_rgba_premultiplied(0x10, 0x11, 0x13, 0xd8);

/// One timelapse of the chain: its files and its pages.
struct Part {
    loader: Loader,
    pages: Pages,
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
}

impl PlayerApp {
    /// A player for the timelapses at `sources`, oldest first: directories, or URLs. One
    /// that holds no timelapse is left out.
    pub fn new(cc: &eframe::CreationContext<'_>, sources: &[String]) -> Self {
        let render = cc
            .wgpu_render_state
            .as_ref()
            .expect("the player draws with wgpu");
        let gpu = MapGpu::new(&render.device, render.target_format, BACKGROUND_RGB);
        render
            .renderer
            .write()
            .callback_resources
            .insert(gpu.clone());
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        commands::attach(&cc.egui_ctx);
        let parts = sources
            .iter()
            .map(|source| {
                let ctx = cc.egui_ctx.clone();
                let mut loader = Loader::new(source, move || ctx.request_repaint());
                loader.manifest();
                Part {
                    loader,
                    pages: Pages::default(),
                    manifest: None,
                    missing: false,
                }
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
                    other => {
                        if let Some(error) = part.pages.receive(other) {
                            eprintln!("wpa-player: {error}");
                        }
                    }
                }
            }
        }
        if self.playback.is_some()
            || !self
                .parts
                .iter()
                .all(|part| part.manifest.is_some() || part.missing)
        {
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
        self.gpu
            .set_palette(&self.queue, &chain[self.drawing].palette);
        self.playback = Some(Playback::new(start, end));
    }

    /// Keyboard control of playback.
    fn keys(&mut self, ui: &egui::Ui) {
        let Some(p) = &mut self.playback else { return };
        if ui.ctx().egui_wants_keyboard_input() {
            return;
        }
        ui.input(|i| {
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

    fn controls(&mut self, ui: &mut egui::Ui) {
        let Some(p) = &mut self.playback else { return };
        let chain = manifests(&self.parts);
        ui.horizontal_centered(|ui| {
            let button = |ui: &mut egui::Ui, playing_this_way: bool, icon: &str, hint: &str| {
                let icon = if playing_this_way { "⏸" } else { icon };
                ui.add(egui::Button::new(egui::RichText::new(icon).size(16.0)).frame(false))
                    .on_hover_text(hint)
                    .clicked()
            };
            let backward = p.playing && p.direction == Direction::Backward;
            if button(ui, backward, "◀", "Play backward (J)") {
                if backward {
                    p.playing = false
                } else {
                    p.play(Direction::Backward)
                }
            }
            let forward = p.playing && p.direction == Direction::Forward;
            if button(ui, forward, "▶", "Play forward (L)") {
                if forward {
                    p.playing = false
                } else {
                    p.play(Direction::Forward)
                }
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                egui::ComboBox::from_id_salt("speed")
                    .selected_text(SPEEDS[p.speed].1)
                    .show_ui(ui, |ui| {
                        for (i, (_, name)) in SPEEDS.iter().enumerate().rev() {
                            ui.selectable_value(&mut p.speed, i, *name);
                        }
                    })
                    .response
                    .on_hover_text("Playback speed ([ and ])");
                ui.label(egui::RichText::new(format_time(p.t as u64)).monospace());
                if let Some(t) = timeline(ui, &chain, p.t) {
                    p.seek(t);
                }
            });
        });
    }

    fn map(&mut self, ui: &mut egui::Ui) {
        let rect = ui.max_rect();
        let response = ui.allocate_rect(rect, Sense::click_and_drag());
        let Some(playback) = &self.playback else {
            let text = self.error.as_deref().unwrap_or("Loading…");
            ui.painter().text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                text,
                egui::FontId::proportional(14.0),
                Color32::GRAY,
            );
            return;
        };
        let t = playback.t as u64;
        let chain = manifests(&self.parts);
        let (now, credit) = (chain::playing(&chain, t), chain::credit(&chain, t).cloned());
        let ppp = f64::from(ui.ctx().pixels_per_point());
        let size = [
            f64::from(rect.width()) * ppp,
            f64::from(rect.height()) * ppp,
        ];
        let camera = self
            .camera
            .get_or_insert_with(|| fit_tiles(chain::tiles(&chain), size));

        let now_s = ui.input(|i| i.time);
        if let Some(target) = commands::take() {
            let to = target.camera(ppp);
            self.flight = target
                .animate
                .then(|| (Flight::new(*camera, to, size), now_s));
            *camera = if target.animate { *camera } else { to };
        }
        if let Some((flight, began)) = &self.flight {
            *camera = flight.at(now_s - began);
            ui.ctx().request_repaint();
        }
        if self
            .flight
            .as_ref()
            .is_some_and(|(flight, began)| now_s - began >= flight.seconds)
        {
            self.flight = None;
        }

        // Dragging or zooming takes the camera back from a flight.
        if response.dragged() {
            self.flight = None;
            let d = response.drag_delta();
            camera.pan([f64::from(d.x) * ppp, f64::from(d.y) * ppp]);
        }
        if let Some(pointer) = response.hover_pos() {
            let (scroll, pinch) = ui.input(|i| (i.smooth_scroll_delta.y, i.zoom_delta()));
            let factor = f64::from(pinch * (scroll * SCROLL_ZOOM).exp());
            if factor != 1.0 {
                self.flight = None;
                let at = [
                    f64::from(pointer.x - rect.left()) * ppp,
                    f64::from(pointer.y - rect.top()) * ppp,
                ];
                camera.zoom_at(factor, at, size);
            }
        }

        // Another timelapse takes over the GPU's slots.
        if now != self.drawing {
            self.parts[self.drawing].pages.release_slots();
            self.drawing = now;
            let palette = &self.parts[now]
                .manifest
                .as_ref()
                .expect("a chained part has a manifest")
                .palette;
            self.gpu.set_palette(&self.queue, palette);
        }
        let frame = Frame::new(camera, size);
        let Part {
            loader,
            pages,
            manifest,
            ..
        } = &mut self.parts[now];
        let tiles = manifest
            .as_ref()
            .expect("a chained part has a manifest")
            .tiles;
        let (gpu, queue) = (&self.gpu, &self.queue);
        let table = pages.table(&frame, tiles, t, loader, &mut |page, slot, rows, bytes| {
            gpu.write(queue, page, slot, rows, bytes)
        });
        gpu.set_frame(queue, &frame, &table);
        ui.painter()
            .add(egui_wgpu::Callback::new_paint_callback(rect, MapPaint));
        if loader.busy() {
            let corner = rect.right_top() + Vec2::new(-12.0, 12.0);
            ui.painter().text(
                corner,
                egui::Align2::RIGHT_TOP,
                "Loading…",
                egui::FontId::proportional(12.0),
                Color32::GRAY,
            );
        }
        if let Some(source) = credit {
            show_credit(
                ui.ctx(),
                rect.left_bottom() + Vec2::new(12.0, -12.0),
                &source,
            );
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
            .exact_size(44.0)
            .frame(
                egui::Frame::NONE
                    .fill(BACKGROUND)
                    .inner_margin(egui::Margin::symmetric(12, 6)),
            )
            .show(ui, |ui| self.controls(ui));
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(BACKGROUND))
            .show(ui, |ui| self.map(ui));

        let busy = self.parts.iter().any(|part| part.loader.busy());
        if self.playback.as_ref().is_some_and(|p| p.playing) || busy {
            ui.ctx().request_repaint();
        }
    }
}

/// The chain's manifests, oldest first: every part's, once playback has started.
fn manifests(parts: &[Part]) -> Vec<&Manifest> {
    parts
        .iter()
        .filter_map(|part| part.manifest.as_ref())
        .collect()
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
                        let link = |name: &str, url: &str| {
                            egui::Hyperlink::from_label_and_url(name, url).open_in_new_tab(true)
                        };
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

/// A camera showing `tiles`, in a drawing area `size` physical pixels.
pub fn fit_tiles(tiles: TileBounds, size: [f64; 2]) -> Camera {
    let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
    Camera::fit(
        [edge(tiles.x[0]), edge(tiles.y[0])],
        [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)],
        size,
    )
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
        painter.line_segment(
            [
                Pos2::new(x, rect.bottom() - 3.0),
                Pos2::new(x, rect.bottom() - 3.0 - bar),
            ],
            Stroke::new(1.0, colours[column]),
        );
    }

    let x = x_of(t);
    painter.line_segment(
        [
            Pos2::new(x, rect.top() + 2.0),
            Pos2::new(x, rect.bottom() - 2.0),
        ],
        Stroke::new(2.0, PLAYHEAD),
    );

    let time_at = |pointer: Pos2| {
        start + f64::from((pointer.x - rect.left()) / rect.width()).clamp(0.0, 1.0) * span
    };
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
