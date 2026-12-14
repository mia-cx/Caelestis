//! The layers drawn over the timelapse, which the app sets on the player ([`Layers`]): a
//! heatmap of where the canvas changes, and the tile grid.
//!
//! A heatmap counts one [`Window`] of time ending at the playback time, read from the trend
//! dataset ([`wpa_codec::trends`]) at the trend level whose areas are a few screen pixels
//! wide, so the whole world costs about as little as a city. The dataset counts per UTC day,
//! week, month and year, so a window is [covered](cover) by whole periods, coarsest first,
//! plus a share of the day it starts in and the day it ends in, weighted by how much of each
//! it spans: the heat drifts smoothly as playback moves through a day.
//!
//! - [`Heat::Activity`]: changes per tile, on a log scale up to the busiest areas in view.
//! - [`Heat::Contested`]: the overpaint share, overpaints over pixel changes, in areas with
//!   enough pixel changes for the share to mean something.

use std::ops::Range;

use wpa_codec::trends::{Grain, TrendIndex};
use wpa_pyramid::{TILE, TOP};

/// A UTC day, in milliseconds.
pub const DAY_MS: u64 = 86_400_000;
/// Texels along each side of the heatmap's texture: areas in view at most.
pub const HEAT_SIDE: u32 = 1024;
/// The narrowest an area of the heatmap is drawn, in physical pixels.
const MIN_AREA_PIXELS: f64 = 3.0;
/// Areas drawn beyond the view on each side.
const AREA_MARGIN: i32 = 1;

/// What the player draws over the timelapse. [`Default`] draws nothing over it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layers {
    /// The heatmap, if any.
    pub heat: Option<Heat>,
    /// The time the heatmap counts, ending at the playback time.
    pub window: Window,
    /// How strongly the heatmap covers the timelapse, 0 to 1: at 0 the timelapse shows as
    /// without it, at 1 it is dimmed by the theme's [`crate::theme::Palette::dim`] under
    /// the full ramp.
    pub opacity: f32,
    /// Lines on tile boundaries, when zoomed in far enough to tell tiles apart.
    pub grid: bool,
    /// How opaque the timelapse's art is, 0 to 1: below 1 the background, or the street map,
    /// shows through it. The heatmap and the grid draw over it as they would at 1.
    pub art: f32,
}

impl Default for Layers {
    fn default() -> Self {
        Self {
            heat: None,
            window: Window::Week,
            opacity: 1.0,
            grid: false,
            art: 1.0,
        }
    }
}

/// Which heatmap to draw.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Heat {
    /// Where the canvas changes most: changes per tile.
    Activity,
    /// Where painting repaints the day's own work: the overpaint share.
    Contested,
}

/// The time a heatmap counts, ending at the playback time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Window {
    Day,
    Week,
    Month,
    /// From the first change the dataset holds.
    All,
}

impl Window {
    pub const ALL: [Self; 4] = [Self::Day, Self::Week, Self::Month, Self::All];

    /// Its length, `None` for [`Window::All`].
    pub fn duration_ms(self) -> Option<u64> {
        match self {
            Self::Day => Some(DAY_MS),
            Self::Week => Some(7 * DAY_MS),
            Self::Month => Some(30 * DAY_MS),
            Self::All => None,
        }
    }

    /// A short name: `24 h`, `7 d`, `30 d`, `All time`.
    pub fn label(self) -> &'static str {
        match self {
            Self::Day => "24 h",
            Self::Week => "7 d",
            Self::Month => "30 d",
            Self::All => "All time",
        }
    }
}

/// Which share of a covered period a heatmap counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Share {
    Whole,
    /// The window's last day, weighted by [`Cover::end`].
    End,
    /// The window's first day, weighted by [`Cover::start`].
    Start,
}

impl Share {
    /// Its channel in the heatmap's texels.
    pub fn channel(self) -> usize {
        match self {
            Self::Whole => 0,
            Self::End => 1,
            Self::Start => 2,
        }
    }
}

