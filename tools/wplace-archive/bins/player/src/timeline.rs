//! The control bar's timeline, zoomable like a video editor's so a short stretch of a long
//! archive is easy to scrub, and simple enough for touch.
//!
//! From the top: a time ruler with tick labels that carries the playhead's handle (drag the
//! handle, or tap the ruler, to scrub), the activity track (drag it to pan), centred in line
//! with the bar's buttons, and below it, only while zoomed in, an overview strip of the whole
//! archive with the visible [`Window`] marked (drag or tap it to move the window). The wheel or a pinch zooms around the pointer; a
//! double-click or the fit button shows the whole archive again. While playing zoomed in, the
//! window follows the playhead past its edge. On the focused timeline, + and − zoom around
//! the playhead and 0 shows the whole archive.
//!
//! Each historical snapshot is a line at its capture time. Live activity fills its bucket.

use chrono::{DateTime, Datelike, TimeZone, Utc};
use eframe::egui::{self, Color32, CornerRadius, Key, Pos2, Rect, Sense, Stroke, Vec2};
use wpa_codec::manifest::{Manifest, Provenance};

use crate::app::{PIXEL_EDGE, format_time};
use crate::chain;
use crate::commands;
use crate::theme::{self, Palette};

const MINUTE_MS: f64 = 60_000.0;
const HOUR_MS: f64 = 60.0 * MINUTE_MS;
const DAY_MS: f64 = 24.0 * HOUR_MS;
/// The narrowest window: an hour, the activity's bucket.
const MIN_SPAN_MS: f64 = HOUR_MS;
/// Where the window puts the playhead when it follows it past an edge: this share of the
/// window behind it, so playback runs on across most of the track.
const FOLLOW_BEHIND: f64 = 0.1;
/// How far one notch of the wheel zooms, and one press of + or −.
const WHEEL_ZOOM: f32 = 0.004;
const KEY_ZOOM: f64 = 2.0;
/// The least room between tick labels, in points.
const TICK_GAP: f32 = 72.0;

/// Heights of the timeline and its rows, in points. The track is centred in it, in line with
/// the bar's buttons, with the ruler above it and, while zoomed in, the overview below it
/// like a scrollbar, so zooming moves nothing.
const HEIGHT: f32 = 60.0;
const TRACK: f32 = 28.0;
const RULER: f32 = 16.0;
const OVERVIEW: f32 = 6.0;
const OVERVIEW_GAP: f32 = 3.0;
/// How far from the playhead's handle a press still takes it, in points.
const HANDLE_REACH: f32 = 12.0;
/// The playhead's handle on the ruler, in points across.
const HANDLE_WIDTH: f32 = 12.0;
/// The track's corners, in points; square in the pixel style ([`theme::corner`]).
const TRACK_CORNER: u8 = 6;
/// How faint the activity still ahead of the playhead is, beside what has played.
const AHEAD: f32 = 0.45;
/// How faint the activity's area is at the track's bottom, beside its top.
const AREA_FOOT: f32 = 0.3;
/// The spacing of the hatching over spans nobody watched, in points; a span narrower than two
/// lines of it is shaded instead.
const HATCH_GAP: f32 = 5.0;
/// Columns either side a column's activity is averaged with, so the area's edge reads as a
/// shape rather than per-pixel noise.
const SMOOTHING: usize = 2;

/// The stretch of the archive the track shows, in Unix milliseconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Window {
    pub from: f64,
    pub to: f64,
}

impl Window {
    /// The whole archive, `bounds`.
    pub fn whole(bounds: [f64; 2]) -> Self {
        Self { from: bounds[0], to: bounds[1] }
    }

    pub fn span(&self) -> f64 {
        self.to - self.from
    }

    /// Whether it shows all of `bounds`.
    pub fn is_whole(&self, bounds: [f64; 2]) -> bool {
        self.span() >= bounds[1] - bounds[0] - 1.0
    }

    /// Zoomed `factor` times closer (below 1, further out), keeping time `at` where it is on
    /// the track; no narrower than an hour, and within `bounds`.
    pub fn zoom(self, factor: f64, at: f64, bounds: [f64; 2]) -> Self {
        let whole = bounds[1] - bounds[0];
        let span = (self.span() / factor).clamp(MIN_SPAN_MS.min(whole), whole);
        let share = (at - self.from) / self.span();
        let from = at - share * span;
        Self { from, to: from + span }.within(bounds)
    }

    /// Moved later by `by` milliseconds (earlier when negative), within `bounds`.
    pub fn pan(self, by: f64, bounds: [f64; 2]) -> Self {
        Self { from: self.from + by, to: self.to + by }.within(bounds)
    }

    /// Moved to keep `t` in view once it passes an edge, with most of the window ahead of it
    /// the way it ran out.
    pub fn follow(self, t: f64, bounds: [f64; 2]) -> Self {
        let span = self.span();
        if t > self.to {
            self.pan(t - FOLLOW_BEHIND * span - self.from, bounds)
        } else if t < self.from {
            self.pan(t + FOLLOW_BEHIND * span - self.to, bounds)
        } else {
            self
        }
    }

    /// Shifted, keeping its span, to lie within `bounds`.
    fn within(self, bounds: [f64; 2]) -> Self {
        let span = self.span().min(bounds[1] - bounds[0]);
        let from = self.from.clamp(bounds[0], bounds[1] - span);
        Self { from, to: from + span }
    }

    /// The x of time `t` on a track from `left`, `width` points wide.
    fn x(&self, t: f64, left: f32, width: f32) -> f32 {
        left + ((t - self.from) / self.span()) as f32 * width
    }

    /// The time at `x` on a track from `left`, `width` points wide, kept within the window.
    fn time(&self, x: f32, left: f32, width: f32) -> f64 {
        self.from + f64::from((x - left) / width).clamp(0.0, 1.0) * self.span()
    }
}

