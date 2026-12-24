//! What an export will be, worked out from the page's settings before anything loads: the
//! selection at a level, the levels and upscales on offer, the output's size, the moments its
//! frames show, and how long each lasts.

use serde::Deserialize;
use super::flash;
use wpa_pyramid::{CANVAS, PAGE, PAGE_SAMPLES, TOP, sample_bytes};

/// The most pixels a frame may have after upscaling: 64 MiP, the cap on Caelestis templates
/// (`MAX_TEMPLATE_PIXELS`).
pub const MAX_PIXELS: u64 = 64 << 20;
/// The most pixels an animated WebP's frame may have: 16 MiP. webp-rust takes up to 45 bytes a
/// pixel to encode one and the exporter up to 25, so this needs 1.1 GiB of the wasm's memory.
const MAX_AWEBP_PIXELS: u64 = 16 << 20;
/// The largest frame of H.264 level 5.1, the most browsers encode and phones play: 4096 × 2304.
const MAX_MP4_SIDE: u32 = 4096;
const MAX_MP4_PIXELS: u64 = 4096 * 2304;
/// Coarser levels are offered while the output's long side stays at least this long.
pub const MIN_LONG_SIDE: u32 = 512;
/// The largest whole-number upscale.
pub const MAX_SCALE: u32 = 8;
/// The most bytes of decoded samples an export holds: each page it reads keeps two
/// segments' decoders. The largest square within [`MAX_PIXELS`] reads at most 10 × 10 pages,
/// within this at every level; a long strip reads far more.
const MAX_DECODED: u64 = 1 << 30;

/// A rectangle of canvas pixels (or, at a level, of its samples): columns `x[0]..x[1]` and
/// rows `y[0]..y[1]`. One whose ends are the wrong way round is empty.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct Rect {
    pub x: [u32; 2],
    pub y: [u32; 2],
}

impl Rect {
    /// The samples at `level` covering this rectangle of canvas pixels: each edge rounded
    /// outward to the level's 2ⁿ-pixel grid.
    pub fn at_level(self, level: u8) -> Self {
        let edges = |[from, to]: [u32; 2]| match 1u32.checked_shl(level.into()) {
            Some(side) => [from >> level, to.div_ceil(side)],
            // A sample wider than any coordinate.
            None => [0, u32::from(to > 0)],
        };
        Self {
            x: edges(self.x),
            y: edges(self.y),
        }
    }

    pub fn width(self) -> u32 {
        self.x[1].saturating_sub(self.x[0])
    }

    pub fn height(self) -> u32 {
        self.y[1].saturating_sub(self.y[0])
    }

    pub fn pixels(self) -> u64 {
        u64::from(self.width()) * u64::from(self.height())
    }

    fn long_side(self) -> u32 {
        self.width().max(self.height())
    }

    /// The pages this rectangle of samples reads.
    fn pages(self) -> u64 {
        let span = |[from, to]: [u32; 2]| u64::from(to.div_ceil(PAGE).saturating_sub(from / PAGE));
        span(self.x) * span(self.y)
    }

    /// This rectangle cut to the canvas.
    pub fn on_canvas(self) -> Self {
        let clamp = |[from, to]: [u32; 2]| [from.min(CANVAS), to.min(CANVAS)];
        Self {
            x: clamp(self.x),
            y: clamp(self.y),
        }
    }
}

/// The file an export writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Png,
    Webp,
    Apng,
    Gif,
    /// An animated WebP.
    Awebp,
    /// H.264 video, which the page encodes.
    Mp4,
}

impl Format {
    pub fn animated(self) -> bool {
        matches!(self, Self::Apng | Self::Gif | Self::Awebp | Self::Mp4)
    }

    /// The longest side the format can hold: WebP's 14-bit sizes, GIF's 16-bit ones, and what
    /// browsers encode as an MP4.
    fn max_side(self) -> u32 {
        match self {
            Self::Webp | Self::Awebp => 16_383,
            Self::Gif => u16::MAX.into(),
            Self::Mp4 => MAX_MP4_SIDE,
            Self::Png | Self::Apng => u32::MAX,
        }
    }

    /// The most pixels a frame may have after upscaling.
    fn max_pixels(self) -> u64 {
        match self {
            Self::Awebp => MAX_AWEBP_PIXELS,
            Self::Mp4 => MAX_MP4_PIXELS,
            Self::Png | Self::Webp | Self::Apng | Self::Gif => MAX_PIXELS,
        }
    }

