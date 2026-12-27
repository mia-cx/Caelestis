//! Exporting a selection of the map as an image or an animation, in the browser (decided in
//! Caelestis #1292): the [`plan`] says what the export will be, an [`Exporter`] reads the
//! selection's pages moment by moment ([`read`]), composes each frame (upscaled, over the
//! street map when asked, with the [`stamp`]), and streams it into the [`encode`]r.
//!
//! At level 0, without the street map, frames are palette indices: the file holds the
//! timelapse's exact colours, and the stamp adds its band and text as palette entries of their
//! own. Coarser levels average colours, the street map has any, and changes [`flash`] in shades
//! between white and their colour, so those frames are RGBA.

mod awebp;
pub mod encode;
mod flash;
pub mod measure;
pub mod plan;
mod read;
pub mod stamp;

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use web_time::Instant;
use wpa_codec::manifest::Manifest;

use crate::chain;
use crate::commands::{CANCELLED, Export};
use encode::{Encoder, Options, Pixels};
use flash::Flash;
use plan::{Format, Rect, Settings, Time};
use read::AreaReader;
use stamp::Cover;

/// One timelapse of the chain the player plays: where it is, and its manifest.
pub struct Source {
    pub base: String,
    pub manifest: Manifest,
}

/// The credit banner below the timestamp. The page draws the text as RGBA and the exporter
/// extends the background to the right edge, even on frames wider than a browser canvas.
pub struct Overlay {
    pub size: [u32; 2],
    pub rgba: Vec<u8>,
}

/// The page's encoder, for the formats it encodes itself.
pub struct Video {
    pub frame: encode::Emit,
    /// Whether it has room for another frame. The export waits until it does, so frames don't
    /// pile up in memory.
    pub ready: Box<dyn Fn() -> bool>,
}

/// What became of a [`Exporter::step`].
#[derive(Debug, PartialEq)]
pub enum Step {
    /// `frame` of `of` frame times are written.
    Working {
        frame: u64,
        of: u64,
    },
    /// The file.
    Done(Vec<u8>),
    Failed(String),
}

pub struct Exporter {
    settings: Settings,
    sources: Vec<Source>,
    /// Each source's palette indices as the export's.
    remap: Vec<[u8; 256]>,
    pixels: Pixels,
    /// How many colours the timelapses have between them: the stamp's palette entries follow.
    colours: usize,
    reader: Option<(usize, AreaReader)>,
    /// The street map under the selection, straight RGBA, a pixel a sample.
    basemap: Option<Vec<u8>>,
    frames: u64,
    next: u64,
    /// The frame being made: the samples as read, as pixels, and upscaled and stamped.
    read: Vec<u8>,
    base: Vec<u8>,
    out: Vec<u8>,
    encoder: Option<Encoder>,
    /// The flashes over the art, when asked for.
    flash: Option<Flash>,
    /// How many colours a GIF frame's art may take, where it can stay exact.
    gif_colours: Option<usize>,
    /// Whether the page's encoder has room for another frame.
    ready: Box<dyn Fn() -> bool>,
    wake: Arc<dyn Fn() + Send + Sync>,
    straight: Straight,
}