/// The periods a window spans: each by grain and key, with the share counted.
#[derive(Clone, Debug, PartialEq)]
pub struct Cover {
    pub parts: Vec<(Grain, String, Share)>,
    /// The weights of the window's last and first days: the share of each day it spans.
    pub end: f32,
    pub start: f32,
}

/// The periods of `index` that cover the window `from..to` (Unix milliseconds; `from` `None`
/// for all time): whole periods inside it, coarsest first, then the days it only partly
/// spans. Periods the index lacks hold nothing and are left out.
pub fn cover(index: &TrendIndex, from: Option<u64>, to: u64) -> Cover {
    let day_key = |day: u64| {
        let start = day * DAY_MS;
        index
            .day
            .iter()
            .find(|period| period.start_ms == start)
            .map(|period| period.key.clone())
    };
    let fraction = |ms: u64| ms as f32 / DAY_MS as f32;
    let mut cover = Cover {
        parts: Vec::new(),
        end: fraction(to % DAY_MS),
        start: 0.0,
    };
    let last = to / DAY_MS;
    let mut whole = 0..last * DAY_MS;
    if let Some(from) = from.filter(|from| from % DAY_MS != 0) {
        let first = from / DAY_MS;
        if first == last {
            cover.end = fraction(to - from);
        } else {
            cover.start = fraction((first + 1) * DAY_MS - from);
            cover
                .parts
                .extend(day_key(first).map(|key| (Grain::Day, key, Share::Start)));
            whole.start = (first + 1) * DAY_MS;
        }
    } else if let Some(from) = from {
        whole.start = from;
    }
    let mut taken: Vec<Range<u64>> = Vec::new();
    for grain in [Grain::Year, Grain::Month, Grain::Week, Grain::Day] {
        for period in index.periods(grain) {
            let span = period.start_ms..period.end_ms;
            let inside = whole.start <= span.start && span.end <= whole.end;
            if inside
                && !taken
                    .iter()
                    .any(|t| t.start < span.end && span.start < t.end)
            {
                cover.parts.push((grain, period.key.clone(), Share::Whole));
                taken.push(span);
            }
        }
    }
    if cover.end > 0.0 {
        cover
            .parts
            .extend(day_key(last).map(|key| (Grain::Day, key, Share::End)));
    }
    cover
}

/// The trend level to draw at `scale` canvas pixels per physical pixel in a drawing area
/// `size` physical pixels: the finest whose areas are a few pixels wide and whose areas in
/// view fit the heatmap's texture.
pub fn trend_level(scale: f64, size: [f64; 2]) -> u8 {
    (0..=TOP)
        .find(|&level| {
            let pixels = f64::from(TILE << level) / scale;
            let fits = size.iter().all(|&side| {
                side / pixels + f64::from(2 * AREA_MARGIN + 1) <= f64::from(HEAT_SIDE)
            });
            pixels >= MIN_AREA_PIXELS && fits
        })
        .unwrap_or(TOP)
}

/// The areas of `level` in view of the canvas rectangle `x × y` (canvas pixels, unwrapped),
/// as column and row ranges; columns unwrapped, rows within the canvas.
pub fn areas_in_view(level: u8, x: Range<f64>, y: Range<f64>) -> (Range<i32>, Range<i32>) {
    let area = f64::from(TILE << level);
    let span = |r: Range<f64>| {
        ((r.start / area).floor() as i32 - AREA_MARGIN)
            ..((r.end / area).ceil() as i32 + AREA_MARGIN)
    };
    let side = i32::from(wpa_pyramid::pages_per_side(level));
    let rows = span(y);
    (span(x), rows.start.clamp(0, side)..rows.end.clamp(0, side))
}

/// A heat ramp's stops, low to high: sRGB colour and opacity. Each theme has its own
/// ([`crate::theme::Palette::ramp`]).
pub type Ramp = [[u8; 4]; 5];