    /// The frame rates offered, slowest first. Browsers slow a GIF frame shorter than 2
    /// hundredths of a second, or an APNG or WebP frame of at most 10 ms, to a tenth of a second.
    pub fn rates(self) -> &'static [u32] {
        const RATES: [u32; 12] = [5, 10, 12, 15, 20, 24, 25, 30, 48, 50, 60, 120];
        let fastest = match self {
            Self::Gif => 50,
            Self::Mp4 => 120,
            Self::Png | Self::Webp | Self::Apng | Self::Awebp => 60,
        };
        &RATES[..RATES.partition_point(|&rate| rate <= fastest)]
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Png | Self::Apng => "png",
            Self::Webp | Self::Awebp => "webp",
            Self::Gif => "gif",
            Self::Mp4 => "mp4",
        }
    }
}

/// How long an animation runs: for this many seconds, or this many times faster than the
/// archive's own time.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Timing {
    Seconds(f64),
    Speed(f64),
}

/// The moments an export shows: one, for a still, or a range played at `fps` frames a second.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Time {
    Moment {
        at: u64,
    },
    Range {
        from: u64,
        to: u64,
        fps: u32,
        timing: Timing,
    },
}

impl Time {
    /// How many frames the export steps through, before identical neighbours merge: one for
    /// a moment; for a range, its running time at `fps`, at least two (its ends).
    pub fn frames(self) -> u64 {
        let Self::Range {
            from,
            to,
            fps,
            timing,
        } = self
        else {
            return 1;
        };
        let seconds = match timing {
            Timing::Seconds(seconds) => seconds,
            Timing::Speed(times) => to.saturating_sub(from) as f64 / 1000.0 / times,
        };
        ((seconds * f64::from(fps)).round() as u64).max(2)
    }

    /// The moment frame `k` shows: the range's start and end at the first and last frame and
    /// even steps between, in whole milliseconds that never drift.
    pub fn at(self, k: u64) -> u64 {
        match self {
            Self::Moment { at } => at,
            Self::Range { from, to, .. } => {
                let last = self.frames() - 1;
                from + (u128::from(k) * u128::from(to - from) / u128::from(last)) as u64
            }
        }
    }
}

/// What the page asks to export.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Settings {
    /// The selection, in canvas pixels.
    pub area: Rect,
    pub format: Format,
    pub level: u8,
    /// Each sample becomes `scale` × `scale` pixels.
    pub scale: u32,
    pub time: Time,
    /// Burn the moment into each frame.
    pub timestamp: bool,
    /// Flash what changes in an animation white ([`super::flash`]).
    pub flash: bool,
    /// Play an animated image over and over, rather than once.
    pub loops: bool,
    /// Pack an animated WebP tighter, at about four times the work.
    pub tight: bool,
}

/// The levels `area` exports at in `format`: from the finest from which every level's output
/// fits the format's pixels and sides, and its pages' decoders fit [`MAX_DECODED`], to
/// the coarsest whose long side is still [`MIN_LONG_SIDE`], or the finest alone when even
/// it is shorter. Level 0's samples are a quarter the size of the levels above, so a thin strip
/// can fit at level 0 and not at level 1.
pub fn levels(area: Rect, format: Format) -> std::ops::RangeInclusive<u8> {
    let fits = |level: u8| {
        let at = area.at_level(level);
        let decoded = at.pages() * 2 * (PAGE_SAMPLES * sample_bytes(level)) as u64;
        at.pixels() <= format.max_pixels() && at.long_side() <= format.max_side() && decoded <= MAX_DECODED
    };
    let finest = (0..=TOP).find(|&level| (level..=TOP).all(fits)).unwrap_or(TOP);
    let coarsest = (finest..=TOP)
        .take_while(|&level| area.at_level(level).long_side() >= MIN_LONG_SIDE)
        .last();
    finest..=coarsest.unwrap_or(finest)
}

/// The upscales a `size`-sample output takes in `format`: each whole number up to
/// [`MAX_SCALE`] that keeps it within the format's pixels and sides; always 1×.
pub fn scales(size: Rect, format: Format) -> std::ops::RangeInclusive<u32> {
    let fits = |k: u32| {
        size.pixels() * u64::from(k * k) <= format.max_pixels()
            && u64::from(size.long_side()) * u64::from(k) <= u64::from(format.max_side())
    };
    1..=(2..=MAX_SCALE).take_while(|&k| fits(k)).last().unwrap_or(1)
}