/// How tick labels read at a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Unit {
    /// `14:30`, or the day at midnight.
    Clock,
    /// `Dec 11`.
    Day,
    /// `Dec`, or the year in January.
    Month,
}

/// Tick steps below a month, shortest first, in milliseconds.
const STEPS: [f64; 13] = [
    MINUTE_MS,
    5.0 * MINUTE_MS,
    15.0 * MINUTE_MS,
    30.0 * MINUTE_MS,
    HOUR_MS,
    3.0 * HOUR_MS,
    6.0 * HOUR_MS,
    12.0 * HOUR_MS,
    DAY_MS,
    2.0 * DAY_MS,
    7.0 * DAY_MS,
    14.0 * DAY_MS,
    f64::INFINITY,
];
/// Months between ticks past two weeks.
const MONTH_STEPS: [u32; 4] = [1, 3, 6, 12];

/// The ticks of `window` drawn `width` points wide, at least [`TICK_GAP`] apart, aligned to UTC
/// minutes, hours, days or months, with their labels.
fn ticks(window: Window, width: f32) -> Vec<(f64, String)> {
    let least = window.span() * f64::from(TICK_GAP / width.max(1.0));
    let label = |t: f64, unit: Unit| {
        let time = DateTime::from_timestamp_millis(t as i64).unwrap_or_default();
        let midnight = t.rem_euclid(DAY_MS) == 0.0;
        match unit {
            Unit::Clock if !midnight => time.format("%H:%M").to_string(),
            Unit::Clock | Unit::Day => time.format("%b %-d").to_string(),
            Unit::Month if time.month() == 1 => time.format("%Y").to_string(),
            Unit::Month => time.format("%b").to_string(),
        }
    };
    let step = STEPS.into_iter().find(|&step| step >= least).unwrap_or(f64::INFINITY);
    if step.is_finite() {
        let unit = if step < DAY_MS { Unit::Clock } else { Unit::Day };
        let first = (window.from / step).ceil() * step;
        return (0..)
            .map(|i| first + f64::from(i) * step)
            .take_while(|&t| t <= window.to)
            .map(|t| (t, label(t, unit)))
            .collect();
    }
    // Months counted from year 0, so a step of 3, 6 or 12 starts on a quarter, half or year.
    let step = MONTH_STEPS.into_iter().find(|&m| f64::from(m) * 30.0 * DAY_MS >= least).unwrap_or(12) as i32;
    let start = DateTime::from_timestamp_millis(window.from as i64).unwrap_or_default();
    let month = start.year() * 12 + start.month0() as i32;
    let first = month + (step - month % step) % step;
    (0..)
        .map(|i| first + i * step)
        .map_while(|month| Utc.with_ymd_and_hms(month / 12, (month % 12) as u32 + 1, 1, 0, 0, 0).single())
        .map(|time| time.timestamp_millis() as f64)
        .take_while(|&t| t <= window.to)
        .filter(|&t| t >= window.from)
        .map(|t| (t, label(t, Unit::Month)))
        .collect()
}

/// What a press on the timeline is doing until it lets go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Drag {
    /// The playhead's handle, or the ruler: moves the playhead.
    Scrub,
    /// The track: moves the window.
    Pan,
    /// The overview: moves the window to the pointer.
    Overview,
}

/// Cached ruler ticks for `(window, width)`, avoiding `chrono` formatting every frame.
struct RulerCache {
    window: [u64; 2],
    width: u32,
    ticks: Vec<(f64, String)>,
}

/// One cached snapshot (or shared live-edge) mark within a column.
struct CachedMark {
    column: usize,
    manifest: usize,
    at: u64,
    is_snapshot: bool,
}

/// Cached activity curve, snapshot marks, and unwatched spans for `(window, columns, chain)`.
struct TrackCache {
    window: [u64; 2],
    columns: usize,
    chain_sig: Vec<(u64, u64, usize, usize, usize)>,
    smooth: Vec<f32>,
    tallest: f32,
    unwatched: Vec<[f64; 2]>,
    marks: Vec<CachedMark>,
    mark_shares: Vec<f32>,
}

/// The timeline's state between frames.
#[derive(Default)]
pub struct Timeline {
    window: Option<Window>,
    drag: Option<Drag>,
    ruler_cache: Option<RulerCache>,
    track_cache: Option<TrackCache>,
}

impl Timeline {
    /// The stretch of the timeline `bounds` the track shows: all of it until zoomed. Bounds
    /// change as the archive grows or a timelapse is set aside, so the whole timeline is never
    /// kept, and a zoomed window moves back within them.
    pub fn window(&self, bounds: [f64; 2]) -> Window {
        self.window.map_or(Window::whole(bounds), |window| window.within(bounds))
    }

    /// The button that shows the whole archive again, enabled while zoomed in, placed by the
    /// bar beside the timeline or beneath it.
    pub fn fit(&mut self, ui: &mut egui::Ui, palette: &Palette, chain: &[&Manifest]) {
        let bounds = chain::bounds(chain).map(|ms| ms as f64);
        if fit_button(ui, palette, !self.window(bounds).is_whole(bounds)) {
            self.window = None;
        }
    }