/// `ramp`'s stops in linear light, straight alpha, as the GPU blends them.
pub fn ramp_stops(ramp: &Ramp) -> [[f32; 4]; 5] {
    ramp.map(|[r, g, b, a]| {
        let [r, g, b] = [r, g, b].map(|c| srgb_to_linear(f32::from(c) / 255.0));
        [r, g, b, f32::from(a) / 255.0]
    })
}

/// `ramp` at `v` in `[0, 1]`: linear light, straight alpha, interpolated as the GPU does.
pub fn ramp(ramp: &Ramp, v: f32) -> [f32; 4] {
    let stops = ramp_stops(ramp);
    let x = v.clamp(0.0, 1.0) * (stops.len() - 1) as f32;
    let i = (x as usize).min(stops.len() - 2);
    let f = x - i as f32;
    std::array::from_fn(|c| stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f)
}

pub fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

pub fn linear_to_srgb(c: f32) -> f32 {
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// What the app shows beside a heatmap to read it by: the ramp runs from 0 to `top`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Legend {
    pub heat: Heat,
    pub window: Window,
    /// The value at the top of the ramp: changes per tile, an overpaint share in `0..=1`, or
    /// per pixel, its changes or overpaints.
    pub top: f32,
    /// Counted per pixel, zoomed in: each pixel's changes or overpaints, on a log scale.
    pub per_pixel: bool,
    /// For [`Heat::Contested`], when the dataset began counting overpaints; earlier time
    /// counts none.
    pub since_ms: Option<u64>,
}

impl Legend {
    /// What the ramp measures, e.g. `Changes per tile, last 7 d`.
    pub fn title(&self) -> String {
        let measure = match (self.heat, self.per_pixel) {
            (Heat::Activity, false) => "Changes per tile",
            (Heat::Contested, false) => "Overpaint share",
            (Heat::Activity, true) => "Changes per pixel",
            (Heat::Contested, true) => "Overpaints per pixel",
        };
        match self.window {
            Window::All => format!("{measure}, all time"),
            window => format!("{measure}, last {}", window.label()),
        }
    }

    /// The value at ramp position `v` in `[0, 1]`, as the legend labels it.
    pub fn label(&self, v: f32) -> String {
        if self.heat == Heat::Contested && !self.per_pixel {
            return format!("{:.0}%", v * self.top * 100.0);
        }
        let value = (1.0 + self.top).powf(v) - 1.0;
        if value < 10.0 {
            format!("{value:.1}")
        } else {
            format!("{value:.0}")
        }
    }
}