impl Settings {
    /// Whether the export flashes changes: an animation asked to. A still has none.
    pub fn flashes(&self) -> bool {
        self.flash && matches!(self.time, Time::Range { .. })
    }

    /// How many frames the export steps through: its time's, then those the last flashes fade
    /// over, so the frame it ends on is clean.
    pub fn frames(&self) -> u64 {
        let fade = match self.time {
            Time::Range { fps, .. } if self.flash => flash::frames(fps),
            _ => 0,
        };
        self.time.frames() + u64::from(fade)
    }

    /// About how many seconds an animation plays, its pauses on the first and last frame
    /// included; less when nothing changes near its ends. A still plays none.
    pub fn seconds(&self) -> f64 {
        let Time::Range { fps, .. } = self.time else {
            return 0.0;
        };
        (self.frames() - 2) as f64 / f64::from(fps) + f64::from(FIRST_HOLD + LAST_HOLD)
    }

    /// The moment frame `k` shows.
    pub fn moment(&self, k: u64) -> u64 {
        self.time.at(k.min(self.time.frames() - 1))
    }

    /// The samples exported, at the chosen level.
    pub fn samples(&self) -> Rect {
        self.area.on_canvas().at_level(self.level)
    }

    /// The output's width and height, including the footer below the upscaled artwork.
    pub fn size(&self, credit_height: u32) -> [u32; 2] {
        let samples = self.samples();
        let width = samples.width().saturating_mul(self.scale);
        let art = samples.height().saturating_mul(self.scale);
        let stamp = if self.timestamp { super::stamp::height(width) } else { 0 };
        [width, art.saturating_add(stamp).saturating_add(credit_height)]
    }

    /// Why these settings can't be exported, if they can't.
    pub fn check(&self, credit_height: u32) -> Result<(), String> {
        let area = self.area.on_canvas();
        if area.pixels() == 0 {
            return Err("The selection is empty.".into());
        }
        if !levels(area, self.format).contains(&self.level) {
            return Err(format!(
                "Level {} isn't offered for this selection.",
                self.level
            ));
        }
        if !scales(self.samples(), self.format).contains(&self.scale) {
            return Err(format!("{}× is too large for this selection.", self.scale));
        }
        let [width, height] = self.size(credit_height);
        if height > self.format.max_side() || u64::from(width) * u64::from(height) > self.format.max_pixels() {
            return Err("The footer makes this file too large. Choose less detail or enlarge it less.".into());
        }
        match self.time {
            Time::Moment { .. } if self.format.animated() => {
                Err("An animation needs a time range.".into())
            }
            Time::Range { .. } if !self.format.animated() => {
                Err("A still needs one moment.".into())
            }
            Time::Range { from, to, .. } if to <= from => {
                Err("The range ends before it starts.".into())
            }
            Time::Range { fps, .. } if !self.format.rates().contains(&fps) => {
                Err(format!("{fps} fps isn't offered."))
            }
            Time::Range {
                timing: Timing::Seconds(v) | Timing::Speed(v),
                ..
            } if !(v > 0.0 && v.is_finite()) => Err("The timing must be more than zero.".into()),
            _ => Ok(()),
        }
    }

    /// A rough size of the file in bytes, before anything is read: what the research's
    /// measurements and the exports tried so far average per pixel. Upscaled pixels repeat
    /// their neighbours, so they cost far less than new ones.
    pub fn estimate(&self, credit_height: u32) -> u64 {
        let [width, height] = self.size(credit_height);
        let footer = height - self.samples().height().saturating_mul(self.scale);
        let pixels = f64::from(width) * (f64::from(self.samples().height()) + f64::from(footer));
        let first = pixels
            * if self.format == Format::Webp {
                0.2
            } else {
                0.3
            };
        let later = match self.format {
            Format::Png | Format::Webp => 0.0,
            Format::Apng => 0.003,
            Format::Gif | Format::Awebp => 0.004,
            // At 2×, its default: a video pays for upscaled pixels too.
            Format::Mp4 => 0.05,
        };
        // Each change shows in many frames, as it fades.
        let later = if self.flashes() { later * 2.0 } else { later };
        let later = if self.format == Format::Awebp && self.tight { later * 0.85 } else { later };
        // Past 30 fps the same changes only spread over more frames.
        let spread = match self.time {
            Time::Range { fps, .. } => (30.0 / f64::from(fps)).min(1.0),
            Time::Moment { .. } => 1.0,
        };
        (first + pixels * later * spread * (self.frames() - 1) as f64) as u64
    }
}

