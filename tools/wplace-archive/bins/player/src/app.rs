//! The player window: the map filling the window, and a control bar with play backward,
//! play forward, a timeline of activity to scrub, the current time and the playback speed.
//!
//! Keys: Space pauses or plays on; J plays backward and L forward (again: faster); K
//! pauses; ← and → skip a second of viewing; [ and ] change the speed.

use eframe::egui::{self, Color32, CornerRadius, Key, Pos2, Rect, Sense, Stroke, Vec2};
use eframe::egui_wgpu;
use wpa_codec::manifest::Manifest;
use wpa_pyramid::{PageId, TILE, level_for};

use crate::camera::Camera;
use crate::gpu::MapGpu;
use crate::loader::{Fetched, Loader};
use crate::pages::{Pages, wanted};
use crate::playback::{Direction, Playback, SPEEDS};

/// How far one notch of scroll zooms.
const SCROLL_ZOOM: f32 = 0.0025;

const BACKGROUND: Color32 = Color32::from_rgb(0x14, 0x15, 0x18);
const TRACK: Color32 = Color32::from_rgb(0x24, 0x26, 0x2b);
const ACTIVITY: Color32 = Color32::from_rgb(0x5f, 0xb3, 0xa8);
const UNWATCHED: Color32 = Color32::from_rgba_premultiplied(0x60, 0x48, 0x20, 0x60);
const PLAYHEAD: Color32 = Color32::from_rgb(0xf2, 0xf2, 0xf2);

pub struct PlayerApp {
    loader: Loader,
    pages: Pages,
    gpu: MapGpu,
    queue: eframe::wgpu::Queue,
    manifest: Option<Manifest>,
    error: Option<String>,
    camera: Option<Camera>,
    /// The clock, once the manifest says how long the timelapse is.
    playback: Option<Playback>,
}

impl PlayerApp {
    /// A player for the timelapse at `source`: a directory, or a URL.
    pub fn new(cc: &eframe::CreationContext<'_>, source: &str) -> Self {
        let render = cc.wgpu_render_state.as_ref().expect("the player draws with wgpu");
        let gpu = MapGpu::new(&render.device, render.target_format);
        render.renderer.write().callback_resources.insert(gpu.clone());
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        let ctx = cc.egui_ctx.clone();
        let mut loader = Loader::new(source, move || ctx.request_repaint());
        loader.manifest();
        Self {
            loader,
            pages: Pages::default(),
            gpu,
            queue: render.queue.clone(),
            manifest: None,
            error: None,
            camera: None,
            playback: None,
        }
    }

    fn take_fetched(&mut self) {
        for fetched in self.loader.drain() {
            match fetched {
                Fetched::Manifest(Ok(manifest)) => {
                    self.gpu.set_palette(&self.queue, &manifest.palette);
                    self.playback = Some(Playback::new(manifest.start_ms, manifest.end_ms));
                    self.manifest = Some(manifest);
                }
                Fetched::Manifest(Err(error)) => self.error = Some(format!("{error:#}")),
                other => {
                    if let Some(error) = self.pages.receive(other) {
                        eprintln!("wpa-player: {error}");
                    }
                }
            }
        }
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
        let (Some(manifest), Some(p)) = (&self.manifest, &mut self.playback) else { return };
        ui.horizontal_centered(|ui| {
            let button = |ui: &mut egui::Ui, playing_this_way: bool, icon: &str, hint: &str| {
                let icon = if playing_this_way { "⏸" } else { icon };
                ui.add(egui::Button::new(egui::RichText::new(icon).size(16.0)).frame(false))
                    .on_hover_text(hint)
                    .clicked()
            };
            let backward = p.playing && p.direction == Direction::Backward;
            if button(ui, backward, "◀", "Play backward (J)") {
                if backward { p.playing = false } else { p.play(Direction::Backward) }
            }
            let forward = p.playing && p.direction == Direction::Forward;
            if button(ui, forward, "▶", "Play forward (L)") {
                if forward { p.playing = false } else { p.play(Direction::Forward) }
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
                if let Some(t) = timeline(ui, manifest, p.t) {
                    p.seek(t);
                }
            });
        });
    }

    fn map(&mut self, ui: &mut egui::Ui) {
        let rect = ui.max_rect();
        let response = ui.allocate_rect(rect, Sense::click_and_drag());
        let Some(manifest) = &self.manifest else {
            let text = self.error.as_deref().unwrap_or("Loading…");
            ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, text, egui::FontId::proportional(14.0), Color32::GRAY);
            return;
        };
        let ppp = f64::from(ui.ctx().pixels_per_point());
        let size = [f64::from(rect.width()) * ppp, f64::from(rect.height()) * ppp];
        let tiles = manifest.tiles;
        let camera = self.camera.get_or_insert_with(|| fit_tiles(manifest, size));

        if response.dragged() {
            let d = response.drag_delta();
            camera.pan([f64::from(d.x) * ppp, f64::from(d.y) * ppp]);
        }
        if let Some(pointer) = response.hover_pos() {
            let (scroll, pinch) = ui.input(|i| (i.smooth_scroll_delta.y, i.zoom_delta()));
            let factor = f64::from(pinch * (scroll * SCROLL_ZOOM).exp());
            if factor != 1.0 {
                let at = [f64::from(pointer.x - rect.left()) * ppp, f64::from(pointer.y - rect.top()) * ppp];
                camera.zoom_at(factor, at, size);
            }
        }

        let camera = *camera;
        let level = level_for(1.0 / camera.zoom);
        let pages = wanted(level, tiles, camera.visible(size));
        let t = self.playback.as_ref().map_or(manifest.start_ms, |p| p.t as u64);
        let (gpu, queue) = (&self.gpu, &self.queue);
        let instances = self.pages.instances(
            &pages,
            t,
            &mut self.loader,
            &mut |slot, offset, bytes| gpu.write(queue, slot, offset, bytes),
            |page| page_rect(&camera, page, size),
        );
        gpu.set_frame(queue, [size[0] as f32, size[1] as f32], &instances);
        ui.painter().add(egui_wgpu::Callback::new_paint_callback(rect, MapPaint { count: instances.len() as u32 }));
        if self.loader.busy() {
            let corner = rect.right_top() + Vec2::new(-12.0, 12.0);
            ui.painter().text(corner, egui::Align2::RIGHT_TOP, "Loading…", egui::FontId::proportional(12.0), Color32::GRAY);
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
        self.pages.begin_frame();

        egui::Panel::bottom("controls")
            .exact_size(44.0)
            .frame(egui::Frame::NONE.fill(BACKGROUND).inner_margin(egui::Margin::symmetric(12, 6)))
            .show(ui, |ui| self.controls(ui));
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(BACKGROUND))
            .show(ui, |ui| self.map(ui));

        if self.playback.as_ref().is_some_and(|p| p.playing) || self.loader.busy() {
            ui.ctx().request_repaint();
        }
    }
}