/// The smallest of 1, 2 and 5 times a power of ten at or above `v`, so a legend's top reads
/// cleanly and holds still while the heat beneath it drifts.
pub fn nice_ceiling(v: f32) -> f32 {
    if v <= 0.0 {
        return 1.0;
    }
    let power = 10f32.powf(v.log10().floor());
    [1.0, 2.0, 5.0, 10.0]
        .into_iter()
        .map(|m| m * power)
        .find(|&nice| nice >= v * 0.999_9)
        .unwrap_or(10.0 * power)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Datelike, NaiveDate};
    use wpa_codec::trends::Period;

    fn ms(date: NaiveDate) -> u64 {
        date.and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_millis() as u64
    }

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn period(key: String, start: NaiveDate, end: NaiveDate) -> Period {
        Period {
            key,
            start_ms: ms(start),
            end_ms: ms(end),
            watched_secs: 0,
            changes: 1,
            pixels: 0,
            overpaints: 0,
        }
    }

    /// Every day, ISO week and month from 2026-11-02 to 2026-12-20, and the year 2026.
    fn index() -> TrendIndex {
        let mut index = TrendIndex::default();
        let mut day = date(2026, 11, 2);
        while day <= date(2026, 12, 20) {
            let next = day.succ_opt().unwrap();
            index
                .day
                .push(period(day.format("%Y-%m-%d").to_string(), day, next));
            if day.weekday().num_days_from_monday() == 0 {
                let week = day.iso_week();
                index.week.push(period(
                    format!("{}-W{:02}", week.year(), week.week()),
                    day,
                    day + chrono::Days::new(7),
                ));
            }
            day = next;
        }
        index.month.push(period(
            "2026-11".into(),
            date(2026, 11, 1),
            date(2026, 12, 1),
        ));
        index.month.push(period(
            "2026-12".into(),
            date(2026, 12, 1),
            date(2027, 1, 1),
        ));
        index
            .year
            .push(period("2026".into(), date(2026, 1, 1), date(2027, 1, 1)));
        index
    }

    fn parts(cover: &Cover) -> Vec<(&str, Share)> {
        cover
            .parts
            .iter()
            .map(|(_, key, share)| (key.as_str(), *share))
            .collect()
    }

    /// A window is the coarsest whole periods inside it, whatever grain, then whole days,
    /// then the shares of the days it starts and ends in.
    #[test]
    fn a_window_is_covered_by_the_coarsest_whole_periods_and_shares_of_its_end_days() {
        let index = index();
        let noon = ms(date(2026, 12, 15)) + DAY_MS / 2;

        let all = cover(&index, None, noon);
        assert_eq!(
            parts(&all),
            [
                ("2026-11", Share::Whole),
                ("2026-W50", Share::Whole),
                ("2026-12-01", Share::Whole),
                ("2026-12-02", Share::Whole),
                ("2026-12-03", Share::Whole),
                ("2026-12-04", Share::Whole),
                ("2026-12-05", Share::Whole),
                ("2026-12-06", Share::Whole),
                ("2026-12-14", Share::Whole),
                ("2026-12-15", Share::End),
            ]
        );
        assert_eq!(all.end, 0.5);

        let six = ms(date(2026, 12, 15)) + DAY_MS / 4;
        let day = cover(&index, Some(six - DAY_MS), six);
        assert_eq!(
            parts(&day),
            [("2026-12-14", Share::Start), ("2026-12-15", Share::End)]
        );
        assert_eq!((day.start, day.end), (0.75, 0.25));

        let midnight = ms(date(2026, 12, 15));
        let aligned = cover(&index, Some(midnight - DAY_MS), midnight);
        assert_eq!(parts(&aligned), [("2026-12-14", Share::Whole)]);

        let before = cover(&index, Some(ms(date(2026, 10, 1))), ms(date(2026, 10, 8)));
        assert!(
            before.parts.is_empty(),
            "periods the index lacks hold nothing"
        );
    }

    /// Zoomed fully out the heatmap reads coarse areas, a few pixels wide, never finer than
    /// its texture holds; zoomed in, single tiles.
    #[test]
    fn the_trend_level_keeps_areas_a_few_pixels_wide() {
        let size = [1600.0, 900.0];
        let world = trend_level(f64::from(wpa_pyramid::CANVAS) / 256.0, size);
        assert_eq!(
            world, 5,
            "16 tiles, 2 pixels, are too narrow; 32 tiles are 4 pixels"
        );
        assert_eq!(trend_level(1.0, size), 0);
        assert_eq!(trend_level(1.0, [4000.0, 900.0]), 0);
        let level = trend_level(300.0, [8000.0, 900.0]);
        let areas = 8000.0 / (f64::from(TILE << level) / 300.0);
        assert!(
            areas + 3.0 <= f64::from(HEAT_SIDE),
            "level {level}: {areas} areas"
        );
    }

    #[test]
    fn a_legend_top_rounds_up_to_one_two_or_five() {
        for (v, nice) in [
            (0.0, 1.0),
            (0.3, 0.5),
            (1.0, 1.0),
            (1.2, 2.0),
            (37.0, 50.0),
            (500.0, 500.0),
            (501.0, 1000.0),
        ] {
            assert_eq!(nice_ceiling(v), nice, "{v}");
        }
    }
}
