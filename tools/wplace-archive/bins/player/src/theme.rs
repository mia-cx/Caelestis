//! The app's two appearances, night and day, as colour roles; apps/timelapse/DESIGN.md names
//! the same roles for the page, whose CSS holds the same values. egui's [`egui::Theme::Dark`]
//! is the night look and [`egui::Theme::Light`] the day look; the page picks one
//! ([`crate::commands::set_theme`]), and the native player stays night.

use eframe::egui::{self, Color32, CornerRadius, Stroke};

use crate::heat::Ramp;

/// One appearance's colours, by role.
pub struct Palette {
    /// Behind the map, and showing through unpainted canvas.
    pub background: Color32,
    /// The control bar, menus and popups.
    pub surface: Color32,
    /// A control resting on the surface; the timeline's track.
    pub raised: Color32,
    /// A control under the pointer.
    pub hover: Color32,
    /// The item picked in a menu, the window on the timeline's overview.
    pub selected: Color32,
    /// Edges between surfaces; the timeline's ticks.
    pub border: Color32,
    pub text: Color32,
    /// Secondary text: the time, hints, tick labels.
    pub muted: Color32,
    /// The live archive's activity on the timeline; the focused timeline's ring.
    pub accent: Color32,
    /// The track and activity where a credited archive plays.
    pub archived_track: Color32,
    pub archived_activity: Color32,
    /// Shade over spans of the timeline nobody watched.
    pub unwatched: Color32,
    pub playhead: Color32,
    /// The heat ramp, low to high: sRGB colour and opacity. Low heat lets the map show
    /// through; high heat stands furthest from the background.
    pub ramp: Ramp,
    /// How far a heatmap fades the timelapse towards the background, so the heat reads over it.
    pub dim: f32,
}

/// The night look: near-black, so the canvas carries all the colour.
pub const NIGHT: Palette = Palette {
    background: Color32::from_rgb(0x14, 0x15, 0x18),
    surface: Color32::from_rgb(0x1b, 0x1c, 0x20),
    raised: Color32::from_rgb(0x24, 0x26, 0x2b),
    hover: Color32::from_rgb(0x2a, 0x2c, 0x32),
    selected: Color32::from_rgb(0x3a, 0x3d, 0x46),
    border: Color32::from_rgb(0x2c, 0x2e, 0x34),
    text: Color32::from_rgb(0xe4, 0xe4, 0xe7),
    muted: Color32::from_rgb(0x8b, 0x8d, 0x94),
    accent: Color32::from_rgb(0x5f, 0xb3, 0xa8),
    archived_track: Color32::from_rgb(0x2b, 0x28, 0x38),
    archived_activity: Color32::from_rgb(0xa8, 0x96, 0xe0),
    unwatched: Color32::from_rgba_premultiplied(0x60, 0x48, 0x20, 0x60),
    playhead: Color32::from_rgb(0xf2, 0xf2, 0xf2),
    // Dark violet to pale yellow: heat brightens out of the dark.
    ramp: [
        [0x2c, 0x0b, 0x5c, 0xa0],
        [0x7a, 0x1d, 0x6d, 0xbc],
        [0xc4, 0x3c, 0x4e, 0xd4],
        [0xf3, 0x7b, 0x1c, 0xe6],
        [0xfc, 0xff, 0xa4, 0xf2],
    ],
    dim: 0.88,
};

/// The day look: a pale cool grey, light enough for the street map's day style yet dark
/// enough that white pixels still read, with white surfaces floating over it.
pub const DAY: Palette = Palette {
    background: Color32::from_rgb(0xe6, 0xe7, 0xea),
    surface: Color32::from_rgb(0xfb, 0xfb, 0xfc),
    raised: Color32::from_rgb(0xec, 0xed, 0xf0),
    hover: Color32::from_rgb(0xe3, 0xe5, 0xe9),
    selected: Color32::from_rgb(0xd3, 0xd6, 0xdc),
    border: Color32::from_rgb(0xd7, 0xd9, 0xde),
    text: Color32::from_rgb(0x1d, 0x1e, 0x22),
    muted: Color32::from_rgb(0x5f, 0x62, 0x6a),
    accent: Color32::from_rgb(0x2b, 0x80, 0x75),
    archived_track: Color32::from_rgb(0xe4, 0xdf, 0xf3),
    archived_activity: Color32::from_rgb(0x74, 0x5d, 0xc4),
    unwatched: Color32::from_rgba_premultiplied(0x3c, 0x2a, 0x0c, 0x4d),
    playhead: Color32::from_rgb(0x1d, 0x1e, 0x22),
    // The night ramp's hues turned around, from saturated yellow to deep violet: heat darkens
    // out of the light, so the busiest places stand out most, as they do at night.
    ramp: [
        [0xf5, 0xc0, 0x2c, 0xa8],
        [0xef, 0x82, 0x22, 0xc0],
        [0xcf, 0x3f, 0x4f, 0xd4],
        [0x86, 0x1e, 0x6e, 0xe6],
        [0x34, 0x0b, 0x62, 0xf2],
    ],
    // Less than night's: blended in linear light, a fade towards a light background washes the
    // art out far faster than one towards near-black darkens it.
    dim: 0.65,
};

/// The palette of egui's `theme`: dark is night, light is day.
pub fn palette(theme: egui::Theme) -> &'static Palette {
    match theme {
        egui::Theme::Dark => &NIGHT,
        egui::Theme::Light => &DAY,
    }
}

/// egui's look for `theme`, in the app's colours.
pub fn visuals(theme: egui::Theme) -> egui::Visuals {
    let p = palette(theme);
    let mut visuals = theme.default_visuals();
    visuals.override_text_color = Some(p.text);
    visuals.panel_fill = p.surface;
    visuals.window_fill = p.surface;
    visuals.window_stroke = Stroke::new(1.0, p.border);
    visuals.window_corner_radius = CornerRadius::same(8);
    visuals.menu_corner_radius = CornerRadius::same(8);
    visuals.selection.bg_fill = p.selected;
    visuals.selection.stroke = Stroke::new(1.0, p.text);
    let widgets = &mut visuals.widgets;
    // Panel edges and separators.
    widgets.noninteractive.bg_stroke = Stroke::new(1.0, p.border);
    for (state, fill) in [
        (&mut widgets.inactive, p.raised),
        (&mut widgets.hovered, p.hover),
        (&mut widgets.active, p.hover),
        (&mut widgets.open, p.hover),
    ] {
        state.bg_fill = fill;
        state.weak_bg_fill = fill;
        state.bg_stroke = Stroke::new(1.0, p.border);
        state.fg_stroke = Stroke::new(1.0, p.text);
        state.corner_radius = CornerRadius::same(6);
        state.expansion = 0.0;
    }
    visuals
}