/// Draws the frame's pages into egui's render pass.
struct MapPaint {
    count: u32,
}

impl egui_wgpu::CallbackTrait for MapPaint {
    fn paint(
        &self,
        _info: egui::PaintCallbackInfo,
        pass: &mut eframe::wgpu::RenderPass<'static>,
        resources: &egui_wgpu::CallbackResources,
    ) {
        if let Some(gpu) = resources.get::<MapGpu>() {
            gpu.draw(pass, self.count);
        }
    }
}

/// A camera showing every tile with history, in a drawing area `size` physical pixels.
pub fn fit_tiles(manifest: &Manifest, size: [f64; 2]) -> Camera {
    let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
    let tiles = manifest.tiles;
    Camera::fit([edge(tiles.x[0]), edge(tiles.y[0])], [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)], size)
}

/// A page's rectangle on screen, in physical pixels from the drawing area's top left.
pub fn page_rect(camera: &Camera, page: PageId, size: [f64; 2]) -> [f32; 4] {
    let (x, y) = page.origin();
    let span = f64::from(wpa_pyramid::PAGE * page.stride());
    let [x0, y0] = camera.screen([f64::from(x), f64::from(y)], size);
    let [x1, y1] = camera.screen([f64::from(x) + span, f64::from(y) + span], size);
    [x0 as f32, y0 as f32, x1 as f32, y1 as f32]
}

/// The timeline: activity over the whole timelapse, unwatched spans shaded, and the
/// playhead at `t`. Returns the time clicked or dragged to; playback carries on from there.
fn timeline(ui: &mut egui::Ui, manifest: &Manifest, t: f64) -> Option<f64> {
    let size = Vec2::new(ui.available_width().max(80.0), 28.0);
    let (rect, response) = ui.allocate_exact_size(size, Sense::click_and_drag());
    let painter = ui.painter_at(rect);
    painter.rect_filled(rect, CornerRadius::same(4), TRACK);

    let (start, end) = (manifest.start_ms as f64, manifest.end_ms as f64);
    let span = (end - start).max(1.0);
    let x_of = |ms: f64| rect.left() + ((ms - start) / span).clamp(0.0, 1.0) as f32 * rect.width();

    for [from, to] in &manifest.unwatched {
        let band = Rect::from_x_y_ranges(x_of(*from as f64)..=x_of(*to as f64), rect.y_range());
        painter.rect_filled(band, CornerRadius::ZERO, UNWATCHED);
    }

    let columns = rect.width().max(1.0) as usize;
    let mut heights = vec![0u64; columns];
    let activity = &manifest.activity;
    for (i, &count) in activity.counts.iter().enumerate() {
        let at = start + (i as f64 + 0.5) * activity.bucket_ms as f64;
        let column = ((x_of(at) - rect.left()) as usize).min(columns - 1);
        heights[column] += count;
    }
    let tallest = heights.iter().copied().max().unwrap_or(0).max(1) as f32;
    for (column, &h) in heights.iter().enumerate().filter(|(_, h)| **h > 0) {
        let x = rect.left() + column as f32 + 0.5;
        let bar = (h as f32 / tallest).sqrt() * (rect.height() - 6.0) + 1.0;
        painter.line_segment([Pos2::new(x, rect.bottom() - 3.0), Pos2::new(x, rect.bottom() - 3.0 - bar)], Stroke::new(1.0, ACTIVITY));
    }

    let x = x_of(t);
    painter.line_segment([Pos2::new(x, rect.top() + 2.0), Pos2::new(x, rect.bottom() - 2.0)], Stroke::new(2.0, PLAYHEAD));

    let time_at = |pointer: Pos2| start + f64::from((pointer.x - rect.left()) / rect.width()).clamp(0.0, 1.0) * span;
    let seek = response.interact_pointer_pos().map(time_at);
    response.on_hover_ui_at_pointer(|ui| {
        if let Some(pointer) = ui.ctx().pointer_hover_pos() {
            ui.label(format_time(time_at(pointer) as u64));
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
