//! Writing an export's frames into its file, one at a time, so memory holds a few frames
//! however long the animation runs.
//!
//! Frames arrive one per frame time. A frame identical to the one before lengthens it instead,
//! so quiet stretches add next to nothing: a frame per the longest its 16-bit delay holds. The
//! first and last frames written hold for at least [`FIRST_HOLD`] and [`LAST_HOLD`]. Each frame
//! after the first is written cropped to what changed since the last one shown:
//!
//! - **APNG** draws only the changed pixels, the rest transparent, or replaces that rectangle
//!   outright (`blend_op` source) when one of them isn't opaque. Indexed frames keep the
//!   palette's exact colours and per-entry alpha.
//! - **GIF** draws only the changed pixels over the last frame, the rest transparent. GIF can't
//!   make a shown pixel transparent again, so a frame followed by one that uncovers pixels is
//!   written whole and cleared after it shows (disposal "background"), and the next is drawn
//!   onto the cleared canvas. RGBA frames are quantized to 256 colours each, which is lossy;
//!   indexed frames are exact.
//! - **WebP** is lossless in every colour, and drawn like an APNG.
//! - **MP4** frames go to the page whole, which encodes them with the browser's own encoder.
//!
//! An APNG's frame count goes in its header, before the frames: the header names the most it
//! could be, and the count is corrected once the frames are written.

use std::cell::RefCell;
use std::io::Write;
use std::rc::Rc;

use anyhow::Context;

use super::awebp;
use super::plan::{FIRST_HOLD, Format, LAST_HOLD, Rect, gif_delay, webp_delay};

/// The frames' pixels: a byte per pixel indexing this palette (straight RGBA, entry 0
/// transparent), or straight RGBA.
#[derive(Clone, Debug, PartialEq)]
pub enum Pixels {
    Indexed(Vec<[u8; 4]>),
    Rgba,
}

impl Pixels {
    pub fn bytes(&self) -> usize {
        match self {
            Self::Indexed(_) => 1,
            Self::Rgba => 4,
        }
    }

    fn alpha(&self, pixel: &[u8]) -> u8 {
        match self {
            Self::Indexed(palette) => palette[usize::from(pixel[0])][3],
            Self::Rgba => pixel[3],
        }
    }

    /// Whether `pixel` shows in a GIF, which has no partial transparency.
    fn opaque(&self, pixel: &[u8]) -> bool {
        self.alpha(pixel) >= HALF
    }

    /// Clear the pixels of `now` that `before` already shows, to draw it over them, and say so;
    /// or leave it to replace them, when one that changed isn't opaque.
    fn only_changes(&self, now: &mut [u8], before: &[u8]) -> bool {
        let bytes = self.bytes();
        let mut pairs = now.chunks_exact(bytes).zip(before.chunks_exact(bytes));
        // Blending an opaque pixel sets it, and a clear one leaves what shows.
        let over = pairs.all(|(now, old)| now == old || self.alpha(now) == u8::MAX);
        if over {
            for (now, old) in now.chunks_exact_mut(bytes).zip(before.chunks_exact(bytes)) {
                if now == old {
                    now.fill(0);
                }
            }
        }
        over
    }

    /// `frame` as straight RGBA.
    pub fn rgba(&self, frame: &[u8]) -> Vec<u8> {
        match self {
            Self::Indexed(palette) => frame
                .iter()
                .flat_map(|&i| palette[usize::from(i)])
                .collect(),
            Self::Rgba => frame.to_vec(),
        }
    }
}

/// The alpha from which a pixel shows in a GIF.
const HALF: u8 = 128;
/// NeuQuant's speed for RGBA GIF frames: the crate's suggested balance of speed and quality.
const QUANTIZE_SPEED: i32 = 10;

/// The file growing in memory, which the encoders write to while the export keeps hold of it.
#[derive(Clone, Default)]
struct Sink(Rc<RefCell<Vec<u8>>>);

impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.borrow_mut().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

