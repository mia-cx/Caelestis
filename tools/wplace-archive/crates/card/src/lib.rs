//! **wpa-card**: a link's preview image. A [`Card`] draws exactly what the player shows for a
//! [`Place`] in a [`SIZE`] window (the player's camera, levels and shader, on the CPU; see
//! [`draw`]), at a moment as a lossless WebP still, or over a span of time as a looping
//! lossless WebP animation, and lays a [`Band`] naming the place and moment over the art.
//!
//! It does no I/O, so the same code runs natively and in the timelapse's Worker (`wasm`): the
//! caller reads the destination's `manifest.json`, then fetches the byte ranges
//! [`Card::wants`] names from its packs and hands them to [`Card::feed`], round after round
//! (the chunks, then the segments they name), until it wants nothing more; then
//! [`Card::render`] encodes the image.
//!
//! An animation decodes each page once, at its first frame (and again only where a page's
//! next segment starts within the span); later frames replay events onto it and repaint only
//! the blocks of pixels whose samples changed. Frames that change nothing lengthen the one
//! before.

mod band;
mod draw;
mod glyphs;
#[cfg(target_arch = "wasm32")]
mod wasm;
mod webp;

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use anyhow::{Context, ensure};
use serde::Deserialize;
use wpa_codec::Decoder;
use wpa_codec::manifest::{PageIndex, TileBounds};
use wpa_codec::pack::{Chunk, ChunkId, Location, decode_chunk};
use wpa_pyramid::{PAGE_SAMPLES, PageId, TILE, sample_bytes};
use wpa_view::Place;
use wpa_view::camera::Camera;
use wpa_view::frame::Frame;

pub use band::Band;
use band::Canvas;
use draw::{Art, Blocks, Look};

/// A card's size in pixels: what link previews show large (Open Graph, X's large summary card).
pub const SIZE: [u32; 2] = [1200, 630];
/// An animation's frames per second of playback, at most.
pub const FPS: f64 = 12.0;
/// The most frames an animation steps through: 30 seconds at [`FPS`], the longest playback a
/// link gets by default; a longer one holds each frame longer.
pub const MAX_FRAMES: usize = 360;
/// The most bytes an animation takes, X's limit on a card's image
/// (<https://developer.x.com/en/docs/x-for-websites/cards/overview/summary-card-with-large-image>);
/// past it a card is a still of its span's end.
pub const MAX_BYTES: usize = 5 << 20;
/// The night theme's `background` (apps/timelapse/DESIGN.md), behind the art and through
/// unpainted canvas: the canvas looks best on it.
const BACKGROUND: [u8; 3] = [0x14, 0x15, 0x18];
/// Ranges in the same pack this close are fetched as one, as the player does.
const GAP: u64 = 64 * 1024;

/// When a card shows the view: Unix milliseconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shown {
    /// One moment; the newest without one.
    At(Option<u64>),
    /// `start` to `end` played at `speed` archive milliseconds a second, looping.
    Span { start: u64, end: u64, speed: f64 },
}

/// What a card reads of the manifest.
#[derive(Deserialize)]
struct Manifest {
    palette: Vec<[u8; 4]>,
    start_ms: u64,
    end_ms: u64,
    tiles: TileBounds,
    chunks: BTreeMap<String, Location>,
}

/// A segment a page needs.
enum Segment {
    /// Waiting for its parts.
    Parts(Vec<(Location, Option<Vec<u8>>)>),
    Bytes(Vec<u8>),
}

/// One page the frame draws.
enum Page {
    /// Waiting for its index chunk.
    Chunk(Location),
    /// Its index and the segments holding the frames' moments, by number.
    History(PageIndex, BTreeMap<usize, Segment>),
    /// No history: transparent throughout.
    Empty,
}

/// One preview image under way.
pub struct Card {
    palette: Vec<[u8; 4]>,
    frame: Frame,
    /// Each frame's moment, and how long each lasts in milliseconds (an animation's).
    times: Vec<u64>,
    frame_ms: f64,
    pages: BTreeMap<PageId, Page>,
}