    /// Draws the timeline for `chain` in `palette`'s colours with the playhead at `t`, filling
    /// the width left, and handles its input. Returns the time scrubbed to; playback carries
    /// on from there.
    pub fn show(&mut self, ui: &mut egui::Ui, palette: &Palette, chain: &[&Manifest], t: f64, playing: bool) -> Option<f64> {
        let bounds = chain::bounds(chain).map(|ms| ms as f64);
        let mut window = self.window(bounds);
        if playing && !window.is_whole(bounds) {
            window = window.follow(t, bounds);
        }

        let fit = !window.is_whole(bounds);
        let size = Vec2::new(ui.available_width().max(80.0), HEIGHT);
        let (rect, response) = ui.allocate_exact_size(size, Sense::click_and_drag());
        let frame = Rect::from_center_size(rect.center(), Vec2::new(rect.width(), TRACK));
        // The ruler, marks and pointer all use the space inside the ink frame.
        let track = if commands::pixel() { frame.shrink2(Vec2::new(PIXEL_EDGE, 0.0)) } else { frame };
        let ruler = Rect::from_x_y_ranges(track.x_range(), track.top() - RULER..=track.top());
        let overview_top = track.bottom() + OVERVIEW_GAP;
        let overview = Rect::from_x_y_ranges(track.x_range(), overview_top..=overview_top + OVERVIEW);
        let (left, width) = (track.left(), track.width());

        let mut seek = None;
        // Wheel or pinch zooms around the pointer; a sideways swipe pans.
        if let Some(pointer) = response.hover_pos() {
            let (scroll, pinch) = ui.input(|i| (i.smooth_scroll_delta, i.zoom_delta()));
            let factor = f64::from(pinch * (scroll.y * WHEEL_ZOOM).exp());
            if factor != 1.0 {
                window = window.zoom(factor, window.time(pointer.x, left, width), bounds);
            }
            if scroll.x != 0.0 {
                window = window.pan(-f64::from(scroll.x / width) * window.span(), bounds);
            }
        }
        if response.drag_started()
            && let Some(at) = response.interact_pointer_pos()
        {
            let handle = (at.x - window.x(t, left, width)).abs() <= HANDLE_REACH;
            self.drag = Some(if fit && at.y > track.bottom() {
                Drag::Overview
            } else if at.y < track.top() || handle {
                Drag::Scrub
            } else {
                Drag::Pan
            });
        }
        let pointer = response.interact_pointer_pos();
        match (self.drag, pointer) {
            (Some(Drag::Scrub), Some(at)) => seek = Some(window.time(at.x, left, width)),
            (Some(Drag::Pan), _) => window = window.pan(-f64::from(response.drag_delta().x / width) * window.span(), bounds),
            (Some(Drag::Overview), Some(at)) => window = centred(window, Window::whole(bounds).time(at.x, left, width), bounds),
            _ => {}
        }
        if response.drag_stopped() {
            self.drag = None;
        }
        if response.clicked()
            && let Some(at) = pointer
        {
            response.request_focus();
            if fit && at.y > track.bottom() {
                window = centred(window, Window::whole(bounds).time(at.x, left, width), bounds);
            } else if at.y < track.top() {
                seek = Some(window.time(at.x, left, width));
            }
        }
        if response.double_clicked() {
            window = Window::whole(bounds);
        }
        if response.has_focus() {
            let (zoom_in, zoom_out, whole) = ui.input(|i| {
                (
                    i.key_pressed(Key::Plus) || i.key_pressed(Key::Equals),
                    i.key_pressed(Key::Minus),
                    i.key_pressed(Key::Num0),
                )
            });
            let around = t.clamp(window.from, window.to);
            if zoom_in {
                window = window.zoom(KEY_ZOOM, around, bounds);
            }
            if zoom_out {
                window = window.zoom(1.0 / KEY_ZOOM, around, bounds);
            }
            if whole {
                window = Window::whole(bounds);
            }
        }
        self.window = (!window.is_whole(bounds)).then_some(window);

        let painter = ui.painter_at(rect);
        if !window.is_whole(bounds) {
            draw_overview(&painter, palette, overview, window, bounds, t);
        }
        let x = window.x(t, left, width);
        draw_ruler_cached(&painter, palette, ruler, window, &mut self.ruler_cache);
        let hovered = draw_track_cached(&painter, palette, track, chain, window, x, Some(&mut self.track_cache));
        if commands::pixel() {
            painter.rect_stroke(frame, CornerRadius::ZERO, Stroke::new(PIXEL_EDGE, palette.ink), egui::StrokeKind::Inside);
        }
        // The snapshot line itself guides the pointer when hovering a mark.
        if self.drag.is_none() && hovered.is_none()
            && let Some(pointer) = response.hover_pos()
        {
            let hover = pointer.x.clamp(left, track.right());
            painter.line_segment([Pos2::new(hover, track.top()), Pos2::new(hover, track.bottom())], Stroke::new(1.0, palette.muted));
        }
        if (left..=track.right()).contains(&x) {
            let playhead = palette.playhead;
            painter.line_segment([Pos2::new(x, ruler.center().y), Pos2::new(x, track.bottom() - 2.0)], Stroke::new(2.0, playhead));
            let handle = Rect::from_center_size(Pos2::new(x, ruler.center().y), Vec2::new(HANDLE_WIDTH, RULER - 2.0));
            if commands::pixel() {
                // Wplace's slider thumb: square, framed in ink, shaded at its bottom right.
                painter.rect_filled(handle, CornerRadius::ZERO, palette.ink);
                let face = handle.shrink(PIXEL_EDGE);
                painter.rect_filled(face, CornerRadius::ZERO, palette.button_shade);
                painter.rect_filled(Rect::from_min_max(face.min, face.max - Vec2::splat(PIXEL_EDGE)), CornerRadius::ZERO, playhead);
            } else {
                painter.rect_filled(handle, CornerRadius::same(3), playhead);
            }
        }
        if response.has_focus() {
            let (corner, colour) = if commands::pixel() { (CornerRadius::ZERO, theme::PRIMARY) } else { (CornerRadius::same(TRACK_CORNER), palette.accent) };
            painter.rect_stroke(frame, corner, Stroke::new(1.5, colour), egui::StrokeKind::Outside);
        }

        response.on_hover_ui_at_pointer(|ui| {
            if let Some(pointer) = ui.ctx().pointer_hover_pos() {
                let at = hovered.unwrap_or_else(|| window.time(pointer.x, left, width) as u64);
                ui.label(format_time(at));
                if let Some(source) = chain::credit(chain, at) {
                    ui.colored_label(palette.snapshot(source), format!("Snapshots from {}", source.name));
                }
            }
        });
        seek
    }
}

