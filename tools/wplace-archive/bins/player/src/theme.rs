//! The app's two appearances, night and day, as colour roles; apps/timelapse/DESIGN.md names
//! the same roles for the page, whose CSS holds the same values. egui's [`egui::Theme::Dark`]
//! is the night look and [`egui::Theme::Light`] the day look; the page picks one
//! ([`crate::commands::set_theme`]), and the native player stays night.

use eframe::egui::{self, Color32, CornerRadius, Stroke};

use crate::heat::Ramp;

/// One appearance's colours, by role.
#[derive(Clone, Copy, Debug, PartialEq)]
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

impl Palette {
    /// The palette `t` (0 to 1) of the way from this one to `to`, every colour blended in
    /// sRGB: as CSS transitions and MapLibre blend colours, so through a change of theme
    /// the control bar stays level with the page's surfaces and the street map.
    pub fn mix(&self, to: &Palette, t: f32) -> Palette {
        let c = |a: Color32, b: Color32| a.lerp_to_gamma(b, t);
        let stop = |a: [u8; 4], b: [u8; 4]| std::array::from_fn(|i| (f32::from(a[i]) + (f32::from(b[i]) - f32::from(a[i])) * t).round() as u8);
        Palette {
            background: c(self.background, to.background),
            surface: c(self.surface, to.surface),
            raised: c(self.raised, to.raised),
            hover: c(self.hover, to.hover),
            selected: c(self.selected, to.selected),
            border: c(self.border, to.border),
            text: c(self.text, to.text),
            muted: c(self.muted, to.muted),
            accent: c(self.accent, to.accent),
            archived_track: c(self.archived_track, to.archived_track),
            archived_activity: c(self.archived_activity, to.archived_activity),
            unwatched: c(self.unwatched, to.unwatched),
            playhead: c(self.playhead, to.playhead),
            ramp: std::array::from_fn(|i| stop(self.ramp[i], to.ramp[i])),
            dim: self.dim + (to.dim - self.dim) * t,
        }
    }
}

/// A change of theme under way: the palette eases from the one showing to the new theme's
/// over `seconds`, along the curve MapLibre eases its style transitions by, so the player
/// fades with the street map and the page around it.
pub struct Fade {
    pub from: Palette,
    pub to: &'static Palette,
    /// When it began and how long it lasts, in seconds (egui time).
    pub began: f64,
    pub seconds: f64,
}

impl Fade {
    /// The palette showing at `now`, and whether the fade has ended there.
    pub fn at(&self, now: f64) -> (Palette, bool) {
        let x = if self.seconds > 0.0 { ((now - self.began) / self.seconds).clamp(0.0, 1.0) } else { 1.0 };
        if x >= 1.0 {
            return (*self.to, true);
        }
        // Cubic ease in and out, as MapLibre's `easeCubicInOut`.
        let eased = if x < 0.5 { 4.0 * x * x * x } else { 1.0 - (2.0 - 2.0 * x).powi(3) / 2.0 };
        (self.from.mix(self.to, eased as f32), false)
    }
}

/// egui's look for `theme`, in `p`'s colours.
pub fn visuals(theme: egui::Theme, p: &Palette) -> egui::Visuals {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Halfway through, a fade shows each colour midway between the themes in sRGB, where
    /// CSS puts the page's; it ends exactly on the new theme, and a fade of no length
    /// switches at once.
    #[test]
    fn a_fade_blends_as_css_does_and_lands_on_the_new_theme() {
        let fade = Fade { from: NIGHT, to: &DAY, began: 10.0, seconds: 0.3 };
        let (halfway, done) = fade.at(10.15);
        assert!(!done);
        let [night, day, mid] = [NIGHT.surface, DAY.surface, halfway.surface].map(|c| c.to_array());
        for i in 0..3 {
            assert!((f32::from(mid[i]) - (f32::from(night[i]) + f32::from(day[i])) / 2.0).abs() <= 1.0, "{mid:?} between {night:?} and {day:?}");
        }
        assert_eq!(fade.at(10.3), (DAY, true));
        assert_eq!(Fade { seconds: 0.0, ..fade }.at(10.0), (DAY, true));
    }
}