impl Exporter {
    /// An export of `settings` from the chain `sources`, oldest first, over `basemap` with its
    /// `credit` when given; `wake` wakes the player as fetches land.
    pub fn new(
        settings: Settings,
        sources: Vec<Source>,
        basemap: Option<Vec<u8>>,
        credit: Option<Overlay>,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let credit_height = credit.as_ref().map_or(0, |banner| banner.size[1]);
        settings.check(credit_height)?;
        if sources.is_empty() {
            return Err("There's no timelapse to export from.".into());
        }
        let samples = settings.samples();
        let area = samples.pixels() as usize;
        if basemap.as_ref().is_some_and(|map| map.len() != area * 4) {
            return Err("The street map isn't the selection's size.".into());
        }
        let (mut palette, remap) = palette(&sources);
        let colours = palette.len();
        if settings.timestamp {
            palette.extend([stamp::BAND, stamp::TEXT]);
        }
        // A credit is drawn in its own colours, so an export carrying one is RGBA.
        let indexed = settings.level == 0
            && basemap.is_none()
            && credit.is_none()
            && !settings.flashes()
            && palette.len() <= 256;
        let pixels = if indexed {
            Pixels::Indexed(palette)
        } else {
            Pixels::Rgba
        };
        let [width, height] = settings.size(credit_height);
        let mut out = vec![0; width as usize * height as usize * pixels.bytes()];
        // The banner is identical on every frame. Extend its right padding to the file width.
        if let Some(credit) = credit {
            let w = credit.size[0];
            if w == 0 || w > width || credit.rgba.len() != (w * credit_height * 4) as usize {
                return Err("The credit banner has the wrong size.".into());
            }
            let stride = width as usize * 4;
            let footer = &mut out[(height - credit_height) as usize * stride..];
            for (row, src) in footer.chunks_exact_mut(stride).zip(credit.rgba.chunks_exact(w as usize * 4)) {
                let (banner, padding) = row.split_at_mut(src.len());
                banner.copy_from_slice(src);
                for pixel in padding.chunks_exact_mut(4) {
                    pixel.copy_from_slice(&src[src.len() - 4..]);
                }
            }
        }
        let frames = settings.frames();
        let fps = match settings.time {
            Time::Range { fps, .. } => fps,
            Time::Moment { .. } => 1,
        };
        let bytes = pixels.bytes();
        // A street map or a video's background leaves nothing translucent.
        let hard = basemap.is_none() && settings.format != Format::Mp4;
        let flash = settings.flashes().then(|| Flash::new(area, settings.level, fps, hard));
        // Past 256 colours a GIF frame's are approximate. The art shares them with the footer,
        // a flash's white and the clear pixels.
        let gif_colours = (settings.format == Format::Gif && settings.level == 0 && basemap.is_none()).then(|| {
            let footer = out.chunks_exact(bytes).collect::<HashSet<_>>().len();
            256usize.saturating_sub(footer + 4)
        });
        let encoder = Encoder::new(
            settings.format,
            [width, height],
            pixels.clone(),
            fps,
            frames,
            Options { loops: settings.loops, tight: settings.tight },
        )
        .map_err(|e| format!("{e:#}"))?;
        Ok(Self {
            read: vec![0; area * wpa_pyramid::sample_bytes(settings.level)],
            base: vec![0; area * bytes],
            out,
            settings,
            sources,
            remap,
            pixels,
            colours,
            reader: None,
            basemap,
            frames,
            next: 0,
            encoder: Some(encoder),
            flash,
            gif_colours,
            ready: Box::new(|| true),
            wake: Arc::new(wake),
            straight: Straight::new(),
        })
    }

    /// Hand the frames to the page's encoder. The export then finishes with an empty file.
    pub fn with_video(mut self, video: Video) -> Self {
        if let Some(encoder) = &mut self.encoder {
            encoder.emit(video.frame);
        }
        Self { ready: video.ready, ..self }
    }

    /// Make frames for up to `budget` (at least one, once its pages are in), then say where
    /// the export stands. Call it again until it is done or failed.
    pub fn step(&mut self, budget: Duration) -> Step {
        let began = Instant::now();
        while self.next < self.frames {
            if !(self.ready)() {
                return self.working();
            }
            match self.read(self.next) {
                Err(error) => return Step::Failed(error),
                Ok(false) => return self.working(),
                Ok(true) => {}
            }
            self.compose(self.next);
            let encoder = self
                .encoder
                .as_mut()
                .expect("the encoder lasts until the end");
            if let Err(error) = encoder.push(&self.out) {
                return Step::Failed(format!("{error:#}"));
            }
            self.next += 1;
            if began.elapsed() >= budget {
                return self.working();
            }
        }
        match self.encoder.take().map(Encoder::finish) {
            Some(Ok(file)) => Step::Done(file),
            Some(Err(error)) => Step::Failed(format!("{error:#}")),
            None => Step::Failed("The export already finished.".into()),
        }
    }

    fn working(&self) -> Step {
        Step::Working {
            frame: self.next,
            of: self.frames,
        }
    }

    /// The timelapse playing on frame `k`.
    fn playing(&self, k: u64) -> usize {
        let manifests: Vec<&Manifest> = self.sources.iter().map(|source| &source.manifest).collect();
        chain::playing(&manifests, self.settings.moment(k))
    }

    /// Whether a timelapse itself begins on frame `k`, so nothing in it changed.
    fn begins(&self, k: u64) -> bool {
        k == 0 || self.settings.moment(k - 1) < self.sources[self.playing(k)].manifest.start_ms
    }

    /// The shades a flash fades in when every colour of a GIF fades at once.
    fn fewest_shades(&self) -> usize {
        self.gif_colours.map_or(usize::MAX, |most| (most.saturating_sub(self.colours) / self.colours).max(1))
    }

    /// Read frame `k`'s samples; `Ok(false)` while something they need is loading.
    fn read(&mut self, k: u64) -> Result<bool, String> {
        let source = self.playing(k);
        if self.reader.as_ref().is_none_or(|(i, _)| *i != source) {
            let wake = self.wake.clone();
            let reader = AreaReader::new(
                &self.sources[source].base,
                self.settings.level,
                self.settings.samples(),
                move || wake(),
            );
            self.reader = Some((source, reader));
        }
        let (_, reader) = self.reader.as_mut().expect("a reader was just made");
        reader.read(self.settings.moment(k), &mut self.read)
    }