/// `window` moved to centre on `t`.
fn centred(window: Window, t: f64, bounds: [f64; 2]) -> Window {
    window.pan(t - (window.from + window.to) / 2.0, bounds)
}

/// The button that shows the whole archive again, enabled while zoomed in. Returns whether
/// it was clicked.
fn fit_button(ui: &mut egui::Ui, palette: &Palette, enabled: bool) -> bool {
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(28.0), if enabled { Sense::click() } else { Sense::hover() });
    let response = response.on_hover_text("Show the whole archive (0)");
    let painter = ui.painter();
    if enabled && commands::pixel() {
        theme::bevel(painter, rect, theme::Bevel::button(palette).interact(&response));
    } else if enabled && response.hovered() {
        painter.rect_filled(rect, CornerRadius::same(6), palette.hover);
    }
    // Two arrows pointing apart: the window widening to the whole archive.
    let colour = if enabled { palette.text } else { palette.border };
    let stroke = Stroke::new(1.5, colour);
    let c = rect.center();
    for side in [-1.0, 1.0] {
        let tip = Pos2::new(c.x + 7.0 * side, c.y);
        painter.line_segment([Pos2::new(c.x + 2.0 * side, c.y), tip], stroke);
        painter.line_segment([tip, Pos2::new(tip.x - 3.0 * side, c.y - 3.0)], stroke);
        painter.line_segment([tip, Pos2::new(tip.x - 3.0 * side, c.y + 3.0)], stroke);
    }
    painter.line_segment([Pos2::new(c.x, c.y - 6.0), Pos2::new(c.x, c.y + 6.0)], Stroke::new(1.0, colour));
    enabled && response.clicked()
}

/// The whole archive in `rect`, the visible `window` marked on it, and the playhead.
fn draw_overview(painter: &egui::Painter, palette: &Palette, rect: Rect, window: Window, bounds: [f64; 2], t: f64) {
    let whole = Window::whole(bounds);
    let corner = theme::corner(2);
    painter.rect_filled(rect, corner, palette.raised);
    let x = |t: f64| whole.x(t, rect.left(), rect.width());
    let shown = Rect::from_x_y_ranges(x(window.from)..=x(window.to).max(x(window.from) + 2.0), rect.y_range());
    painter.rect_filled(shown, corner, palette.selected);
    painter.rect_stroke(shown, corner, Stroke::new(1.0, palette.muted), egui::StrokeKind::Inside);
    painter.line_segment([Pos2::new(x(t), rect.top()), Pos2::new(x(t), rect.bottom())], Stroke::new(1.0, palette.playhead));
}

/// The ruler: each tick a short mark above the track with its label centred over it, leaving
/// out a label that would run off either end.
fn draw_ruler_cached(painter: &egui::Painter, palette: &Palette, ruler: Rect, window: Window, cache: &mut Option<RulerCache>) {
    let key = ([window.from.to_bits(), window.to.to_bits()], ruler.width().to_bits());
    let cached = match cache {
        Some(c) if c.window == key.0 && c.width == key.1 => c,
        slot => slot.insert(RulerCache { window: key.0, width: key.1, ticks: ticks(window, ruler.width()) }),
    };
    let font = theme::font(10.0);
    for (t, label) in &cached.ticks {
        let x = window.x(*t, ruler.left(), ruler.width());
        painter.line_segment([Pos2::new(x, ruler.bottom() - 4.0), Pos2::new(x, ruler.bottom() - 1.0)], Stroke::new(1.0, palette.border));
        let galley = painter.layout_no_wrap(label.clone(), font.clone(), palette.muted);
        let half = galley.size().x / 2.0;
        if x - half < ruler.left() || x + half > ruler.right() {
            continue;
        }
        painter.galley(Pos2::new(x - half, ruler.bottom() - 5.0 - galley.size().y), galley, palette.muted);
    }
}

/// One source's part of a line, with the capture time for its tooltip.
struct Mark<'a> {
    column: usize,
    source: Option<&'a Provenance>,
    at: u64,
}

/// Draw snapshot lines and live activity. Return the time of the mark under the pointer.
#[cfg_attr(not(test), allow(dead_code))]
fn draw_track(painter: &egui::Painter, palette: &Palette, rect: Rect, chain: &[&Manifest], window: Window, played: f32) -> Option<u64> {
    draw_track_cached(painter, palette, rect, chain, window, played, None)
}

