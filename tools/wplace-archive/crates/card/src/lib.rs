//! **wpa-card**: a link's preview image. A [`Card`] draws the player's view for a
//! [`Place`] in a [`SIZE`] window (the player's camera, levels and shader, on the CPU; see
//! [`draw`]), at a moment as a lossless WebP still, or over a span of time as a looping
//! lossless WebP animation. Optional street tiles show beneath unpainted canvas.
//!
//! Like the player, a card plays a chain of timelapses as one timeline, oldest first
//! ([`wpa_view::chain`]): the archive's own, and before it the older history built from
//! someone else's snapshots. Each moment shows the timelapse the chain plays then.
//!
//! It does no I/O, so the same code runs natively and in the timelapse's Worker (`wasm`): the
//! caller reads each destination's `manifest.json`, then fetches the byte ranges
//! [`Card::wants`] names from their packs and hands them to [`Card::feed`], round after round
//! (the chunks, then the segments they name), until it wants nothing more; then
//! [`Card::render`] encodes the image.
//!
//! An animation decodes each page once, at its first frame (and again only where a page's
//! next segment starts within the span); later frames replay events onto it and repaint only
//! the blocks of pixels whose samples changed. Frames that change nothing lengthen the one
//! before.
//!
//! An animation over its [`Limits`] in bytes is drawn again at half the size, as a half as large
//! window would show the same view. One still too large, or whose segments the Worker has no
//! memory for, gives way to a still of the span's end.

mod credit;
mod draw;
mod street;
#[cfg(target_arch = "wasm32")]
mod wasm;
mod webp;

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use anyhow::{Context, ensure};
use serde::Deserialize;
use wpa_codec::Decoder;
use wpa_codec::manifest::{Manifest, PageIndex};
use wpa_codec::pack::{Chunk, ChunkId, Location, decode_chunk};
use wpa_pyramid::{PAGE_SAMPLES, PageId, TILE, sample_bytes};
use wpa_view::Place;
use wpa_view::camera::Camera;
use wpa_view::chain;
use wpa_view::flash;
use wpa_view::frame::Frame;

use draw::{Art, Blocks, Flashes, Look};

/// Draw the shared zoom in a full HD player viewport.
pub const SIZE: [u32; 2] = [1920, 1080];
/// The file includes the source strip below the viewport.
const IMAGE_SIZE: [u32; 2] = [SIZE[0], SIZE[1] + credit::CREDIT_HEIGHT];
/// Leave the rest of the Worker's 128 MiB for compressed segments, events, WebP and JS.
const PAGE_BUDGET: usize = 40 << 20;
/// An animation's frames per second of playback, at most.
pub const FPS: f64 = 12.0;
/// The most frames an animation steps through: 30 seconds at [`FPS`], the longest playback a
/// link gets by default; a longer one holds each frame longer.
pub const MAX_FRAMES: usize = 360;
/// How many times smaller than [`SIZE`] an animation that takes too many bytes is drawn.
const SMALLER: u32 = 2;
/// The `background` of each [`Theme`] (apps/museum/DESIGN.md), behind the art and through
/// unpainted canvas.
const BACKGROUND: Themed<[u8; 3]> = Themed { day: [0xe6, 0xe7, 0xea], night: [0x14, 0x15, 0x18] };
/// Ranges in the same pack this close are fetched as one, as the player does.
const GAP: u64 = 64 * 1024;

/// The most an animation may take.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// The encoded file's bytes.
    pub file: usize,
    /// Its compressed segments' bytes together. The Worker holds them all, beside the pages
    /// decoded from them. A smaller animation's weigh about as much, as each of its pages covers
    /// more of the canvas.
    pub segments: u64,
}

impl Default for Limits {
    /// Each an eighth of the Worker's 128 MiB. X gets a separate still.
    fn default() -> Self {
        Self { file: 16 << 20, segments: 16 << 20 }
    }
}

/// The theme a card's background, streets and credits are drawn in. The art is the same in both.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Theme {
    Day,
    #[default]
    Night,
}

/// A value for each [`Theme`].
#[derive(Clone, Copy)]
pub(crate) struct Themed<T> {
    pub day: T,
    pub night: T,
}

impl<T: Copy> Themed<T> {
    pub fn of(&self, theme: Theme) -> T {
        match theme {
            Theme::Day => self.day,
            Theme::Night => self.night,
        }
    }
}

/// When a card shows the view: Unix milliseconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shown {
    /// One moment; the newest without one.
    At(Option<u64>),
    /// `start` to `end` played at `speed` archive milliseconds a second, looping.
    Span { start: u64, end: u64, speed: f64 },
}