impl Card {
    /// A card of `place` when `shown`, from the destination's `manifest.json`: without a place,
    /// the timelapse's tiles fitted, as the player opens. As in the player, the view keeps
    /// within the canvas and times within the timelapse; a span that keeps nothing of itself
    /// there is a still of where it lands.
    pub fn new(manifest: &[u8], place: Option<Place>, shown: Shown) -> anyhow::Result<Self> {
        let manifest: Manifest = serde_json::from_slice(manifest).context("reading the manifest")?;
        let size = SIZE.map(f64::from);
        let camera = match place {
            Some(place) => place.camera(1.0).clamped(size),
            // The player's `fit_tiles`.
            None => {
                let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
                let tiles = manifest.tiles;
                Camera::fit([edge(tiles.x[0]), edge(tiles.y[0])], [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)], size)
            }
        };
        let frame = Frame::new(&camera, size);
        let clamp = |t: u64| t.clamp(manifest.start_ms, manifest.end_ms);
        let (times, frame_ms) = match shown {
            Shown::Span { start, end, speed } if clamp(start) < clamp(end) && speed > 0.0 => {
                let (start, end) = (clamp(start), clamp(end));
                let playback_ms = (end - start) as f64 / speed * 1000.0;
                let frames = ((playback_ms / 1000.0 * FPS).round() as usize + 1).clamp(2, MAX_FRAMES);
                let step = (end - start) as f64 / (frames - 1) as f64;
                let times = (0..frames).map(|k| start + (k as f64 * step).round() as u64).collect();
                (times, playback_ms / (frames - 1) as f64)
            }
            Shown::Span { start, .. } => (vec![clamp(start)], 0.0),
            Shown::At(t) => (vec![clamp(t.unwrap_or(manifest.end_ms))], 0.0),
        };
        let mut pages = BTreeMap::new();
        for page in frame.grids.iter().flat_map(|grid| grid.pages()) {
            pages.entry(page).or_insert_with(|| match manifest.chunks.get(&ChunkId::of(page).key()) {
                Some(&at) => Page::Chunk(at),
                None => Page::Empty,
            });
        }
        Ok(Self { palette: manifest.palette, frame, times, frame_ms, pages })
    }

    /// The first frame's moment, Unix milliseconds: a still's only one.
    pub fn t(&self) -> u64 {
        self.times[0]
    }

    /// How many frames the card steps through, before frames that change nothing merge.
    pub fn frames(&self) -> usize {
        self.times.len()
    }

    /// The byte ranges of packs to fetch next, each in one request; none once every page is
    /// in.
    pub fn wants(&self) -> Vec<Location> {
        let wanted: BTreeSet<(u64, u64, u64)> = self
            .pages
            .values()
            .flat_map(|page| match page {
                Page::Chunk(at) => vec![*at],
                Page::History(_, segments) => segments
                    .values()
                    .flat_map(|segment| match segment {
                        Segment::Parts(parts) => parts.iter().filter(|(_, got)| got.is_none()).map(|(at, _)| *at).collect(),
                        Segment::Bytes(_) => Vec::new(),
                    })
                    .collect(),
                Page::Empty => Vec::new(),
            })
            .map(|at| (at.pack, at.offset, at.len))
            .collect();
        let mut runs: Vec<Location> = Vec::new();
        for (pack, offset, len) in wanted {
            match runs.last_mut() {
                Some(run) if run.pack == pack && offset <= run.offset + run.len + GAP => {
                    run.len = run.len.max(offset + len - run.offset);
                }
                _ => runs.push(Location { pack, offset, len }),
            }
        }
        runs
    }

    /// Take the bytes of pack `pack` from `offset`: every wanted range they hold.
    pub fn feed(&mut self, pack: u64, offset: u64, bytes: &[u8]) -> anyhow::Result<()> {
        let within = |at: &Location| {
            let from = at.offset.checked_sub(offset)? as usize;
            (at.pack == pack && from + at.len as usize <= bytes.len()).then(|| &bytes[from..from + at.len as usize])
        };
        let mut chunks = BTreeMap::new();
        for (id, page) in &mut self.pages {
            match page {
                Page::Chunk(at) => {
                    let Some(chunk_bytes) = within(at) else { continue };
                    if !chunks.contains_key(at) {
                        let chunk: Chunk = decode_chunk(chunk_bytes).with_context(|| format!("reading the chunk of {id:?}"))?;
                        chunks.insert(*at, chunk);
                    }
                    *page = history(&chunks[at], *id, &self.times);
                }
                Page::History(_, segments) => {
                    for segment in segments.values_mut() {
                        let Segment::Parts(parts) = segment else { continue };
                        for (at, got) in parts.iter_mut().filter(|(_, got)| got.is_none()) {
                            *got = within(at).map(<[u8]>::to_vec);
                        }
                        if parts.iter().all(|(_, got)| got.is_some()) {
                            *segment = Segment::Bytes(parts.iter_mut().flat_map(|(_, got)| got.take().unwrap_or_default()).collect());
                        }
                    }
                }
                Page::Empty => {}
            }
        }
        Ok(())
    }

    /// The card as a WebP file, its art under `band`: a still for one moment, else a looping
    /// animation, unless nothing in view changes (a still), or the animation would take more
    /// than [`MAX_BYTES`] (a still of the span's end). Every page must be in.
    pub fn render(&self, band: Option<&Band>) -> anyhow::Result<Vec<u8>> {
        ensure!(self.wants().is_empty(), "the card's pages aren't all in");
        let look = Look::new(&self.palette, BACKGROUND);
        let pixels = (SIZE[0] * SIZE[1] * 3) as usize;
        let (mut art, mut shown) = (vec![0; pixels], vec![0; pixels]);
        let mut decoders = Decoders::new();
        self.advance(&mut decoders, self.times[0])?;
        self.compose(&look, &decoders, None, &mut art, &mut shown, band);
        let frames = self.times.len();
        if frames == 1 {
            return webp::still(&shown, SIZE);
        }
        let mut animation = webp::Animation::new(SIZE);
        // The frame on screen, not yet written: where it changed, and when it ends, in
        // milliseconds from the start. Ends are rounded only when written, so durations never
        // drift.
        let mut pending = ([0, 0, SIZE[0], SIZE[1]], self.frame_ms);
        let mut previous = shown.clone();
        let (mut written_ms, mut first_bytes, mut written) = (0, None, 0usize);
        for (k, &t) in self.times.iter().enumerate().skip(1) {
            let runs = self.advance(&mut decoders, t)?;
            let until = (k + 1) as f64 * self.frame_ms;
            let painted = self.compose(&look, &decoders, Some(&runs), &mut art, &mut shown, band);
            let Some(rect) = painted.then(|| changed(&previous, &shown)).flatten() else {
                pending.1 = until;
                continue;
            };
            let end = pending.1.round() as u32;
            animation.push(&previous, pending.0, end - written_ms)?;
            (written_ms, written) = (end, written + 1);
            // Busy views at coarse levels change nearly every pixel every frame, which lossless
            // frames can't make small: once an eighth of the loop is in, stop if the frames so
            // far, carried on at the same rate, would pass the cap.
            let first = *first_bytes.get_or_insert(animation.len());
            let projected = first + (animation.len() - first) * (frames - 1) / k;
            if animation.len() > MAX_BYTES || (k >= frames / 8 && projected > MAX_BYTES) {
                return self.end_still(&look, &mut decoders, &mut art, &mut shown, band);
            }
            pending = (rect, until);
            previous.clone_from(&shown);
        }
        // A span where nothing in view changed is a still.
        if written == 0 {
            return webp::still(&previous, SIZE);
        }
        animation.push(&previous, pending.0, (frames as f64 * self.frame_ms).round() as u32 - written_ms)?;
        if animation.len() > MAX_BYTES {
            return self.end_still(&look, &mut decoders, &mut art, &mut shown, band);
        }
        Ok(animation.finish())
    }

    /// Move every page to `t`: a segment's decoder seeks within it, and a page entering a new
    /// segment decodes it. Returns the sample runs that changed in each page.
    fn advance(&self, decoders: &mut Decoders, t: u64) -> anyhow::Result<Vec<(PageId, Range<u32>)>> {
        let mut runs = Vec::new();
        for (&id, page) in &self.pages {
            let Page::History(index, segments) = page else { continue };
            let n = index.segment_at(t).unwrap_or(0);
            match decoders.get_mut(&id) {
                Some((current, decoder)) if *current == n => {
                    let bytes = sample_bytes(id.level) as u32;
                    runs.extend(decoder.seek(t).into_iter().map(|r| (id, r.start / bytes..r.end / bytes)));
                }
                _ => {
                    let Some(Segment::Bytes(segment)) = segments.get(&n) else {
                        unreachable!("every frame's segment is in")
                    };
                    let mut decoder = Decoder::new(segment, &self.palette).with_context(|| format!("decoding {id:?}"))?;
                    decoder.seek(t);
                    decoders.insert(id, (n, decoder));
                    runs.push((id, 0..PAGE_SAMPLES as u32));
                }
            }
        }
        Ok(runs)
    }

    /// Repaint into `art` the pixels that read samples in `runs` (all of them for `None`), and
    /// lay `band` over a copy in `shown`. Returns whether anything was repainted.
    fn compose(
        &self,
        look: &Look,
        decoders: &Decoders,
        runs: Option<&[(PageId, Range<u32>)]>,
        art: &mut [u8],
        shown: &mut [u8],
        band: Option<&Band>,
    ) -> bool {
        let frame_art = Art::new(look, &self.frame, |id| decoders.get(&id).map(|(_, decoder)| decoder.state()));
        let mut blocks = Blocks::new(SIZE, runs.is_none());
        for (id, samples) in runs.unwrap_or_default() {
            frame_art.touch(*id, samples.clone(), &mut blocks);
        }
        if !blocks.any() {
            return false;
        }
        frame_art.paint(&blocks, art);
        shown.copy_from_slice(art);
        if let Some(band) = band {
            Canvas { rgb: shown, size: SIZE }.band(band);
        }
        true
    }

    /// A still of the span's last moment.
    fn end_still(&self, look: &Look, decoders: &mut Decoders, art: &mut [u8], shown: &mut [u8], band: Option<&Band>) -> anyhow::Result<Vec<u8>> {
        self.advance(decoders, self.times[self.times.len() - 1])?;
        self.compose(look, decoders, None, art, shown, band);
        webp::still(shown, SIZE)
    }
}