/// The least seconds an animation shows its first and last frames, so a viewer can compare them
/// as it loops. Link previews hold theirs as long (wpa-card's `webp`).
pub const FIRST_HOLD: u16 = 1;
pub const LAST_HOLD: u16 = 5;

/// How long, in `per_second`ths of a second, frames `from..to` of an animation at `fps` show:
/// rounded where they end, so the delays add up to the running time and never drift.
fn delay(from: u64, to: u64, fps: u32, per_second: u64) -> u64 {
    let at = |k: u64| (k * per_second + u64::from(fps) / 2) / u64::from(fps);
    at(to) - at(from)
}

/// [`delay`] in a GIF's hundredths of a second.
pub fn gif_delay(from: u64, to: u64, fps: u32) -> u16 {
    delay(from, to, fps, 100).min(u16::MAX.into()) as u16
}

/// [`delay`] in a WebP's milliseconds.
pub fn webp_delay(from: u64, to: u64, fps: u32) -> u32 {
    delay(from, to, fps, 1000) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    const TILE: u32 = 1000;

    fn rect(x: [u32; 2], y: [u32; 2]) -> Rect {
        Rect { x, y }
    }

    /// At level n the selection's edges round outward to whole samples, so the export covers
    /// all of it and never a sample less.
    #[test]
    fn a_selection_rounds_outward_at_each_level() {
        let area = rect([1_036_517, 1_037_003], [703_999, 704_001]);
        let cases = [
            (0, rect([1_036_517, 1_037_003], [703_999, 704_001])),
            (1, rect([518_258, 518_502], [351_999, 352_001])),
            (2, rect([259_129, 259_251], [175_999, 176_001])),
            (3, rect([129_564, 129_626], [87_999, 88_001])),
        ];
        for (level, expected) in cases {
            assert_eq!(area.at_level(level), expected, "level {level}");
        }
    }

    /// A 4 × 4-tile selection gets level 0 and the two coarser levels whose long side is still
    /// 512 px; a whole country's worth starts at the first level within 64 MiP; a speck gets
    /// level 0 alone.
    #[test]
    fn the_levels_offered_follow_the_selection_size() {
        let square = |tiles: u32| rect([0, tiles * TILE], [0, tiles * TILE]);
        assert_eq!(levels(square(4), Format::Png), 0..=2);
        // 100 × 100 tiles: level 3 is 12,500² = 149 MiP, level 4 is 6,250² = 37 MiP.
        assert_eq!(levels(square(100), Format::Png), 4..=7);
        assert_eq!(levels(rect([5, 45], [5, 30]), Format::Png), 0..=0);
        // WebP holds at most 16,383 a side: 20 tiles across start one level coarser.
        assert_eq!(levels(rect([0, 20 * TILE], [0, TILE]), Format::Webp), 1..=5);
        // A pixel-high strip across the canvas fits in 64 MiP at level 0, but reads 2,048 of its
        // pages; level 4 reads 128 colour pages, within what an export holds decoded.
        assert_eq!(levels(rect([0, CANVAS], [0, 1]), Format::Png), 4..=11);
        // 400 tiles of it read 763 MiB decoded at level 0, but 1.5 GiB at level 1 and 763 MiB
        // again at level 2.
        assert_eq!(levels(rect([0, 400 * TILE], [0, 1]), Format::Png), 2..=9);
    }

    /// An animated WebP stops at 16 MiP, which its encoder's memory allows: a tile at 4×, and a
    /// selection of 5 × 5 tiles from level 1.
    #[test]
    fn upscales_stop_at_64_mip() {
        assert_eq!(scales(rect([0, 1000], [0, 1000]), Format::Awebp), 1..=4);
        assert_eq!(levels(rect([0, 5000], [0, 5000]), Format::Awebp), 1..=3);
        assert_eq!(levels(rect([0, 5000], [0, 5000]), Format::Apng), 0..=3);
        // An MP4 stops at 4096 × 2304, lying down or standing up.
        assert_eq!(scales(rect([0, 1024], [0, 576]), Format::Mp4), 1..=4);
        assert_eq!(scales(rect([0, 576], [0, 1025]), Format::Mp4), 1..=3);
        assert_eq!(scales(rect([0, 1000], [0, 1000]), Format::Png), 1..=8);
        // 4,000² × 2² is 61 MiP; × 3² is 137 MiP.
        assert_eq!(scales(rect([0, 4000], [0, 4000]), Format::Png), 1..=2);
        assert_eq!(scales(rect([0, 9000], [0, 9000]), Format::Png), 1..=1);
    }

    /// Frames step through the range in whole milliseconds from its start to exactly its end,
    /// at the count the timing asks.
    #[test]
    fn frames_step_evenly_from_the_start_to_the_end() {
        let range = |timing| Time::Range {
            from: 1_000,
            to: 11_000,
            fps: 30,
            timing,
        };
        let seconds = range(Timing::Seconds(0.1));
        assert_eq!(seconds.frames(), 3);
        assert_eq!(
            (0..3).map(|k| seconds.at(k)).collect::<Vec<_>>(),
            [1_000, 6_000, 11_000]
        );
        // 10 s of archive at 100× faster plays 0.1 s: 3 frames at 30 fps.
        assert_eq!(range(Timing::Speed(100.0)).frames(), 3);
        // A day at 30 fps over 7 frames: steps of 14,400,000 ms, none lost to rounding.
        let day = Time::Range {
            from: 0,
            to: 86_400_000,
            fps: 30,
            timing: Timing::Seconds(7.0 / 30.0),
        };
        assert_eq!(day.at(6), 86_400_000);
        assert_eq!(day.at(1), 14_400_000);
        // Uneven steps land on whole milliseconds and still end on the end.
        let uneven = Time::Range {
            from: 0,
            to: 10,
            fps: 30,
            timing: Timing::Seconds(4.0 / 30.0),
        };
        assert_eq!(
            (0..4).map(|k| uneven.at(k)).collect::<Vec<_>>(),
            [0, 3, 6, 10]
        );
        assert_eq!(Time::Moment { at: 42 }.frames(), 1);
    }

    /// No rate offered makes a frame so short that browsers slow it down.
    #[test]
    fn every_rate_plays_as_written() {
        for (format, fastest, shortest) in [(Format::Gif, 50, 2), (Format::Awebp, 60, 11), (Format::Apng, 60, 11)] {
            assert_eq!(format.rates().last(), Some(&fastest));
            for &fps in format.rates() {
                let delays = (0..u64::from(fps)).map(|k| match format {
                    Format::Gif => u32::from(gif_delay(k, k + 1, fps)),
                    _ => webp_delay(k, k + 1, fps),
                });
                assert!(delays.min().unwrap() >= shortest, "{format:?} at {fps}");
            }
        }
        assert_eq!(Format::Mp4.rates().last(), Some(&120));
    }

    /// At 30 fps a frame lasts 3⅓ hundredths: GIF delays run 3, 4, 3, … so ten frames take
    /// exactly a third of a second, and a merged run of frames rounds once.
    #[test]
    fn gif_delays_round_without_drifting() {
        let delays: Vec<u16> = (0..10).map(|k| gif_delay(k, k + 1, 30)).collect();
        assert_eq!(delays, [3, 4, 3, 3, 4, 3, 3, 4, 3, 3]);
        assert_eq!(delays.iter().map(|&d| u32::from(d)).sum::<u32>(), 33);
        assert_eq!(gif_delay(0, 7, 30), 23);
        assert_eq!(gif_delay(0, 1, 50), 2);
    }

    /// Settings the page sends mid-edit, as a selection dragged backwards or a range ending
    /// before it starts, still plan, and the check says why they can't export.
    #[test]
    fn settings_mid_edit_plan_and_fail_the_check() {
        let still = Settings {
            area: rect([0, 4 * TILE], [0, 4 * TILE]),
            format: Format::Png,
            level: 0,
            scale: 1,
            time: Time::Moment { at: 0 },
            timestamp: false,
            flash: false,
            loops: true,
            tight: false,
        };
        let backwards = Time::Range { from: 10_000, to: 0, fps: 30, timing: Timing::Speed(10.0) };
        let cases = [
            ("a selection dragged backwards", Settings { area: rect([4 * TILE, 0], [4 * TILE, 0]), ..still.clone() }),
            ("a range ending before it starts", Settings { format: Format::Gif, time: backwards, ..still.clone() }),
            ("a level past the pyramid", Settings { level: 40, ..still.clone() }),
            ("a scale past those offered", Settings { scale: u32::MAX, ..still.clone() }),
        ];
        for (case, settings) in cases {
            settings.size(0);
            settings.time.frames();
            settings.estimate(0);
            assert!(settings.check(0).is_err(), "{case}");
        }
        let tall = Settings { area: rect([0, 300], [0, 16_370]), format: Format::Webp, ..still };
        assert!(tall.check(0).is_ok());
        assert!(tall.check(18).is_err());
    }
}