    /// Hand `each` every sample that differs on frame `k` from the frame before, the last one
    /// read, of the same timelapse: where it is, its alpha before and now, and whether it
    /// flashes. `Ok(false)` while something they need is loading.
    fn changes(&mut self, k: u64, mut each: impl FnMut(usize, u8, u8, bool)) -> Result<bool, String> {
        let begins = self.begins(k);
        let t = self.settings.moment(k);
        let (source, reader) = self.reader.as_mut().expect("the frame before was read");
        let palette = &self.sources[*source].manifest.palette;
        let colour = |sample: &[u8]| match self.settings.level {
            0 => palette.get(usize::from(sample[0])).copied().unwrap_or_default(),
            _ => self.straight.of(sample),
        };
        reader.changes(t, |i, before, now| {
            let (before, now) = (colour(before), colour(now));
            let flashes = !begins && self.flash.as_ref().is_some_and(|flash| flash.starts(&before, &now));
            each(i, before[3], now[3], flashes);
        })
    }

    /// Make frame `k` from the samples read into `out`.
    fn compose(&mut self, k: u64) {
        self.art();
        let begins = self.begins(k);
        if let Some(flash) = &mut self.flash {
            flash.next(&self.base, begins);
        }
        self.finish(k);
    }

    /// Turn the samples read into the export's pixels, in `base`.
    fn art(&mut self) {
        let (source, _) = self.reader.as_ref().expect("the samples were read");
        let source = *source;
        let palette = &self.sources[source].manifest.palette;
        let colour = |i: u8| palette.get(usize::from(i)).copied().unwrap_or_default();
        match (&self.pixels, self.settings.level) {
            (Pixels::Indexed(_), _) => {
                let remap = &self.remap[source];
                for (pixel, &i) in self.base.iter_mut().zip(&self.read) {
                    *pixel = remap[usize::from(i)];
                }
            }
            (Pixels::Rgba, 0) => {
                for (pixel, &i) in self.base.chunks_exact_mut(4).zip(&self.read) {
                    pixel.copy_from_slice(&colour(i));
                }
            }
            (Pixels::Rgba, _) => {
                for (pixel, sample) in self.base.chunks_exact_mut(4).zip(self.read.chunks_exact(4))
                {
                    pixel.copy_from_slice(&self.straight.of(sample));
                }
            }
        }
    }

    /// Lay the flashes, street map, upscale and stamp of frame `k` over the art in `base`, into
    /// `out`.
    fn finish(&mut self, k: u64) {
        if let Some(flash) = &mut self.flash {
            let shades = self.gif_colours.map_or(usize::MAX, |colours| flash.shades(&self.read, colours));
            flash.paint(&mut self.base, shades);
        }
        if let Some(basemap) = &self.basemap {
            for (pixel, under) in self.base.chunks_exact_mut(4).zip(basemap.chunks_exact(4)) {
                let over = [pixel[0], pixel[1], pixel[2], pixel[3]];
                pixel.copy_from_slice(&stamp::blend(
                    [under[0], under[1], under[2], under[3]],
                    over,
                ));
            }
        }
        let samples = self.settings.samples();
        let scale = self.settings.scale;
        let width = samples.width() * scale;
        let bytes = self.pixels.bytes();
        let art_len = (width * samples.height() * scale) as usize * bytes;
        let (art, footer) = self.out.split_at_mut(art_len);
        upscale(&self.base, samples, bytes, scale, art);
        if self.settings.timestamp {
            let size = [width, stamp::height(width)];
            stamp::draw(&stamp::text(self.settings.moment(k)), size, |x, y, cover| {
                let i = (y * width + x) as usize;
                match self.pixels {
                    Pixels::Indexed(_) => {
                        footer[i] = self.colours as u8 + u8::from(cover == Cover::Text);
                    }
                    Pixels::Rgba => {
                        let colour = if cover == Cover::Text { stamp::TEXT } else { stamp::BAND };
                        footer[i * 4..][..4].copy_from_slice(&colour);
                    }
                }
            });
        }
    }
}

/// An export the page asked for, under way: its [`Exporter`] and the page's callbacks.
pub struct Job {
    exporter: Exporter,
    progress: Box<dyn Fn(u64, u64)>,
    done: Box<dyn FnOnce(Result<Vec<u8>, String>)>,
}

