//! Exporting a selection of the map as an image or an animation, in the browser (decided in
//! Caelestis #1292): the [`plan`] says what the export will be, an [`Exporter`] reads the
//! selection's pages moment by moment ([`read`]), composes each frame (upscaled, over the
//! street map when asked, with the [`stamp`]), and streams it into the [`encode`]r.
//!
//! At level 0, without the street map, frames are palette indices: the file holds the
//! timelapse's exact colours, and the stamp adds its band and text as palette entries of their
//! own. Coarser levels average colours, and the street map has any, so those frames are RGBA.

pub mod encode;
pub mod plan;
mod read;
pub mod stamp;

use std::sync::Arc;
use std::time::Duration;

use web_time::Instant;
use wpa_codec::manifest::Manifest;

use crate::chain;
use crate::commands::{CANCELLED, Export};
use encode::{Encoder, Pixels};
use plan::{Rect, Settings, Time};
use read::AreaReader;
use stamp::Cover;

/// One timelapse of the chain the player plays: where it is, and its manifest.
pub struct Source {
    pub base: String,
    pub manifest: Manifest,
}

/// An RGBA image laid at the bottom right of each frame after upscaling: the street map's
/// credit, drawn by the page.
pub struct Overlay {
    pub size: [u32; 2],
    pub rgba: Vec<u8>,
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
    credit: Option<Overlay>,
    frames: u64,
    next: u64,
    /// The frame being made: the samples as read, as pixels, and upscaled and stamped.
    read: Vec<u8>,
    base: Vec<u8>,
    out: Vec<u8>,
    encoder: Option<Encoder>,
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
        settings.check()?;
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
            let band = palette
                .iter()
                .map(|&colour| stamp::blend(colour, stamp::BAND))
                .collect::<Vec<_>>();
            palette.extend(band);
            palette.push(stamp::TEXT);
        }
        let indexed = settings.level == 0 && basemap.is_none() && palette.len() <= 256;
        let pixels = if indexed {
            Pixels::Indexed(palette)
        } else {
            Pixels::Rgba
        };
        let [width, height] = settings.size();
        let frames = settings.time.frames();
        let fps = match settings.time {
            Time::Range { fps, .. } => fps,
            Time::Moment { .. } => 1,
        };
        let bytes = pixels.bytes();
        let encoder = Encoder::new(
            settings.format,
            [width, height],
            pixels.clone(),
            fps,
            frames,
        )
        .map_err(|e| format!("{e:#}"))?;
        Ok(Self {
            read: vec![0; area * wpa_pyramid::sample_bytes(settings.level)],
            base: vec![0; area * bytes],
            out: vec![0; width as usize * height as usize * bytes],
            settings,
            sources,
            remap,
            pixels,
            colours,
            reader: None,
            basemap,
            credit,
            frames,
            next: 0,
            encoder: Some(encoder),
            wake: Arc::new(wake),
            straight: Straight::new(),
        })
    }

    /// Make frames for up to `budget` (at least one, once its pages are in), then say where
    /// the export stands. Call it again until it is done or failed.
    pub fn step(&mut self, budget: Duration) -> Step {
        let began = Instant::now();
        while self.next < self.frames {
            let t = self.settings.time.at(self.next);
            let manifests: Vec<&Manifest> =
                self.sources.iter().map(|source| &source.manifest).collect();
            let source = chain::playing(&manifests, t);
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
            match reader.read(t, &mut self.read) {
                Err(error) => return Step::Failed(error),
                Ok(false) => return self.working(),
                Ok(true) => {}
            }
            self.compose(source, t);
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

    /// Make the frame at `t` from the samples read from `source` into `out`.
    fn compose(&mut self, source: usize, t: u64) {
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
        upscale(
            &self.base,
            samples,
            self.pixels.bytes(),
            self.settings.scale,
            &mut self.out,
        );
        let size = self.settings.size();
        let width = size[0] as usize;
        if self.settings.timestamp {
            let (out, colours) = (&mut self.out, self.colours as u8);
            match &self.pixels {
                Pixels::Indexed(_) => stamp::draw(&stamp::text(t), size, |x, y, cover| {
                    let pixel = &mut out[y as usize * width + x as usize];
                    *pixel = match cover {
                        Cover::Band => colours + *pixel,
                        Cover::Text => 2 * colours,
                    };
                }),
                Pixels::Rgba => stamp::draw(&stamp::text(t), size, |x, y, cover| {
                    let at = (y as usize * width + x as usize) * 4;
                    let pixel = &mut out[at..at + 4];
                    let over = if cover == Cover::Text {
                        stamp::TEXT
                    } else {
                        stamp::BAND
                    };
                    let blended = stamp::blend([pixel[0], pixel[1], pixel[2], pixel[3]], over);
                    pixel.copy_from_slice(&blended);
                }),
            }
        }
        if let (Some(credit), Pixels::Rgba) = (&self.credit, &self.pixels) {
            let [w, h] = credit.size.map(|v| v as usize);
            let (left, top) = (
                width.saturating_sub(w),
                (size[1] as usize).saturating_sub(h),
            );
            for y in 0..h.min(size[1] as usize) {
                for x in 0..w.min(width) {
                    let (at, from) = (((top + y) * width + left + x) * 4, (y * w + x) * 4);
                    let over = &credit.rgba[from..from + 4];
                    let pixel = &mut self.out[at..at + 4];
                    let blended = stamp::blend(
                        [pixel[0], pixel[1], pixel[2], pixel[3]],
                        [over[0], over[1], over[2], over[3]],
                    );
                    pixel.copy_from_slice(&blended);
                }
            }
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
            progress,
            done,
        } = export;
        match Exporter::new(settings, sources, basemap, credit, wake) {
            Ok(exporter) => Some(Self {
                exporter,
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

    #[test]
    fn upscaling_repeats_each_sample() {
        let size = Rect {
            x: [0, 2],
            y: [0, 1],
        };
        let mut out = [0; 12];
        upscale(&[1, 2], size, 1, 2, &mut out[..8]);
        assert_eq!(out[..8], [1, 1, 2, 2, 1, 1, 2, 2]);
        upscale(&[1, 2], size, 1, 1, &mut out[..2]);
        assert_eq!(out[..2], [1, 2]);
    }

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