enum Writer {
    /// A still is written whole when its one frame is.
    Still,
    Apng(png::Writer<Sink>),
    Gif(gif::Encoder<Sink>),
    Awebp,
    /// The page encodes the frames ([`Encoder::emit`]), so there is no file.
    Video,
}

/// Takes a video's next distinct frame: its pixels as RGBA, and the milliseconds it starts at
/// and lasts.
pub type Emit = Box<dyn Fn(Vec<u8>, u64, u32)>;

/// How an animated image is written ([`super::plan::Settings`]).
#[derive(Clone, Copy)]
pub struct Options {
    pub loops: bool,
    pub tight: bool,
}

/// Writes frames of one size and kind of [`Pixels`] into a file of a [`Format`].
pub struct Encoder {
    options: Options,
    format: Format,
    size: [u32; 2],
    pixels: Pixels,
    fps: u32,
    sink: Sink,
    writer: Writer,
    /// The last frame pushed, not yet written, and how many frame times it lasts so far.
    pending: Vec<u8>,
    lasts: u64,
    /// What a viewer shows after the frames written so far.
    shown: Vec<u8>,
    /// Frame times and frames written.
    elapsed: u64,
    written: u32,
    /// Where a video's frames go, and where the next one starts, in milliseconds.
    emit: Option<Emit>,
    starts: u64,
}

impl Encoder {
    /// Send a video's frames to `emit`.
    pub fn emit(&mut self, emit: Emit) {
        self.emit = Some(emit);
    }

    /// An encoder for frames `size` pixels of `pixels`, in `format`; an animation plays at
    /// `fps` and has at most `frames` frames.
    pub fn new(
        format: Format,
        size: [u32; 2],
        pixels: Pixels,
        fps: u32,
        frames: u64,
        options: Options,
    ) -> anyhow::Result<Self> {
        let sink = Sink::default();
        let writer = match format {
            Format::Png | Format::Webp => Writer::Still,
            Format::Apng => {
                let mut encoder = png_encoder(sink.clone(), size, &pixels);
                // It plays 0 times for ever.
                encoder.set_animated(frames.clamp(1, u32::MAX.into()) as u32, u32::from(!options.loops))?;
                Writer::Apng(encoder.write_header()?)
            }
            Format::Gif => {
                let palette: Vec<u8> = match &pixels {
                    Pixels::Indexed(palette) => {
                        palette.iter().flat_map(|&[r, g, b, _]| [r, g, b]).collect()
                    }
                    Pixels::Rgba => Vec::new(),
                };
                let [w, h] =
                    size.map(|v| u16::try_from(v).context("a GIF is at most 65,535 pixels a side"));
                let mut encoder = gif::Encoder::new(sink.clone(), w?, h?, &palette)?;
                // A GIF that says nothing plays once.
                if options.loops {
                    encoder.set_repeat(gif::Repeat::Infinite)?;
                }
                Writer::Gif(encoder)
            }
            Format::Awebp => {
                *sink.0.borrow_mut() = awebp::header(size, options.loops);
                Writer::Awebp
            }
            Format::Mp4 => Writer::Video,
        };
        let blank = vec![0; size[0] as usize * size[1] as usize * pixels.bytes()];
        Ok(Self {
            options,
            format,
            size,
            pixels,
            fps,
            sink,
            writer,
            pending: blank.clone(),
            lasts: 0,
            shown: blank,
            elapsed: 0,
            written: 0,
            emit: None,
            starts: 0,
        })
    }

    /// Add a frame lasting one frame time: rows of pixels top to bottom.
    pub fn push(&mut self, frame: &[u8]) -> anyhow::Result<()> {
        if self.lasts > 0 && self.lasts < self.longest() && frame == self.pending.as_slice() {
            self.lasts += 1;
            return Ok(());
        }
        if self.lasts > 0 {
            self.write_pending(Some(frame))?;
        }
        self.pending.copy_from_slice(frame);
        self.lasts = 1;
        Ok(())
    }