impl Job {
    /// Start `export` from the chain `sources`; `None`, with its `done` told why, when it
    /// can't be.
    pub fn start(
        export: Export,
        sources: Vec<Source>,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Option<Self> {
        let Export {
            settings,
            basemap,
            credit,
            video,
            progress,
            done,
        } = export;
        match Exporter::new(settings, sources, basemap, credit, wake) {
            Ok(exporter) => Some(Self {
                exporter: match video {
                    Some(video) => exporter.with_video(video),
                    None => exporter,
                },
                progress,
                done,
            }),
            Err(error) => {
                done(Err(error));
                None
            }
        }
    }

    /// Work on it for up to `budget`, telling the page how far it got; once it is finished,
    /// and the page has the file or the error, `None`.
    pub fn work(mut self, budget: Duration) -> Option<Self> {
        match self.exporter.step(budget) {
            Step::Working { frame, of } => {
                (self.progress)(frame, of);
                Some(self)
            }
            Step::Done(file) => {
                (self.done)(Ok(file));
                None
            }
            Step::Failed(error) => {
                (self.done)(Err(error));
                None
            }
        }
    }

    /// Stop it, telling the page [`CANCELLED`]; what it fetched and wrote is dropped.
    pub fn cancel(self) {
        (self.done)(Err(CANCELLED.into()));
    }
}

/// The export's palette, transparent first, then every opaque colour of the sources; and each
/// source's indices into it. Past 256 colours the rest map to transparent, and the export
/// can't be indexed.
fn palette(sources: &[Source]) -> (Vec<[u8; 4]>, Vec<[u8; 256]>) {
    let mut palette = vec![[0u8; 4]];
    let remap = sources
        .iter()
        .map(|source| {
            let mut remap = [0u8; 256];
            for (i, &colour) in source.manifest.palette.iter().enumerate().take(256) {
                if colour[3] == 0 {
                    continue;
                }
                let at = palette
                    .iter()
                    .position(|&c| c == colour)
                    .unwrap_or_else(|| {
                        palette.push(colour);
                        palette.len() - 1
                    });
                remap[i] = u8::try_from(at).unwrap_or(0);
            }
            remap
        })
        .collect();
    (palette, remap)
}

/// `base`, `size` samples of `bytes` each, with each sample made `scale` × `scale` pixels,
/// into `out`.
fn upscale(base: &[u8], size: Rect, bytes: usize, scale: u32, out: &mut [u8]) {
    let (width, k) = (size.width() as usize, scale as usize);
    let stride = width * bytes * k;
    for (y, row) in base.chunks_exact(width * bytes).enumerate() {
        let first = y * k * stride;
        let wide = &mut out[first..first + stride];
        for (pixel, sample) in wide
            .chunks_exact_mut(bytes * k)
            .zip(row.chunks_exact(bytes))
        {
            for copy in pixel.chunks_exact_mut(bytes) {
                copy.copy_from_slice(sample);
            }
        }
        for repeat in 1..k {
            out.copy_within(first..first + stride, first + repeat * stride);
        }
    }
}

/// Turns a coarse level's samples (premultiplied colour in linear light, each channel
/// sRGB-encoded; see `wpa_pyramid`) into straight sRGB, through lookup tables.
struct Straight {
    /// sRGB-encoded byte → linear light.
    linear: [f32; 256],
    /// Linear light in [`STEPS`] steps → sRGB-encoded byte.
    encode: Vec<u8>,
}

/// Steps of linear light in [`Straight`]'s table: fine enough that every sRGB byte above the
/// darkest few has a step of its own.
const STEPS: usize = 4096;

impl Straight {
    fn new() -> Self {
        let eotf = |v: f32| {
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        let oetf = |c: f32| {
            if c <= 0.003_130_8 {
                c * 12.92
            } else {
                1.055 * c.powf(1.0 / 2.4) - 0.055
            }
        };
        Self {
            linear: std::array::from_fn(|v| eotf(v as f32 / 255.0)),
            encode: (0..STEPS)
                .map(|i| (oetf(i as f32 / (STEPS - 1) as f32) * 255.0).round() as u8)
                .collect(),
        }
    }

    fn of(&self, sample: &[u8]) -> [u8; 4] {
        let alpha = sample[3];
        if alpha == 0 {
            return [0; 4];
        }
        let unpremultiply = 255.0 / f32::from(alpha) * (STEPS - 1) as f32;
        let channel = |c: u8| {
            self.encode
                [((self.linear[usize::from(c)] * unpremultiply).round() as usize).min(STEPS - 1)]
        };
        [
            channel(sample[0]),
            channel(sample[1]),
            channel(sample[2]),
            alpha,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A coarse sample of opaque colour comes back as that colour; half-covered white comes
    /// back white at half alpha.
    #[test]
    fn coarse_samples_turn_straight() {
        let straight = Straight::new();
        assert_eq!(straight.of(&[237, 28, 36, 255]), [237, 28, 36, 255]);
        // Linear white at half coverage is 0.5 premultiplied, which sRGB encodes as 188.
        assert_eq!(straight.of(&[188, 188, 188, 128]), [255, 255, 255, 128]);
        assert_eq!(straight.of(&[0, 0, 0, 0]), [0; 4]);
    }
}