/// Bytes a card wants: `at` in the packs of the chain's timelapse number `source`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Want {
    pub source: usize,
    pub at: Location,
}

/// Where a destination's index chunks are, from its manifest.
#[derive(Deserialize)]
struct Chunks {
    chunks: BTreeMap<String, Location>,
}

/// A segment a page needs.
enum Segment {
    /// Waiting for its parts.
    Parts(Vec<(Location, Option<Vec<u8>>)>),
    Bytes(Vec<u8>),
}

/// One page the frame draws, of one timelapse.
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
    /// The chain, oldest first, and where each timelapse's index chunks are.
    manifests: Vec<Manifest>,
    chunks: Vec<BTreeMap<String, Location>>,
    /// The view at [`SIZE`], and how many times smaller `frame` draws it.
    camera: Camera,
    shrink: u32,
    frame: Frame,
    theme: Theme,
    /// Whether an animation flashes what changes.
    flash: bool,
    limits: Limits,
    street: Option<street::Street>,
    /// Each frame's moment, and how long each lasts in milliseconds (an animation's).
    times: Vec<u64>,
    frame_ms: f64,
    /// The pages each timelapse needs, by its place in the chain.
    pages: BTreeMap<(usize, PageId), Page>,
}

impl Card {
    /// A card of `place` when `shown`, from the `manifest.json` of each timelapse of the chain,
    /// oldest first: without a place, the chain's tiles fitted, as the player opens. As in the
    /// player, the view keeps within the canvas and times within the chain; a span that keeps
    /// nothing of itself there is a still of where it lands.
    pub fn new(manifests: &[&[u8]], place: Option<Place>, shown: Shown) -> anyhow::Result<Self> {
        ensure!(!manifests.is_empty(), "a card plays at least one timelapse");
        let mut chunks = Vec::new();
        let mut parsed = Vec::new();
        for bytes in manifests {
            parsed.push(serde_json::from_slice::<Manifest>(bytes).context("reading a manifest")?);
            chunks.push(serde_json::from_slice::<Chunks>(bytes).context("reading a manifest's chunks")?.chunks);
        }
        let chain: Vec<&Manifest> = parsed.iter().collect();
        let size = SIZE.map(f64::from);
        let camera = match place {
            Some(place) => place.camera(1.0).clamped(size),
            // The player's `fit_tiles`.
            None => {
                let edge = |tile: u16| f64::from(u32::from(tile) * TILE);
                let tiles = chain::tiles(&chain);
                Camera::fit([edge(tiles.x[0]), edge(tiles.y[0])], [edge(tiles.x[1] + 1), edge(tiles.y[1] + 1)], size)
            }
        };
        let [first, last] = chain::bounds(&chain);
        let clamp = |t: u64| t.clamp(first, last);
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
            Shown::At(t) => (vec![clamp(t.unwrap_or(last))], 0.0),
        };
        let mut card = Self {
            manifests: parsed,
            chunks,
            camera,
            shrink: 1,
            frame: Frame::new(&camera, size),
            theme: Theme::default(),
            flash: false,
            limits: Limits::default(),
            street: None,
            times,
            frame_ms,
            pages: BTreeMap::new(),
        };
        card.lay_out(1);
        Ok(card)
    }

    /// Draw the view `shrink` times smaller than [`SIZE`]: every page it shows is to fetch.
    fn lay_out(&mut self, shrink: u32) {
        self.shrink = shrink;
        let camera = Camera { zoom: self.camera.zoom / f64::from(shrink), ..self.camera };
        self.frame = Frame::new(&camera, SIZE.map(|side| f64::from(side / shrink)));
        // A wide view can hold over 100 MiB of decoded pages alone. Keep the camera
        // and viewport fixed, but sample one level if blending both would exceed budget.
        if let [fine, coarse] = &self.frame.grids[..] {
            let bytes = |grid: &wpa_view::frame::Grid| grid.cells() * PAGE_SAMPLES * sample_bytes(grid.level);
            if bytes(fine) + bytes(coarse) > PAGE_BUDGET {
                let keep_fine = self.frame.lod.fract() <= 0.5 && bytes(fine) <= PAGE_BUDGET;
                self.frame.grids.remove(usize::from(keep_fine));
            }
        }
        let chain = self.chain();
        let playing: BTreeSet<usize> = self.times.iter().map(|&t| chain::playing(&chain, t)).collect();
        let mut pages = BTreeMap::new();
        for source in playing {
            for page in self.frame.grids.iter().flat_map(|grid| grid.pages()) {
                pages.entry((source, page)).or_insert_with(|| match self.chunks[source].get(&ChunkId::of(page).key()) {
                    Some(&at) => Page::Chunk(at),
                    None => Page::Empty,
                });
            }
        }
        self.pages = pages;
    }

    /// Show just the span's end, at full size.
    fn end_still(&mut self) {
        self.times.drain(..self.times.len() - 1);
        self.lay_out(1);
    }

    /// The card in `theme` rather than at night. Call it before adding street tiles.
    pub fn with_theme(self, theme: Theme) -> Self {
        Self { theme, ..self }
    }

    /// The card with what changes in its animation flashing white, as the player flashes it. A
    /// long span's frames outlast a flash, which would hold its white, so that one plays without.
    pub fn with_flash(self, flash: bool) -> Self {
        Self { flash: flash && self.frame_ms < flash::FADE * 1000.0, ..self }
    }

    /// The card within `limits` rather than the Worker's.
    pub fn with_limits(self, limits: Limits) -> Self {
        Self { limits, ..self }
    }

    /// The first frame's moment, Unix milliseconds: a still's only one.
    pub fn t(&self) -> u64 {
        self.times[0]
    }

    /// How many frames the card steps through, before frames that change nothing merge.
    pub fn frames(&self) -> usize {
        self.times.len()
    }

    /// Add one OpenFreeMap tile behind the artwork. Its top left and side are in pixels of the
    /// card at [`SIZE`], whatever size it ends up drawn at.
    pub fn street_tile(&mut self, data: &[u8], x: f64, y: f64, side: f64) -> anyhow::Result<()> {
        let street = self.street.get_or_insert_with(|| {
            let world = f64::from(wpa_pyramid::CANVAS) * self.camera.zoom;
            street::Street::new((world / 512.0).log2(), self.theme)
        });
        street.tile(data, x, y, side)
    }

    fn chain(&self) -> Vec<&Manifest> {
        self.manifests.iter().collect()
    }

    /// The byte ranges to fetch next, each in one request; none once every page is in.
    pub fn wants(&self) -> Vec<Want> {
        let wanted: BTreeSet<(usize, u64, u64, u64)> = self
            .pages
            .iter()
            .flat_map(|(&(source, _), page)| {
                let ats = match page {
                    Page::Chunk(at) => vec![*at],
                    Page::History(_, segments) => segments
                        .values()
                        .flat_map(|segment| match segment {
                            Segment::Parts(parts) => parts.iter().filter(|(_, got)| got.is_none()).map(|(at, _)| *at).collect(),
                            Segment::Bytes(_) => Vec::new(),
                        })
                        .collect(),
                    Page::Empty => Vec::new(),
                };
                ats.into_iter().map(move |at| (source, at.pack, at.offset, at.len))
            })
            .collect();
        let mut runs: Vec<Want> = Vec::new();
        for (source, pack, offset, len) in wanted {
            match runs.last_mut() {
                Some(run) if run.source == source && run.at.pack == pack && offset <= run.at.offset + run.at.len + GAP => {
                    run.at.len = run.at.len.max(offset + len - run.at.offset);
                }
                _ => runs.push(Want { source, at: Location { pack, offset, len } }),
            }
        }
        runs
    }

    /// Take the bytes of pack `pack` of timelapse `source` from `offset`: every wanted range
    /// they hold.
    pub fn feed(&mut self, source: usize, pack: u64, offset: u64, bytes: &[u8]) -> anyhow::Result<()> {
        let within = |at: &Location| {
            let from = at.offset.checked_sub(offset)? as usize;
            (at.pack == pack && from + at.len as usize <= bytes.len()).then(|| &bytes[from..from + at.len as usize])
        };
        let chain = self.chain();
        // The moments each timelapse plays.
        let times: Vec<u64> = self.times.iter().copied().filter(|&t| chain::playing(&chain, t) == source).collect();
        let mut chunks = BTreeMap::new();
        for (&(_, id), page) in self.pages.range_mut((source, PageId::new(0, 0, 0))..).take_while(|((s, _), _)| *s == source) {
            match page {
                Page::Chunk(at) => {
                    let Some(chunk_bytes) = within(at) else { continue };
                    if !chunks.contains_key(at) {
                        let chunk: Chunk = decode_chunk(chunk_bytes).with_context(|| format!("reading the chunk of {id:?}"))?;
                        chunks.insert(*at, chunk);
                    }
                    *page = history(&chunks[at], id, &times);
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
        // The last chunk says what the segments weigh, before any is fetched.
        let indexed = !chunks.is_empty() && !self.pages.values().any(|page| matches!(page, Page::Chunk(_)));
        if indexed && self.times.len() > 1 && self.segment_bytes() > self.limits.segments {
            self.end_still();
        }
        Ok(())
    }

    /// What the segments still to fetch weigh.
    fn segment_bytes(&self) -> u64 {
        let segments = self.pages.values().filter_map(|page| if let Page::History(_, segments) = page { Some(segments) } else { None });
        let parts = segments.flat_map(BTreeMap::values).filter_map(|segment| if let Segment::Parts(parts) = segment { Some(parts) } else { None });
        parts.flatten().map(|(at, _)| at.len).sum()
    }

    /// The card as a WebP file: a still for one moment, else a looping animation, unless
    /// nothing in view changes (a still). Every page must be in. Rendering lets go of each
    /// segment's bytes once decoded.
    ///
    /// `None` when the animation would take more than its [`Limits`] allow: the card is now a smaller
    /// one, or after that a still of the span's end, and wants its pages before the next call.
    pub fn render(&mut self) -> anyhow::Result<Option<Vec<u8>>> {
        ensure!(self.wants().is_empty(), "the card's pages aren't all in");
        let background = BACKGROUND.of(self.theme);
        let looks: Vec<Look> = self.manifests.iter().map(|m| Look::new(&m.palette, background)).collect();
        let size = IMAGE_SIZE.map(|side| side / self.shrink);
        let mut art = vec![0; (size[0] * size[1] * 3) as usize];
        // The map paints only the rows above it, so this survives every repaint.
        credit::draw(&mut art, self.street.is_some(), self.theme, self.shrink);
        let street = self.street.as_ref().map(|street| street.shrunk(self.shrink));
        let mut playing = Playing::default();
        self.advance(&mut playing, self.times[0])?;
        self.paint(&looks, street.as_ref(), &playing, None, &mut art);
        let frames = self.times.len();
        if frames == 1 {
            drop(playing);
            return webp::still(&art, size).map(Some);
        }
        let mut animation = webp::Animation::new(size, self.limits.file);
        if !animation.push(&art, 0)? {
            self.give_way();
            return Ok(None);
        }
        let mut changed = false;
        // Flashing, it runs on until the last flash has faded, so it ends on the art itself.
        let fade = if self.flash { (flash::FADE * 1000.0 / self.frame_ms).ceil() as usize } else { 0 };
        // Flashing everything can take twice the bytes. Past this what changes no longer flashes,
        // leaving the rest of the span room. A smaller animation is there to fit, so it stops
        // sooner.
        let most_flashed = self.limits.file / 2 / self.shrink as usize;
        for k in 1..frames + fade {
            playing.now = k as f64 * self.frame_ms;
            playing.flashing = self.flash && animation.len() < most_flashed;
            let runs = self.advance(&mut playing, self.times[k.min(frames - 1)])?;
            if !self.paint(&looks, street.as_ref(), &playing, runs.as_deref(), &mut art) || art == animation.canvas {
                continue;
            }
            changed = true;
            // Round absolute times so the loop never accumulates rounding drift.
            if !animation.push(&art, (k as f64 * self.frame_ms).round() as u32)? {
                self.give_way();
                return Ok(None);
            }
        }
        if !changed {
            drop(animation);
            drop(playing);
            return webp::still(&art, size).map(Some);
        }
        Ok(Some(animation.finish(((frames + fade) as f64 * self.frame_ms).round() as u32)))
    }

    /// The animation takes too many bytes: draw it smaller, or if it was, the span's end.
    fn give_way(&mut self) {
        if self.shrink == 1 { self.lay_out(SMALLER) } else { self.end_still() }
    }

    /// Move every page to `t`, in the timelapse the chain plays then: a segment's decoder seeks
    /// within it, and a page entering a new segment decodes it, letting go of its bytes. Returns
    /// the sample runs that
    /// changed in each page, or `None` when the chain moved on to another timelapse, which
    /// changes everything.
    fn advance(&mut self, playing: &mut Playing, t: u64) -> anyhow::Result<Option<Runs>> {
        let source = chain::playing(&self.chain(), t);
        let switched = playing.source != Some(source);
        if switched {
            *playing = Playing { source: Some(source), now: playing.now, flashing: playing.flashing, ..Default::default() };
        }
        let palette = &self.manifests[source].palette;
        let mut runs = Vec::new();
        // Every flash is repainted as it fades, and once more when it has.
        for (&id, flashes) in &mut playing.flashes {
            runs.extend(flashes.fade(playing.now).into_iter().map(|run| (id, run)));
        }
        for (&(_, id), page) in self.pages.range_mut((source, PageId::new(0, 0, 0))..).take_while(|((s, _), _)| *s == source) {
            let Page::History(index, segments) = page else { continue };
            let Some(n) = index.segment_at(t) else { continue };
            match playing.decoders.get_mut(&id) {
                Some((current, decoder)) if *current == n => {
                    let bytes = sample_bytes(id.level) as u32;
                    let ranges = if playing.flashing {
                        let (ranges, samples) = flash::seek(decoder, t);
                        playing.flash(id, samples);
                        ranges
                    } else {
                        decoder.seek(t)
                    };
                    runs.extend(ranges.into_iter().map(|r| (id, r.start / bytes..r.end / bytes)));
                }
                _ => {
                    // Moments only move on, so a page never returns to a segment it left.
                    let Some(Segment::Bytes(segment)) = segments.remove(&n) else {
                        unreachable!("every frame's segment is in")
                    };
                    let mut decoder = Decoder::new(&segment, palette).with_context(|| format!("decoding {id:?}"))?;
                    decoder.seek(t);
                    if playing.flashing && let Some((_, left)) = playing.decoders.get(&id) {
                        let samples = flash::between(left.state(), decoder.state(), sample_bytes(id.level));
                        playing.flash(id, samples);
                    }
                    playing.decoders.insert(id, (n, decoder));
                    runs.push((id, 0..PAGE_SAMPLES as u32));
                }
            }
        }
        Ok((!switched).then_some(runs))
    }

    /// Repaint into `art` the pixels that read samples in `runs` (all of them for `None`).
    /// Returns whether anything was repainted.
    fn paint(&self, looks: &[Look], street: Option<&street::Street>, playing: &Playing, runs: Option<&[(PageId, Range<u32>)]>, art: &mut [u8]) -> bool {
        let look = &looks[playing.source.unwrap_or(0)];
        let frame_art = Art::new(look, &self.frame, street, &playing.flashes, |id| playing.decoders.get(&id).map(|(_, decoder)| decoder.state()));
        let mut blocks = Blocks::new(self.frame.size.map(|side| side as u32), runs.is_none());
        for (id, samples) in runs.unwrap_or_default() {
            frame_art.touch(*id, samples.clone(), &mut blocks);
        }
        if !blocks.any() {
            return false;
        }
        frame_art.paint(&blocks, art);
        true
    }
}

/// `rgb`, rows of `width` pixels, `shrink` times smaller: each pixel the mean of those it covers.
fn shrunk(rgb: &[u8], width: u32, shrink: u32) -> Vec<u8> {
    let (row, side) = (width as usize * 3, shrink as usize);
    let mut out = Vec::with_capacity(rgb.len() / (side * side));
    for rows in rgb.chunks_exact(row * side) {
        for x in (0..row).step_by(3 * side) {
            for channel in 0..3 {
                let covered = (0..side * side).map(|i| u32::from(rows[i / side * row + x + i % side * 3 + channel]));
                out.push((covered.sum::<u32>() / (shrink * shrink)) as u8);
            }
        }
    }
    out
}

/// Runs of samples that changed, by page.
type Runs = Vec<(PageId, Range<u32>)>;

/// The timelapse of the chain playing, and each of its pages' decoder with the number of the
/// segment it plays.
#[derive(Default)]
struct Playing {
    source: Option<usize>,
    decoders: BTreeMap<PageId, (usize, Decoder)>,
    /// How far into the animation it is, in milliseconds, and what still flashes then.
    now: f64,
    flashes: BTreeMap<PageId, Flashes>,
    /// Whether what changes next flashes.
    flashing: bool,
}

impl Playing {
    /// `samples` of `page`, in order, changed just now.
    fn flash(&mut self, page: PageId, samples: Vec<u32>) {
        if !samples.is_empty() {
            self.flashes.entry(page).or_default().add(samples, self.now);
        }
    }
}

/// What `page` waits for once its chunk is in: the segments holding the frames' `times`, or
/// nothing when it has no history during the requested span.
fn history(chunk: &Chunk, page: PageId, times: &[u64]) -> Page {
    let Some(entry) = chunk.pages.iter().find(|p| p.x == page.x && p.y == page.y) else {
        return Page::Empty;
    };
    let index = entry.index();
    let segments: BTreeMap<usize, Segment> = times
        .iter()
        .filter_map(|&t| index.segment_at(t))
        .filter_map(|n| Some((n, Segment::Parts(entry.segments.get(n)?.parts().map(|at| (at, None)).collect()))))
        .collect();
    if segments.is_empty() { Page::Empty } else { Page::History(index, segments) }
}