fn draw_track_cached(
    painter: &egui::Painter,
    palette: &Palette,
    rect: Rect,
    chain: &[&Manifest],
    window: Window,
    played: f32,
    cache: Option<&mut Option<TrackCache>>,
) -> Option<u64> {
    let corner = theme::corner(TRACK_CORNER);
    painter.rect_filled(rect, corner, palette.raised);
    let (left, width) = (rect.left(), rect.width());
    let x = |t: f64| window.x(t, left, width).clamp(left, rect.right());
    let columns = width.max(1.0) as usize;
    let pointer = painter.ctx().pointer_hover_pos().filter(|&p| rect.contains(p));
    let window_key = [window.from.to_bits(), window.to.to_bits()];

    // Cached path whenever the pointer isn't over the track (the common case during playback
    // and idle): snapshot tooltip disambiguation only depends on the pointer position.
    if pointer.is_none()
        && let Some(slot) = cache
    {
        let hit = slot.as_ref().is_some_and(|c| {
            c.window == window_key
                && c.columns == columns
                && c.chain_sig.len() == chain.len()
                && c.chain_sig.iter().zip(chain).all(|(&(s, e, a, u, sn), m)| {
                    s == m.start_ms
                        && e == m.end_ms
                        && a == m.activity.counts.len()
                        && u == m.unwatched.len()
                        && sn == m.source.as_ref().map_or(0, |src| src.snapshots.len())
                })
        });
        if !hit {
            let mut heights = vec![0u64; columns];
            let mut unwatched = Vec::new();
            let mut marks = Vec::<CachedMark>::new();
            for (i, manifest) in chain.iter().enumerate() {
                let [from, to] = chain::span(chain, i).map(|ms| ms as f64);
                for (at, count) in chain::activity(manifest) {
                    let start = at as f64;
                    if start > window.to || start > to || (start == to && i + 1 < chain.len()) {
                        break;
                    }
                    if start < from {
                        continue;
                    }
                    if let Some(sources) = &manifest.source {
                        if start < window.from {
                            continue;
                        }
                        let column = ((x(start) - left) as usize).min(columns - 1);
                        heights[column] += count;
                        let source = sources.at(at);
                        let seen = marks
                            .iter()
                            .rev()
                            .take_while(|m| m.column == column)
                            .any(|m| m.is_snapshot && chain[m.manifest].source.as_ref().is_some_and(|s| s.at(m.at) == source));
                        if !seen {
                            marks.push(CachedMark { column, manifest: i, at, is_snapshot: true });
                        }
                        continue;
                    }
                    let end = (start + manifest.activity.bucket_ms as f64).min(to);
                    if end <= window.from {
                        continue;
                    }
                    let [x0, x1] = [start, end].map(|t| window.x(t, left, width) - left);
                    let first = x0.max(0.0).ceil() as usize;
                    let last = (x1 - 1.0).min(columns as f32).floor() as usize;
                    let range = if first >= last {
                        let column = ((x0 + x1) / 2.0).clamp(0.0, columns as f32 - 1.0) as usize;
                        heights[column] += count;
                        column..column + 1
                    } else {
                        for height in &mut heights[first..last] {
                            *height = (*height).max(count);
                        }
                        first..last
                    };
                    if let Some(mark) = marks.last()
                        && range.contains(&mark.column)
                        && mark.is_snapshot
                    {
                        marks.push(CachedMark { column: mark.column, manifest: i, at, is_snapshot: false });
                    }
                }
                for [gap_from, gap_to] in &manifest.unwatched {
                    let (gap_from, gap_to) = ((*gap_from as f64).max(from), (*gap_to as f64).min(to));
                    if gap_from < gap_to {
                        unwatched.push([gap_from, gap_to]);
                    }
                }
            }
            let shares: Vec<f32> = heights.iter().map(|&h| (h as f32).sqrt()).collect();
            let mut smooth: Vec<f32> = (0..columns)
                .map(|c| {
                    let near = &shares[c.saturating_sub(SMOOTHING)..(c + SMOOTHING + 1).min(columns)];
                    if shares[c] == 0.0 { 0.0 } else { near.iter().sum::<f32>() / near.len() as f32 }
                })
                .collect();
            let tallest = smooth.iter().copied().fold(0.0, f32::max).max(f32::EPSILON);
            let mut mark_shares = Vec::new();
            for group in marks.chunk_by(|a, b| a.column == b.column) {
                mark_shares.push(std::mem::take(&mut smooth[group[0].column]));
            }
            let chain_sig = chain
                .iter()
                .map(|m| (m.start_ms, m.end_ms, m.activity.counts.len(), m.unwatched.len(), m.source.as_ref().map_or(0, |s| s.snapshots.len())))
                .collect();
            *slot = Some(TrackCache { window: window_key, columns, chain_sig, smooth, tallest, unwatched, marks, mark_shares });
        }
        let cached = slot.as_ref().expect("populated above");
        for &[gap_from, gap_to] in &cached.unwatched {
            hatch(painter, Rect::from_x_y_ranges(x(gap_from)..=x(gap_to), rect.y_range()), palette.unwatched);
        }
        let (foot, room) = (rect.bottom() - 1.0, rect.height() - 6.0);
        let mut lines = egui::Mesh::default();
        let baseline = if commands::pixel() { rect.bottom() - PIXEL_EDGE } else { foot };
        for (group, &share) in cached.marks.chunk_by(|a, b| a.column == b.column).zip(&cached.mark_shares) {
            let x = left + group[0].column as f32;
            let step = ((1.0 + share / cached.tallest * room) / group.len() as f32).max(2.0);
            for (i, mark) in group.iter().enumerate() {
                let bottom = baseline - i as f32 * step;
                let colour = if mark.is_snapshot {
                    palette.snapshot(chain[mark.manifest].source.as_ref().expect("snapshot manifest").at(mark.at))
                } else {
                    palette.accent
                };
                let colour = if x + 0.5 <= played { colour } else { colour.gamma_multiply(AHEAD) };
                lines.add_colored_rect(Rect::from_x_y_ranges(x..=x + 1.0, bottom - step..=bottom), colour);
            }
        }
        paint_live_area(painter, palette, rect, played, &cached.smooth, cached.tallest);
        if !lines.is_empty() {
            painter.add(lines);
        }
        return None;
    }

    let mut heights = vec![0u64; columns];
    let pointer_time = pointer.map(|p| window.time(p.x, left, width) as u64);
    let mut marks = Vec::<Mark>::new();
    for (i, manifest) in chain.iter().enumerate() {
        let [from, to] = chain::span(chain, i).map(|ms| ms as f64);
        for (at, count) in chain::activity(manifest) {
            let start = at as f64;
            if start > window.to || start > to || (start == to && i + 1 < chain.len()) {
                break;
            }
            if start < from {
                continue;
            }
            if let Some(sources) = &manifest.source {
                if start < window.from {
                    continue;
                }
                let column = ((x(start) - left) as usize).min(columns - 1);
                heights[column] += count;
                let source = Some(sources.at(at));
                // Repeated captures from one source share a segment. Name the closest one.
                let mut here = marks.iter_mut().rev().take_while(|m| m.column == column);
                if let Some(mark) = here.find(|m| m.source == source) {
                    if pointer_time.is_some_and(|t| t.abs_diff(at) < t.abs_diff(mark.at)) {
                        mark.at = at;
                    }
                } else {
                    marks.push(Mark { column, source, at });
                }
                continue;
            }
            let end = (start + manifest.activity.bucket_ms as f64).min(to);
            if end <= window.from {
                continue;
            }
            let [x0, x1] = [start, end].map(|t| window.x(t, left, width) - left);
            // Reserve a gap before the next bar only if a full column remains.
            let first = x0.max(0.0).ceil() as usize;
            let last = (x1 - 1.0).min(columns as f32).floor() as usize;
            let range = if first >= last {
                let column = ((x0 + x1) / 2.0).clamp(0.0, columns as f32 - 1.0) as usize;
                heights[column] += count;
                column..column + 1
            } else {
                for height in &mut heights[first..last] {
                    *height = (*height).max(count);
                }
                first..last
            };
            // The first live bucket can share a column with the final snapshot.
            if let Some(mark) = marks.last() && range.contains(&mark.column) && mark.source.is_some() {
                marks.push(Mark { column: mark.column, source: None, at });
            }
        }
        for [gap_from, gap_to] in &manifest.unwatched {
            let (gap_from, gap_to) = ((*gap_from as f64).max(from), (*gap_to as f64).min(to));
            if gap_from < gap_to {
                hatch(painter, Rect::from_x_y_ranges(x(gap_from)..=x(gap_to), rect.y_range()), palette.unwatched);
            }
        }
    }
    // Use the same activity scale for snapshots and the live recording.
    let shares: Vec<f32> = heights.iter().map(|&h| (h as f32).sqrt()).collect();
    let mut smooth: Vec<f32> = (0..columns)
        .map(|c| {
            let near = &shares[c.saturating_sub(SMOOTHING)..(c + SMOOTHING + 1).min(columns)];
            if shares[c] == 0.0 { 0.0 } else { near.iter().sum::<f32>() / near.len() as f32 }
        })
        .collect();
    let tallest = smooth.iter().copied().fold(0.0, f32::max).max(f32::EPSILON);
    let (foot, room) = (rect.bottom() - 1.0, rect.height() - 6.0);
    // When zoomed out, split a line between all the sources sharing its column.
    // Keep at least two points per source so small insertions are still visible.
    let mut lines = egui::Mesh::default();
    let baseline = if commands::pixel() { rect.bottom() - PIXEL_EDGE } else { foot };
    let mut hovered = None;
    for group in marks.chunk_by(|a, b| a.column == b.column) {
        let column = group[0].column;
        let x = left + column as f32;
        let share = std::mem::take(&mut smooth[column]);
        let step = ((1.0 + share / tallest * room) / group.len() as f32).max(2.0);
        for (i, mark) in group.iter().enumerate() {
            let bottom = baseline - i as f32 * step;
            let colour = mark.source.map_or(palette.accent, |source| palette.snapshot(source));
            let colour = if x + 0.5 <= played { colour } else { colour.gamma_multiply(AHEAD) };
            let segment = Rect::from_x_y_ranges(x..=x + 1.0, bottom - step..=bottom);
            lines.add_colored_rect(segment, colour);
            if pointer.is_some_and(|p| segment.contains(p)) {
                hovered = Some(mark.at);
            }
        }
    }
    paint_live_area(painter, palette, rect, played, &smooth, tallest);
    painter.add(lines);
    hovered
}

