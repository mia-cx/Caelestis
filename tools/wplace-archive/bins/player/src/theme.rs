//! The app's two appearances, night and day, as colour roles; apps/timelapse/DESIGN.md names
//! the same roles for the page, whose CSS holds the same values. egui's [`egui::Theme::Dark`]
//! is the night look and [`egui::Theme::Light`] the day look; the page picks one
//! ([`crate::commands::set_theme`]), and the native player stays night.
//!
//! Either look draws in one of two styles, as the page's controls do: classic, rounded, or
//! Wplace's pixel interface ([`crate::commands::set_style`]), with FalseType, square corners,
//! ink frames and bevelled buttons, as `@caelestis/ui`'s pixel roles draw them on the page.

use std::sync::Arc;

use eframe::egui::{self, Color32, CornerRadius, FontFamily, FontId, Pos2, Rect, Stroke};
use wpa_codec::manifest::Provenance;

use crate::commands;
use crate::heat::Ramp;

/// Wplace's toggled-button blue and the faces of its bevel, the same in both looks:
/// `@caelestis/ui`'s primary (`ThemeDefaults`).
pub const PRIMARY: Color32 = Color32::from_rgb(0x00, 0x69, 0xff);
pub const PRIMARY_LIGHT: Color32 = Color32::from_rgb(0x5a, 0x9d, 0xff);
pub const PRIMARY_SHADE: Color32 = Color32::from_rgb(0x00, 0x3f, 0x9e);

/// FalseType, Mia's bitmap font (SIL OFL 1.1, assets/FalseType-OFL.txt): twelve canvas pixels
/// to the em, so text at [`PIXEL_TEXT`] points draws every pixel whole.
const FALSETYPE: &[u8] = include_bytes!("../assets/FalseType.ttf");
const PIXEL_FONT: &str = "FalseType";
pub const PIXEL_TEXT: f32 = 12.0;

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
    /// Each archive's activity and the quieter track beneath it.
    eralyon: Tint,
    scheit: Tint,
    snowpity: Tint,
    murolem: Tint,
    /// Shade over spans of the timeline nobody watched.
    pub unwatched: Color32,
    pub playhead: Color32,
    /// Wplace's pixel button: its ink frame, fill, and the light and shade on its edges.
    pub ink: Color32,
    pub button: Color32,
    pub button_light: Color32,
    pub button_shade: Color32,
    /// The heat ramp, low to high: sRGB colour and opacity. Low heat lets the map show
    /// through; high heat stands furthest from the background.
    pub ramp: Ramp,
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
    eralyon: Tint::new([0x2b, 0x28, 0x38], [0xa8, 0x96, 0xe0]),
    scheit: Tint::new([0x36, 0x30, 0x20], [0xf8, 0xd4, 0x52]),
    snowpity: Tint::new([0x20, 0x2e, 0x3c], [0x6a, 0xbe, 0xfa]),
    murolem: Tint::new([0x39, 0x25, 0x2c], [0xfb, 0x92, 0x99]),
    unwatched: Color32::from_rgba_premultiplied(0x60, 0x48, 0x20, 0x60),
    playhead: Color32::from_rgb(0xf2, 0xf2, 0xf2),
    ink: Color32::from_rgb(0x05, 0x05, 0x06),
    button: Color32::from_rgb(0x2a, 0x2c, 0x32),
    button_light: Color32::from_rgb(0x42, 0x45, 0x4e),
    button_shade: Color32::from_rgb(0x14, 0x15, 0x18),
    // Dark violet to pale yellow: heat brightens out of the dark.
    ramp: [
        [0x2c, 0x0b, 0x5c, 0xa0],
        [0x7a, 0x1d, 0x6d, 0xbc],
        [0xc4, 0x3c, 0x4e, 0xd4],
        [0xf3, 0x7b, 0x1c, 0xe6],
        [0xfc, 0xff, 0xa4, 0xf2],
    ],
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
    eralyon: Tint::new([0xe4, 0xdf, 0xf3], [0x74, 0x5d, 0xc4]),
    scheit: Tint::new([0xfa, 0xee, 0xbf], [0x98, 0x70, 0x00]),
    snowpity: Tint::new([0xd4, 0xe9, 0xfa], [0x1c, 0x71, 0xb5]),
    murolem: Tint::new([0xfa, 0xdb, 0xdd], [0xbd, 0x44, 0x55]),
    unwatched: Color32::from_rgba_premultiplied(0x3c, 0x2a, 0x0c, 0x4d),
    playhead: Color32::from_rgb(0x1d, 0x1e, 0x22),
    ink: Color32::from_rgb(0x1d, 0x1e, 0x22),
    button: Color32::from_rgb(0xfb, 0xfb, 0xfc),
    button_light: Color32::from_rgb(0xff, 0xff, 0xff),
    button_shade: Color32::from_rgb(0xc3, 0xc6, 0xcd),
    // The night ramp's hues turned around, from saturated yellow to deep violet: heat darkens
    // out of the light, so the busiest places stand out most, as they do at night.
    ramp: [
        [0xf5, 0xc0, 0x2c, 0xa8],
        [0xef, 0x82, 0x22, 0xc0],
        [0xcf, 0x3f, 0x4f, 0xd4],
        [0x86, 0x1e, 0x6e, 0xe6],
        [0x34, 0x0b, 0x62, 0xf2],
    ],
};