    /// Take `frame` as what a viewer is shown, or nothing for `None`, as if it were written.
    pub fn show(&mut self, frame: Option<&[u8]>) {
        match frame {
            Some(frame) => self.shown.copy_from_slice(frame),
            None => self.shown.fill(0),
        }
    }

    /// Write `frame` next and drop it: the bytes it takes, with the file's start for the first.
    pub fn cost(&mut self, frame: &[u8]) -> anyhow::Result<usize> {
        self.pending.copy_from_slice(frame);
        self.lasts = 1;
        self.write_pending(None)?;
        Ok(self.sink.0.take().len())
    }

    /// Write what is left and return the file.
    pub fn finish(mut self) -> anyhow::Result<Vec<u8>> {
        if self.lasts > 0 {
            self.write_pending(None)?;
        }
        match self.writer {
            Writer::Still | Writer::Awebp | Writer::Video => {}
            Writer::Apng(writer) => writer.finish()?,
            Writer::Gif(encoder) => drop(encoder.into_inner()?),
        }
        let mut file = self.sink.0.take();
        match self.format {
            Format::Apng => set_frame_count(&mut file, self.written),
            Format::Awebp => awebp::finish(&mut file),
            Format::Png | Format::Webp | Format::Gif | Format::Mp4 => {}
        }
        Ok(file)
    }

    /// The most frame times one frame written can last: its delay is 16 bits, of frame times
    /// in an APNG and of hundredths of a second in a GIF, or 24 bits of milliseconds in a
    /// WebP. The last two round each end.
    fn longest(&self) -> u64 {
        match self.format {
            Format::Gif => (u64::from(u16::MAX) - 1) * u64::from(self.fps) / 100,
            Format::Awebp => u64::from(awebp::MAX_DELAY - 1) * u64::from(self.fps) / 1000,
            _ => u16::MAX.into(),
        }
    }