/// Emit the live activity area mesh, coalescing collinear runs of equal height and colour so
/// egui uploads and rasterizes far fewer triangles without changing any pixel.
fn paint_live_area(
    painter: &egui::Painter,
    palette: &Palette,
    rect: Rect,
    played: f32,
    smooth: &[f32],
    tallest: f32,
) {
    let (left, foot, room) = (rect.left(), rect.bottom() - 1.0, rect.height() - 6.0);
    let mut area = egui::Mesh::default();
    let ahead_top = palette.accent.gamma_multiply(AHEAD);
    let played_foot = palette.accent.gamma_multiply(AREA_FOOT);
    let ahead_foot = ahead_top.gamma_multiply(AREA_FOOT);
    let n = smooth.len();
    let mut emitted = 0u32;
    for column in 0..n {
        let share = smooth[column];
        let x = left + column as f32 + 0.5;
        let is_played = x <= played;
        // Skip interior columns of a flat run with identical colour on both sides.
        if column > 0 && column + 1 < n {
            let prev_played = left + (column - 1) as f32 + 0.5 <= played;
            let next_played = left + (column + 1) as f32 + 0.5 <= played;
            if share == smooth[column - 1] && share == smooth[column + 1] && is_played == prev_played && is_played == next_played {
                continue;
            }
        }
        let top = if share == 0.0 { foot } else { foot - 1.0 - share / tallest * room };
        let (c_top, c_foot) = if is_played { (palette.accent, played_foot) } else { (ahead_top, ahead_foot) };
        area.colored_vertex(Pos2::new(x, foot), c_foot);
        area.colored_vertex(Pos2::new(x, top), c_top);
        if emitted > 0 {
            let at = 2 * emitted;
            area.add_triangle(at - 2, at - 1, at);
            area.add_triangle(at - 1, at + 1, at);
        }
        emitted += 1;
    }
    painter.add(area);
}