/// Each page's decoder, and the number of the segment it plays.
type Decoders = BTreeMap<PageId, (usize, Decoder)>;

/// The rectangle `[x, y, width, height]` where `b` differs from `a` (RGB rows of a [`SIZE`]
/// image), its corner moved to even coordinates as an animation's frames need; `None` where
/// nothing does.
fn changed(a: &[u8], b: &[u8]) -> Option<[u32; 4]> {
    let row = (SIZE[0] * 3) as usize;
    let rows: Vec<usize> = (0..SIZE[1] as usize).filter(|&y| a[y * row..(y + 1) * row] != b[y * row..(y + 1) * row]).collect();
    let (&top, &bottom) = (rows.first()?, rows.last()?);
    let column_differs = |x: usize| (top..=bottom).any(|y| a[y * row + x * 3..y * row + x * 3 + 3] != b[y * row + x * 3..y * row + x * 3 + 3]);
    let left = (0..SIZE[0] as usize).find(|&x| column_differs(x))?;
    let right = (0..SIZE[0] as usize).rev().find(|&x| column_differs(x))?;
    let [x, y] = [left as u32 & !1, top as u32 & !1];
    Some([x, y, right as u32 + 1 - x, bottom as u32 + 1 - y])
}

/// What `page` waits for once its chunk is in: the segments holding the frames' `times`, or
/// nothing when it has no history. Before its history starts a page reads as its first
/// capture, as the player draws it.
fn history(chunk: &Chunk, page: PageId, times: &[u64]) -> Page {
    let Some(entry) = chunk.pages.iter().find(|p| p.x == page.x && p.y == page.y) else {
        return Page::Empty;
    };
    let index = entry.index();
    let segments: BTreeMap<usize, Segment> = times
        .iter()
        .map(|&t| index.segment_at(t).unwrap_or(0))
        .filter_map(|n| Some((n, Segment::Parts(entry.segments.get(n)?.parts().map(|at| (at, None)).collect()))))
        .collect();
    if segments.is_empty() { Page::Empty } else { Page::History(index, segments) }
}

/// The card shown when a view can't be drawn: the throbber's mark on the background, under
/// `band`, as a lossless WebP still.
pub fn fallback(band: &Band) -> anyhow::Result<Vec<u8>> {
    let mut rgb = BACKGROUND.repeat((SIZE[0] * SIZE[1]) as usize);
    let mut canvas = Canvas { rgb: &mut rgb, size: SIZE };
    canvas.centred_mark(12);
    canvas.band(band);
    webp::still(&rgb, SIZE)
}