/// The palette of egui's `theme`: dark is night, light is day.
pub fn palette(theme: egui::Theme) -> &'static Palette {
    match theme {
        egui::Theme::Dark => &NIGHT,
        egui::Theme::Light => &DAY,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tint {
    pub track: Color32,
    pub activity: Color32,
}

impl Tint {
    const fn new([r, g, b]: [u8; 3], [x, y, z]: [u8; 3]) -> Self {
        Self { track: Color32::from_rgb(r, g, b), activity: Color32::from_rgb(x, y, z) }
    }

    fn mix(self, to: Self, t: f32) -> Self {
        Self { track: self.track.lerp_to_gamma(to.track, t), activity: self.activity.lerp_to_gamma(to.activity, t) }
    }
}

impl Palette {
    /// Match the archive's public URL so changes to its display name keep its colour.
    pub fn snapshot(&self, source: &Provenance) -> Tint {
        match source.url.trim_end_matches('/') {
            "https://wplace.eralyon.net" | "https://huggingface.co/buckets/Hugi-R/wplace-archives" => self.eralyon,
            "https://github.com/samuelscheit/wplace-archive" => self.scheit,
            "https://archive.snowpity.lol" => self.snowpity,
            "https://github.com/murolem/wplace-archives" | "https://github.com/bczhc/wplace-diffs" => self.murolem,
            _ => Tint { track: self.selected, activity: self.muted },
        }
    }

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
            eralyon: self.eralyon.mix(to.eralyon, t),
            scheit: self.scheit.mix(to.scheit, t),
            snowpity: self.snowpity.mix(to.snowpity, t),
            murolem: self.murolem.mix(to.murolem, t),
            unwatched: c(self.unwatched, to.unwatched),
            playhead: c(self.playhead, to.playhead),
            ink: c(self.ink, to.ink),
            button: c(self.button, to.button),
            button_light: c(self.button_light, to.button_light),
            button_shade: c(self.button_shade, to.button_shade),
            ramp: std::array::from_fn(|i| stop(self.ramp[i], to.ramp[i])),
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

/// egui's look for `theme`, in `p`'s colours and the style the page picked: menus and fields
/// square and framed in ink, with a flat offset shadow, in the pixel style.
pub fn visuals(theme: egui::Theme, p: &Palette) -> egui::Visuals {
    let pixel = commands::pixel();
    let mut visuals = theme.default_visuals();
    visuals.override_text_color = Some(p.text);
    visuals.panel_fill = p.surface;
    visuals.window_fill = p.surface;
    visuals.window_stroke = if pixel { Stroke::new(2.0, p.ink) } else { Stroke::new(1.0, p.border) };
    visuals.window_corner_radius = corner(8);
    visuals.menu_corner_radius = corner(8);
    if pixel {
        let shadow = egui::Shadow { offset: [4, 4], blur: 0, spread: 0, color: Color32::from_black_alpha(77) };
        visuals.popup_shadow = shadow;
        visuals.window_shadow = shadow;
    }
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
        state.corner_radius = corner(6);
        state.expansion = 0.0;
    }
    visuals
}

/// A corner of `radius` points in the classic style; square in the pixel style.
pub fn corner(radius: u8) -> CornerRadius {
    if commands::pixel() { CornerRadius::ZERO } else { CornerRadius::same(radius) }
}

/// The font for text of `size` points in the classic style: FalseType at [`PIXEL_TEXT`] in the
/// pixel style, where every size is the one its pixels draw whole at.
pub fn font(size: f32) -> FontId {
    if commands::pixel() { FontId::new(PIXEL_TEXT, FontFamily::Name(PIXEL_FONT.into())) } else { FontId::proportional(size) }
}

/// Adds FalseType to `ctx`'s fonts, ahead of egui's own for anything it doesn't draw.
pub fn add_pixel_font(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(PIXEL_FONT.to_owned(), Arc::new(egui::FontData::from_static(FALSETYPE)));
    let mut family = vec![PIXEL_FONT.to_owned()];
    family.extend(fonts.families[&FontFamily::Proportional].iter().cloned());
    fonts.families.insert(FontFamily::Name(PIXEL_FONT.into()), family);
    ctx.set_fonts(fonts);
}

/// Sets egui's widgets (the speed's menu and field, hints) in the style the page picked:
/// FalseType in the pixel style, egui's own type otherwise; and both looks' visuals, the one
/// showing in `shown`'s colours.
pub fn restyle(ctx: &egui::Context, look: egui::Theme, shown: &Palette) {
    let pixel = commands::pixel();
    let defaults = egui::Style::default().text_styles;
    ctx.all_styles_mut(|style| {
        style.text_styles = defaults.clone();
        if pixel {
            for font in style.text_styles.values_mut() {
                *font = FontId::new(PIXEL_TEXT, FontFamily::Name(PIXEL_FONT.into()));
            }
        }
    });
    for theme in [egui::Theme::Dark, egui::Theme::Light] {
        ctx.set_visuals_of(theme, visuals(theme, if theme == look { shown } else { palette(theme) }));
    }
}

/// A bevelled button's colours: Wplace's button, its blue primary, or pressed in.
#[derive(Clone, Copy)]
pub struct Bevel {
    pub frame: Color32,
    pub fill: Color32,
    pub light: Color32,
    pub shade: Color32,
    /// The shade on the top and left and the light on the bottom and right, as a pressed key.
    pub pressed: bool,
}

impl Bevel {
    /// Wplace's button in `p`'s colours.
    pub fn button(p: &Palette) -> Self {
        Self { frame: p.ink, fill: p.button, light: p.button_light, shade: p.button_shade, pressed: false }
    }

    /// Wplace's blue button, for the one main action.
    pub fn primary(p: &Palette) -> Self {
        Self { frame: p.ink, fill: PRIMARY, light: PRIMARY_LIGHT, shade: PRIMARY_SHADE, pressed: false }
    }

    /// A button that is on (`aria-pressed`): a soft blue fill pressed in under a blue frame.
    pub fn on(p: &Palette) -> Self {
        let blue = |share: f32| p.surface.lerp_to_gamma(PRIMARY, share);
        Self { frame: PRIMARY, fill: blue(0.18), light: blue(0.35), shade: PRIMARY.lerp_to_gamma(Color32::BLACK, 0.2), pressed: true }
    }

    /// Lighter under the pointer; pressed in while held.
    pub fn interact(self, response: &egui::Response) -> Self {
        let fill = if response.hovered() && !self.pressed { self.fill.lerp_to_gamma(Color32::WHITE, 0.1) } else { self.fill };
        Self { fill, pressed: self.pressed || response.is_pointer_button_down_on(), ..self }
    }
}

/// Paints Wplace's bevelled button over `rect`, as `@caelestis/ui`'s BevelStyles draws it on
/// the page: a frame with its corners left open, the light face along the top and left edges
/// and the shade along the bottom and right, swapped while pressed.
pub fn bevel(painter: &egui::Painter, rect: Rect, b: Bevel) {
    let size = rect.height();
    let frame = (size / 8.0 - 3.0).clamp(2.0, 3.0);
    let face = (size / 8.0).clamp(3.0, 7.0) - frame;
    let fill = |r: Rect, colour| painter.rect_filled(r, CornerRadius::ZERO, colour);
    let (l, t, r, b_) = (rect.left(), rect.top(), rect.right(), rect.bottom());
    let at = |x0, y0, x1, y1| Rect::from_min_max(Pos2::new(x0, y0), Pos2::new(x1, y1));
    // The fill, all but the frame's open corners.
    fill(at(l + frame, t, r - frame, b_), b.fill);
    fill(at(l, t + frame, r, b_ - frame), b.fill);
    let inner = rect.shrink(frame);
    let (top, bottom) = if b.pressed { (b.shade, b.light) } else { (b.light, b.shade) };
    fill(at(inner.left(), inner.bottom() - face, inner.right(), inner.bottom()), bottom);
    fill(at(inner.right() - face, inner.top(), inner.right(), inner.bottom()), bottom);
    fill(at(inner.left(), inner.top(), inner.right(), inner.top() + face), top);
    fill(at(inner.left(), inner.top(), inner.left() + face, inner.bottom()), top);
    fill(at(l + frame, t, r - frame, t + frame), b.frame);
    fill(at(l + frame, b_ - frame, r - frame, b_), b.frame);
    fill(at(l, t + frame, l + frame, b_ - frame), b.frame);
    fill(at(r - frame, t + frame, r, b_ - frame), b.frame);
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