/// Diagonal lines across `rect`, clipped to it, or a plain shade when it's too narrow for them.
fn hatch(painter: &egui::Painter, rect: Rect, colour: Color32) {
    if rect.width() < 2.0 * HATCH_GAP {
        painter.rect_filled(rect, CornerRadius::ZERO, colour.gamma_multiply(0.5));
        return;
    }
    let painter = painter.with_clip_rect(rect.intersect(painter.clip_rect()));
    let mut x = rect.left() - rect.height();
    while x < rect.right() {
        painter.line_segment([Pos2::new(x, rect.bottom()), Pos2::new(x + rect.height(), rect.top())], Stroke::new(1.0, colour));
        x += HATCH_GAP;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: [f64; 2] = [0.0, 30.0 * DAY_MS];

    fn mixed_history() -> Manifest {
        serde_json::from_value(serde_json::json!({
            "format": 4, "palette": [], "tiles": {"x":[0,0], "y":[0,0]},
            "start_ms": 0, "end_ms": 135_000, "unwatched": [], "journal_offset": 0,
            "activity": {"bucket_ms": 60_000, "counts": [1,0,2]},
            "source": {
                "name":"Eralyon", "url":"https://wplace.eralyon.net", "maintainer":"Hugi-R",
                "maintainer_url":"", "note":"", "contributors":[{
                    "name":"Snowpity", "url":"https://archive.snowpity.lol",
                    "maintainer":"Snowpity", "maintainer_url":"", "note":""
                }],
                "snapshots":[{"at_ms":0,"source":0,"count":1},{"at_ms":135_000,"source":1,"count":2}]
            }
        })).unwrap()
    }

    fn assert_activity(history: &Manifest, width: f32, times: &[u64]) {
        let rect = Rect::from_min_size(Pos2::ZERO, Vec2::new(width, 24.0));
        let window = Window::whole([0.0, history.end_ms as f64]);
        let mut output = egui::Context::default().run_ui(Default::default(), |ui| {
            draw_track(ui.painter(), &theme::NIGHT, rect, &[history], window, rect.right());
        });
        output.textures_delta.clear();
        for &at in times {
            let colour = theme::NIGHT.snapshot(chain::credit(&[history], at).unwrap());
            assert!(output.shapes.iter().any(|s| matches!(&s.shape, egui::Shape::Mesh(mesh)
                if mesh.vertices.iter().any(|v| v.color == colour && v.pos.y < rect.bottom() - 1.0))),
                "missing activity at {at}");
        }
    }

    #[test]
    fn nearby_snapshots_both_show_activity_at_fractional_zoom() {
        use wpa_codec::manifest::Snapshot;
        let mut history = mixed_history();
        history.end_ms = 3 * DAY_MS as u64;
        history.activity.bucket_ms = HOUR_MS as u64;
        // Fifteen minutes apart, the two marks fall at 100.25 and 102.33 on this track.
        history.source.as_mut().unwrap().snapshots = vec![
            Snapshot { at_ms: 43_308_000, source: 1, count: 1000 },
            Snapshot { at_ms: 44_208_000, source: 0, count: 200 },
        ];
        assert_activity(&history, 600.0, &[43_308_000, 44_208_000]);
    }

    #[test]
    fn tapping_the_ruler_above_a_pixel_edge_mark_selects_its_snapshot() {
        use wpa_codec::manifest::Snapshot;
        commands::set_style(true);
        let mut history = mixed_history();
        let day = DAY_MS as u64;
        history.end_ms = 450 * day;
        history.source.as_mut().unwrap().snapshots = (1..=4)
            .map(|n| Snapshot { at_ms: n * day, source: usize::from(n == 1), count: 1 })
            .collect();
        let chain = [&history];
        let mut timeline = Timeline::default();
        let ctx = egui::Context::default();
        let mut frame = |events| {
            let mut seek = None;
            let mut output = ctx.run_ui(egui::RawInput { events, ..Default::default() }, |ui| {
                ui.set_width(300.0);
                seek = timeline.show(ui, &theme::NIGHT, &chain, history.end_ms as f64, false);
            });
            output.textures_delta.clear();
            (output.shapes, seek)
        };
        let (shapes, _) = frame(vec![]);
        let colour = theme::NIGHT.snapshot(chain::credit(&chain, day).unwrap());
        let mut mark = Rect::NOTHING;
        for shape in shapes {
            if let egui::Shape::Mesh(mesh) = shape.shape {
                for v in mesh.vertices.iter().filter(|v| v.color == colour) {
                    mark.extend_with(v.pos);
                }
            }
        }
        assert!(mark.is_positive());
        let pos = Pos2::new(mark.center().x, RULER / 2.0);
        let button = |pressed| egui::Event::PointerButton {
            pos, button: egui::PointerButton::Primary, pressed, modifiers: egui::Modifiers::NONE,
        };
        frame(vec![egui::Event::PointerMoved(pos), button(true)]);
        let (_, seek) = frame(vec![button(false)]);
        assert_eq!(chain::snap(&chain, seek.unwrap()), DAY_MS);
    }

    fn alternating_history() -> Manifest {
        use wpa_codec::manifest::Snapshot;
        let mut history = mixed_history();
        history.end_ms = 300 * 60_000;
        history.source.as_mut().unwrap().snapshots = vec![
            Snapshot { at_ms: 0, source: 0, count: 1 },
            Snapshot { at_ms: 10_000, source: 1, count: 2 },
            Snapshot { at_ms: 20_000, source: 0, count: 3 },
        ];
        history
    }

    #[test]
    fn alternating_sources_remain_visible_in_one_column() {
        assert_activity(&alternating_history(), 300.0, &[0, 10_000]);
    }

    #[test]
    fn a_snapshot_without_pixel_changes_still_marks_its_source() {
        let mut history = mixed_history();
        history.source.as_mut().unwrap().snapshots[1].count = 0;
        history.activity.counts[2] = 0;
        assert_activity(&history, 300.0, &[history.end_ms]);
    }

    #[test]
    fn hovering_a_stacked_line_names_the_capture_under_the_pointer() {
        let mut history = alternating_history();
        // Distinct archives can share the fallback colour.
        let sources = history.source.as_mut().unwrap();
        sources.primary.url = "https://one.example".into();
        sources.contributors[0].url = "https://two.example".into();
        let mut timeline = Timeline::default();
        let ctx = egui::Context::default();
        let mut frame = |time, events| {
            let input = egui::RawInput { time: Some(time), events, ..Default::default() };
            let mut output = ctx.run_ui(input, |ui| {
                ui.set_width(300.0);
                timeline.show(ui, &theme::NIGHT, &[&history], history.end_ms as f64, false);
            });
            output.textures_delta.clear();
            output.shapes
        };
        // The column centre maps to 30s (Eralyon), but the upper segment is Snowpity at 10s.
        frame(0.0, vec![]);
        for (time, y, source, at) in [(1.0, 26.0, "Snowpity", 10_000), (4.0, 38.0, "Eralyon", 20_000)] {
            frame(time, vec![egui::Event::PointerMoved(Pos2::new(0.5, y))]);
            frame(time + 1.0, vec![]);
            let labels: Vec<_> = frame(time + 2.0, vec![]).into_iter().filter_map(|s| match s.shape {
                egui::Shape::Text(text) => Some(text.galley.text().to_owned()),
                _ => None,
            }).collect();
            assert!(labels.iter().any(|label| label.contains(source)), "{labels:?}");
            assert!(labels.contains(&format_time(at)), "{labels:?}");
        }
    }

    #[test]
    fn the_last_snapshot_has_its_own_colour_and_can_be_reached() {
        let history = mixed_history();
        let chain = [&history];
        let end = history.end_ms as f64;
        let palette = [[0, 0, 0, 0], [255, 0, 0, 255]];
        let mut pixels = vec![0; wpa_codec::PAGE_SAMPLES];
        let mut writer = wpa_codec::SegmentWriter::new(0, &pixels, &palette).unwrap();
        pixels[0] = 1;
        pixels[1] = 1;
        writer.push(history.end_ms, &pixels).unwrap();
        let mut decoder = wpa_codec::Decoder::new(&writer.encode().unwrap(), &palette).unwrap();
        for (t, pixel, name) in [(134_999, 0, "Eralyon"), (135_000, 1, "Snowpity")] {
            decoder.seek(chain::shown(&chain, t as f64) as u64);
            assert_eq!(decoder.state()[0], pixel);
            assert_eq!(chain::credit(&chain, t).unwrap().name, name);
        }
        assert_eq!(chain::snap(&chain, end), end);
        assert_activity(&history, 3.0, &[history.end_ms]);
        assert_eq!(chain::step(&chain, 0.0, true), Some(end));
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6
    }

    #[test]
    fn zooming_keeps_the_time_under_the_pointer() {
        let window = Window::whole(BOUNDS);
        let at = 21.0 * DAY_MS + 5.0 * HOUR_MS;
        let zoomed = window.zoom(8.0, at, BOUNDS);
        assert!(close(zoomed.span(), window.span() / 8.0));
        let share = |w: Window| (at - w.from) / w.span();
        assert!(close(share(zoomed), share(window)), "{zoomed:?}");
    }

    #[test]
    fn the_window_stays_within_the_archive() {
        // Zoomed in at the very end, then out past the whole archive.
        let near_end = Window::whole(BOUNDS).zoom(10.0, BOUNDS[1], BOUNDS);
        assert!(close(near_end.to, BOUNDS[1]));
        assert_eq!(near_end.zoom(0.01, BOUNDS[1], BOUNDS), Window::whole(BOUNDS));
        // Panned past either end.
        assert!(close(near_end.pan(-100.0 * DAY_MS, BOUNDS).from, BOUNDS[0]));
        assert!(close(near_end.pan(100.0 * DAY_MS, BOUNDS).to, BOUNDS[1]));
        // Never narrower than an hour.
        assert!(close(near_end.zoom(1e9, BOUNDS[1], BOUNDS).span(), HOUR_MS));
    }

    #[test]
    fn the_window_follows_the_archive_when_its_bounds_change() {
        let mut timeline = Timeline::default();
        let later = [10.0 * DAY_MS, 40.0 * DAY_MS];
        // Unzoomed, the track always shows the whole archive, however it grew or shrank.
        assert_eq!(timeline.window(later), Window::whole(later));
        // Zoomed, the window keeps its span, moved within the new bounds.
        timeline.window = Some(Window { from: DAY_MS, to: 2.0 * DAY_MS });
        assert_eq!(timeline.window(later), Window { from: 10.0 * DAY_MS, to: 11.0 * DAY_MS });
        // And no wider than they are.
        timeline.window = Some(Window::whole(BOUNDS));
        assert_eq!(timeline.window([0.0, DAY_MS]), Window::whole([0.0, DAY_MS]));
    }

    #[test]
    fn playing_on_past_the_edge_moves_the_window_with_the_playhead() {
        let window = Window { from: DAY_MS, to: 2.0 * DAY_MS };
        let ahead = window.follow(2.0 * DAY_MS + HOUR_MS, BOUNDS);
        assert!(close(ahead.span(), DAY_MS) && ahead.from < 2.0 * DAY_MS + HOUR_MS && ahead.to > 2.5 * DAY_MS);
        let behind = window.follow(DAY_MS - HOUR_MS, BOUNDS);
        assert!(behind.to > DAY_MS - HOUR_MS && behind.from < 0.5 * DAY_MS);
        assert_eq!(window.follow(1.5 * DAY_MS, BOUNDS), window);
    }

    #[test]
    fn ticks_step_by_utc_units_that_fit_the_width() {
        let day = 1_796_860_800_000.0; // 2026-12-10T00:00Z
        let hours = ticks(Window { from: day - 2.0 * HOUR_MS, to: day + 4.0 * HOUR_MS }, 600.0);
        let labels: Vec<&str> = hours.iter().map(|(_, label)| label.as_str()).collect();
        assert_eq!(labels, ["22:00", "23:00", "Dec 10", "01:00", "02:00", "03:00", "04:00"]);
        let months = ticks(Window { from: day - 400.0 * DAY_MS, to: day }, 600.0);
        assert!(months.iter().all(|(t, _)| DateTime::from_timestamp_millis(*t as i64).unwrap().day() == 1));
        assert!(months.iter().any(|(_, label)| label == "2026"), "{months:?}");
    }
}