    /// Write the pending frame; `next` is the frame that follows it, if any.
    fn write_pending(&mut self, next: Option<&[u8]>) -> anyhow::Result<()> {
        let [width, height] = self.size;
        let bytes = self.pixels.bytes();
        let whole = Rect {
            x: [0, width],
            y: [0, height],
        };
        let changed = changed(&self.shown, &self.pending, width, bytes).unwrap_or(Rect {
            x: [0, 1],
            y: [0, 1],
        });
        let (from, to) = (self.elapsed, self.elapsed + self.lasts);
        // The least seconds this frame shows. The frames between keep their pace.
        let hold = match next {
            None => LAST_HOLD,
            Some(_) if self.written == 0 => FIRST_HOLD,
            Some(_) => 0,
        };
        match &mut self.writer {
            Writer::Still => {
                *self.sink.0.borrow_mut() =
                    still(self.format, self.size, &self.pixels, &self.pending)?
            }
            Writer::Apng(writer) => {
                // The first frame is the default image, which covers the whole canvas.
                let rect = if self.written == 0 { whole } else { changed };
                writer.reset_frame_position()?;
                writer.set_frame_dimension(rect.width(), rect.height())?;
                writer.set_frame_position(rect.x[0], rect.y[0])?;
                let fps = self.fps as u16;
                writer.set_frame_delay((self.lasts as u16).max(hold * fps), fps)?;
                let mut drawn = crop(&self.pending, width, bytes, rect);
                let over = self.pixels.only_changes(&mut drawn, &crop(&self.shown, width, bytes, rect));
                writer.set_blend_op(if over { png::BlendOp::Over } else { png::BlendOp::Source })?;
                writer.set_dispose_op(png::DisposeOp::None)?;
                writer.write_image_data(&drawn)?;
                self.shown.copy_from_slice(&self.pending);
            }
            Writer::Gif(encoder) => {
                let pixels = &self.pixels;
                let uncovers = next.is_some_and(|next| {
                    let pairs = self
                        .pending
                        .chunks_exact(bytes)
                        .zip(next.chunks_exact(bytes));
                    pairs
                        .into_iter()
                        .any(|(now, then)| pixels.opaque(now) && !pixels.opaque(then))
                });
                let rect = if self.written == 0 || uncovers {
                    whole
                } else {
                    changed
                };
                // Only what changed is drawn; the rest of the rectangle is transparent.
                let mut buffer = crop(&self.pending, width, bytes, rect);
                let before = crop(&self.shown, width, bytes, rect);
                for (pixel, old) in buffer
                    .chunks_exact_mut(bytes)
                    .zip(before.chunks_exact(bytes))
                {
                    if pixel == old || !pixels.opaque(pixel) {
                        pixel.fill(0);
                    }
                }
                let mut frame = match pixels {
                    Pixels::Indexed(_) => gif::Frame {
                        transparent: Some(0),
                        buffer: buffer.into(),
                        ..Default::default()
                    },
                    Pixels::Rgba => gif::Frame::from_rgba_speed(
                        rect.width() as u16,
                        rect.height() as u16,
                        &mut buffer,
                        QUANTIZE_SPEED,
                    ),
                };
                frame.left = rect.x[0] as u16;
                frame.top = rect.y[0] as u16;
                frame.width = rect.width() as u16;
                frame.height = rect.height() as u16;
                frame.delay = gif_delay(from, to, self.fps).max(hold * 100);
                frame.dispose = if uncovers {
                    gif::DisposalMethod::Background
                } else {
                    gif::DisposalMethod::Keep
                };
                encoder.write_frame(&frame)?;
                if uncovers {
                    self.shown.fill(0);
                } else {
                    self.shown.copy_from_slice(&self.pending);
                }
            }
            Writer::Awebp => {
                let rect = if self.written == 0 {
                    whole
                } else {
                    // A frame's corner lies on even coordinates.
                    Rect {
                        x: [changed.x[0] & !1, changed.x[1]],
                        y: [changed.y[0] & !1, changed.y[1]],
                    }
                };
                let mut drawn = crop(&self.pending, width, bytes, rect);
                let over = self.pixels.only_changes(&mut drawn, &crop(&self.shown, width, bytes, rect));
                let rgba = self.pixels.rgba(&drawn);
                let delay = webp_delay(from, to, self.fps).max(u32::from(hold) * 1000);
                awebp::frame(&mut self.sink.0.borrow_mut(), rect, rgba, delay, over, self.options.tight)?;
                self.shown.copy_from_slice(&self.pending);
            }
            Writer::Video => {
                let emit = self.emit.as_ref().context("a video needs the page to encode it")?;
                let lasts = webp_delay(from, to, self.fps).max(u32::from(hold) * 1000);
                emit(self.pixels.rgba(&self.pending), self.starts, lasts);
                self.starts += u64::from(lasts);
            }
        }
        self.elapsed = to;
        self.written += 1;
        Ok(())
    }
}

/// Whether a pixel changing from one alpha to another has `format` draw pixels that didn't
/// change again: an APNG or WebP the rectangle around the changes, a GIF the whole frame.
pub fn redraws(format: Format, from: u8, to: u8) -> bool {
    match format {
        Format::Apng | Format::Awebp => to < u8::MAX,
        Format::Gif => from >= HALF && to < HALF,
        Format::Png | Format::Webp | Format::Mp4 => false,
    }
}

/// A PNG encoder for `size` frames of `pixels`: indexed with the palette's colours and alpha,
/// or RGBA.
fn png_encoder(
    sink: Sink,
    [width, height]: [u32; 2],
    pixels: &Pixels,
) -> png::Encoder<'static, Sink> {
    let mut encoder = png::Encoder::new(sink, width, height);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::High);
    match pixels {
        Pixels::Indexed(palette) => {
            encoder.set_color(png::ColorType::Indexed);
            encoder.set_palette(
                palette
                    .iter()
                    .flat_map(|&[r, g, b, _]| [r, g, b])
                    .collect::<Vec<_>>(),
            );
            encoder.set_trns(palette.iter().map(|&[.., a]| a).collect::<Vec<_>>());
        }
        Pixels::Rgba => encoder.set_color(png::ColorType::Rgba),
    }
    encoder
}

/// A still image of `frame` in `format`: PNG as the frame's pixels, WebP as lossless RGBA.
fn still(format: Format, size: [u32; 2], pixels: &Pixels, frame: &[u8]) -> anyhow::Result<Vec<u8>> {
    let sink = Sink::default();
    match format {
        Format::Webp => {
            image_webp::WebPEncoder::new(sink.clone()).encode(
                &pixels.rgba(frame),
                size[0],
                size[1],
                image_webp::ColorType::Rgba8,
            )?;
        }
        _ => {
            let mut writer = png_encoder(sink.clone(), size, pixels).write_header()?;
            writer.write_image_data(frame)?;
            writer.finish()?;
        }
    }
    Ok(sink.0.take())
}

/// The smallest rectangle holding every pixel where frames `a` and `b` (`width` pixels of
/// `bytes` each a row) differ; `None` when they don't.
fn changed(a: &[u8], b: &[u8], width: u32, bytes: usize) -> Option<Rect> {
    let stride = width as usize * bytes;
    let mut bounds: Option<Rect> = None;
    for (y, (row_a, row_b)) in a
        .chunks_exact(stride)
        .zip(b.chunks_exact(stride))
        .enumerate()
    {
        if row_a == row_b {
            continue;
        }
        let first = row_a
            .iter()
            .zip(row_b)
            .position(|(p, q)| p != q)
            .expect("the rows differ")
            / bytes;
        let last = stride
            - 1
            - row_a
                .iter()
                .rev()
                .zip(row_b.iter().rev())
                .position(|(p, q)| p != q)
                .expect("the rows differ");
        let (first, end, y) = (first as u32, (last / bytes) as u32 + 1, y as u32);
        bounds = Some(match bounds {
            None => Rect {
                x: [first, end],
                y: [y, y + 1],
            },
            Some(r) => Rect {
                x: [r.x[0].min(first), r.x[1].max(end)],
                y: [r.y[0], y + 1],
            },
        });
    }
    bounds
}

/// The pixels of `rect` in `frame` (`width` pixels of `bytes` each a row), row by row.
fn crop(frame: &[u8], width: u32, bytes: usize, rect: Rect) -> Vec<u8> {
    let stride = width as usize * bytes;
    let [from, to] = rect.x.map(|x| x as usize * bytes);
    (rect.y[0] as usize..rect.y[1] as usize)
        .flat_map(|y| &frame[y * stride + from..y * stride + to])
        .copied()
        .collect()
}

/// Correct the frame count in an APNG's `acTL` chunk to `frames`, and the chunk's CRC.
fn set_frame_count(png: &mut [u8], frames: u32) {
    let Some(at) = png.windows(4).position(|w| w == b"acTL") else {
        return;
    };
    png[at + 4..at + 8].copy_from_slice(&frames.to_be_bytes());
    let crc = crc32fast::hash(&png[at..at + 12]);
    png[at + 12..at + 16].copy_from_slice(&crc.to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOOPS: Options = Options { loops: true, tight: false };

    /// A palette like Wplace's: transparent, then opaque colours.
    const PALETTE: [[u8; 4]; 4] = [
        [0, 0, 0, 0],
        [237, 28, 36, 255],
        [0, 0, 0, 255],
        [255, 255, 255, 255],
    ];

    /// Frames of 4 × 3 indexed pixels: `0` everywhere but the listed pixels.
    fn frame(set: &[(usize, u8)]) -> Vec<u8> {
        let mut frame = vec![0; 12];
        for &(at, index) in set {
            frame[at] = index;
        }
        frame
    }

    fn encode(format: Format, pixels: Pixels, frames: &[Vec<u8>]) -> Vec<u8> {
        let mut encoder = Encoder::new(format, [4, 3], pixels, 30, frames.len() as u64, LOOPS).unwrap();
        for f in frames {
            encoder.push(f).unwrap();
        }
        encoder.finish().unwrap()
    }

    fn rgba(frame: &[u8]) -> Vec<u8> {
        frame
            .iter()
            .flat_map(|&i| PALETTE[usize::from(i)])
            .collect()
    }

    /// Every APNG frame as a viewer composes it, with its delay in seconds.
    fn play_apng(file: &[u8]) -> Vec<(Vec<u8>, f64)> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(file));
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut reader = decoder.read_info().unwrap();
        let frames = reader.info().animation_control().unwrap().num_frames;
        let mut canvas = vec![0u8; 4 * 3 * 4];
        let mut out = Vec::new();
        for _ in 0..frames {
            let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
            reader.next_frame(&mut buffer).unwrap();
            let control = *reader.info().frame_control().unwrap();
            for y in 0..control.height as usize {
                for x in 0..control.width as usize {
                    let to =
                        ((y + control.y_offset as usize) * 4 + x + control.x_offset as usize) * 4;
                    let from = (y * control.width as usize + x) * 4;
                    if control.blend_op == png::BlendOp::Source || buffer[from + 3] == 255 {
                        canvas[to..to + 4].copy_from_slice(&buffer[from..from + 4]);
                    }
                }
            }
            out.push((
                canvas.clone(),
                f64::from(control.delay_num) / f64::from(control.delay_den),
            ));
        }
        out
    }

    /// Every GIF frame as a viewer composes it, with its delay in hundredths of a second.
    fn play_gif(file: &[u8]) -> Vec<(Vec<u8>, u16)> {
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::RGBA);
        let mut decoder = options.read_info(std::io::Cursor::new(file)).unwrap();
        let mut canvas = vec![0u8; 4 * 3 * 4];
        let mut out = Vec::new();
        while let Some(frame) = decoder.read_next_frame().unwrap() {
            for y in 0..usize::from(frame.height) {
                for x in 0..usize::from(frame.width) {
                    let from = (y * usize::from(frame.width) + x) * 4;
                    if frame.buffer[from + 3] == 0 {
                        continue;
                    }
                    let to = ((y + usize::from(frame.top)) * 4 + x + usize::from(frame.left)) * 4;
                    canvas[to..to + 4].copy_from_slice(&frame.buffer[from..from + 4]);
                }
            }
            out.push((canvas.clone(), frame.delay));
            if frame.dispose == gif::DisposalMethod::Background {
                canvas.fill(0);
            }
        }
        out
    }

    /// Every animated WebP frame as a viewer composes it, with its delay in milliseconds.
    fn play_awebp(file: &[u8]) -> Vec<(Vec<u8>, u32)> {
        let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(file)).unwrap();
        assert_eq!(decoder.dimensions(), (4, 3));
        assert_eq!(decoder.loop_count(), image_webp::LoopCount::Forever);
        (0..decoder.num_frames())
            .map(|_| {
                let mut canvas = vec![0; decoder.output_buffer_size().unwrap()];
                let delay = decoder.read_frame(&mut canvas).unwrap();
                (canvas, delay)
            })
            .collect()
    }

    /// Five frame times: a pixel painted, held for two more, a second pixel added, then the
    /// first erased. The held frames merge into one three times as long; the erased pixel
    /// turns transparent again; every colour is the palette's own. The first and last hold.
    fn frames() -> Vec<Vec<u8>> {
        let a = frame(&[(5, 1)]);
        let b = frame(&[(5, 1), (10, 3)]);
        let c = frame(&[(10, 3)]);
        vec![a.clone(), a.clone(), a, b, c]
    }

    #[test]
    fn an_apng_merges_held_frames_and_keeps_exact_colours() {
        let played = play_apng(&encode(
            Format::Apng,
            Pixels::Indexed(PALETTE.to_vec()),
            &frames(),
        ));
        let distinct = [&frames()[0], &frames()[3], &frames()[4]];
        assert_eq!(played.len(), 3);
        for ((canvas, _), expected) in played.iter().zip(distinct) {
            assert_eq!(canvas, &rgba(expected));
        }
        let delays: Vec<f64> = played.iter().map(|(_, s)| *s).collect();
        assert_eq!(delays, [1.0, 1.0 / 30.0, 5.0]);
    }

    #[test]
    fn a_gif_merges_held_frames_and_clears_what_turns_transparent() {
        let played = play_gif(&encode(
            Format::Gif,
            Pixels::Indexed(PALETTE.to_vec()),
            &frames(),
        ));
        let distinct = [&frames()[0], &frames()[3], &frames()[4]];
        assert_eq!(played.len(), 3);
        for ((canvas, _), expected) in played.iter().zip(distinct) {
            assert_eq!(canvas, &rgba(expected));
        }
        assert_eq!(
            played.iter().map(|(_, d)| *d).collect::<Vec<_>>(),
            [100, 3, 500]
        );
    }

    /// A WebP draws an added pixel over the last frame, replaces the rectangle where one turned
    /// transparent, and keeps a half-transparent colour exact rather than blending it twice.
    #[test]
    fn an_animated_webp_merges_held_frames_and_keeps_exact_colours() {
        let played = play_awebp(&encode(
            Format::Awebp,
            Pixels::Indexed(PALETTE.to_vec()),
            &frames(),
        ));
        let distinct = [&frames()[0], &frames()[3], &frames()[4]].map(|f| rgba(f));
        assert_eq!(
            played,
            [
                (distinct[0].clone(), 1000),
                (distinct[1].clone(), 33),
                (distinct[2].clone(), 5000)
            ]
        );
        let mut half = distinct[0].clone();
        half[4 * 5..4 * 6].copy_from_slice(&[10, 200, 90, 128]);
        let frames = [distinct[0].clone(), half];
        let played = play_awebp(&encode(Format::Awebp, Pixels::Rgba, &frames));
        assert_eq!(played.into_iter().map(|(c, _)| c).collect::<Vec<_>>(), frames);
    }

    /// A still stretch longer than one frame's 16-bit delay holds runs over several frames,
    /// so the animation keeps its running time: 70,000 frame times at 30 fps.
    #[test]
    fn a_long_still_stretch_keeps_its_running_time() {
        let held = vec![frame(&[(5, 1)]); 70_000];
        let apng = play_apng(&encode(Format::Apng, Pixels::Indexed(PALETTE.to_vec()), &held));
        let seconds: f64 = apng.iter().map(|(_, seconds)| seconds).sum();
        assert!((seconds - 70_000.0 / 30.0).abs() < 1e-6, "the APNG runs {seconds} s");
        let gif = play_gif(&encode(Format::Gif, Pixels::Indexed(PALETTE.to_vec()), &held));
        let hundredths: u32 = gif.iter().map(|&(_, delay)| u32::from(delay)).sum();
        assert_eq!(hundredths, 233_333, "the GIF runs 2,333.33 s");
    }

    /// RGBA frames (levels above 0, or over the street map) go through the same path; a GIF
    /// quantizes them, which keeps a handful of colours exact.
    #[test]
    fn rgba_frames_encode_too() {
        let frames: Vec<Vec<u8>> = frames().iter().map(|f| rgba(f)).collect();
        let distinct = [frames[0].clone(), frames[3].clone(), frames[4].clone()];
        let apng = play_apng(&encode(Format::Apng, Pixels::Rgba, &frames));
        assert_eq!(
            apng.into_iter().map(|(c, _)| c).collect::<Vec<_>>(),
            distinct
        );
        let gif = play_gif(&encode(Format::Gif, Pixels::Rgba, &frames));
        assert_eq!(
            gif.into_iter().map(|(c, _)| c).collect::<Vec<_>>(),
            distinct
        );
    }
}
