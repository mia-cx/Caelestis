//! **wpa-card**: a link's preview image. A [`Card`] draws exactly what the player shows for a
//! [`Place`] at a moment in a [`SIZE`] window (the player's camera, levels and shader, on the
//! CPU; see [`draw`]), then lays a [`Band`] naming the place and moment over the art.
//!
//! It does no I/O, so the same code runs natively and in the timelapse's Worker (`wasm`): the
//! caller reads the destination's `manifest.json`, then fetches the byte ranges
//! [`Card::wants`] names from its packs and hands them to [`Card::feed`], round after round
//! (the chunks, then the segments they name), until it wants nothing more; then
//! [`Card::render`] encodes the PNG.

mod band;
mod draw;
mod glyphs;
#[cfg(target_arch = "wasm32")]
mod wasm;

use std::collections::{BTreeMap, BTreeSet};

use anyhow::{Context, ensure};
use serde::Deserialize;
use wpa_codec::Decoder;
use wpa_codec::manifest::TileBounds;
use wpa_codec::pack::{Chunk, ChunkId, Location, decode_chunk};
use wpa_pyramid::{PageId, TILE};
use wpa_view::Place;
use wpa_view::camera::Camera;
use wpa_view::frame::Frame;

pub use band::Band;
use band::Canvas;

/// A card's size in pixels: what link previews show large (Open Graph, X's large summary card).
pub const SIZE: [u32; 2] = [1200, 630];
/// The night theme's `background` (apps/timelapse/DESIGN.md), behind the art and through
/// unpainted canvas: the canvas looks best on it.
const BACKGROUND: [u8; 3] = [0x14, 0x15, 0x18];
/// Ranges in the same pack this close are fetched as one, as the player does.
const GAP: u64 = 64 * 1024;

/// What a card reads of the manifest.
#[derive(Deserialize)]
struct Manifest {
    palette: Vec<[u8; 4]>,
    start_ms: u64,
    end_ms: u64,
    tiles: TileBounds,
    chunks: BTreeMap<String, Location>,
}

/// One page the frame draws.
enum Page {
    /// Waiting for its index chunk.
    Chunk(Location),
    /// Waiting for the parts of the segment holding the moment.
    Parts(Vec<(Location, Option<Vec<u8>>)>),
    /// Its samples at the moment; `None` when it has no history.
    Ready(Option<Box<[u8]>>),
}

/// One preview image under way.
pub struct Card {
    palette: Vec<[u8; 4]>,
    t: u64,
    frame: Frame,
    pages: BTreeMap<PageId, Page>,
}

impl Card {
    /// A card of `place` at `t` (Unix milliseconds), from the destination's `manifest.json`:
    /// without a place, the timelapse's tiles fitted, as the player opens; without `t`, the
    /// newest moment. As in the player, the view keeps within the canvas and `t` within the
    /// timelapse.
    pub fn new(manifest: &[u8], place: Option<Place>, t: Option<u64>) -> anyhow::Result<Self> {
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
        let mut pages = BTreeMap::new();
        for page in frame.grids.iter().flat_map(|grid| grid.pages()) {
            pages.entry(page).or_insert_with(|| match manifest.chunks.get(&ChunkId::of(page).key()) {
                Some(&at) => Page::Chunk(at),
                None => Page::Ready(None),
            });
        }
        Ok(Self {
            palette: manifest.palette,
            t: t.unwrap_or(manifest.end_ms).clamp(manifest.start_ms, manifest.end_ms),
            frame,
            pages,
        })
    }

    /// The moment shown, Unix milliseconds.
    pub fn t(&self) -> u64 {
        self.t
    }

    /// The byte ranges of packs to fetch next, each in one request; none once every page is
    /// in.
    pub fn wants(&self) -> Vec<Location> {
        let wanted: BTreeSet<(u64, u64, u64)> = self
            .pages
            .values()
            .flat_map(|page| match page {
                Page::Chunk(at) => vec![*at],
                Page::Parts(parts) => parts.iter().filter(|(_, got)| got.is_none()).map(|(at, _)| *at).collect(),
                Page::Ready(_) => Vec::new(),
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
                    *page = parts(&chunks[at], *id, self.t);
                }
                Page::Parts(parts) => {
                    for (at, got) in parts.iter_mut().filter(|(_, got)| got.is_none()) {
                        *got = within(at).map(<[u8]>::to_vec);
                    }
                    if parts.iter().all(|(_, got)| got.is_some()) {
                        let segment: Vec<u8> = parts.iter().flat_map(|(_, got)| got.as_deref().unwrap_or_default()).copied().collect();
                        let mut decoder = Decoder::new(&segment, &self.palette).with_context(|| format!("decoding {id:?}"))?;
                        decoder.seek(self.t);
                        *page = Page::Ready(Some(decoder.state().into()));
                    }
                }
                Page::Ready(_) => {}
            }
        }
        Ok(())
    }

    /// The card as a PNG, its art under `band`; every page must be in.
    pub fn render(&self, band: Option<&Band>) -> anyhow::Result<Vec<u8>> {
        ensure!(self.wants().is_empty(), "the card's pages aren't all in");
        let mut rgb = draw::art(&self.frame, &self.palette, BACKGROUND, |page| match self.pages.get(&page) {
            Some(Page::Ready(samples)) => samples.as_deref(),
            _ => None,
        });
        if let Some(band) = band {
            Canvas { rgb: &mut rgb, size: SIZE }.band(band);
        }
        png(&rgb)
    }
}

/// The card shown when a view can't be drawn: the throbber's mark on the background, under
/// `band`.
pub fn fallback(band: &Band) -> anyhow::Result<Vec<u8>> {
    let mut rgb = BACKGROUND.repeat((SIZE[0] * SIZE[1]) as usize);
    let mut canvas = Canvas { rgb: &mut rgb, size: SIZE };
    canvas.centred_mark(12);
    canvas.band(band);
    png(&rgb)
}

/// What `page` waits for once its chunk is in: the segment holding `t`'s parts, or nothing
/// when it has no history. Before its history starts a page reads as its first capture, as
/// the player draws it.
fn parts(chunk: &Chunk, page: PageId, t: u64) -> Page {
    let Some(entry) = chunk.pages.iter().find(|p| p.x == page.x && p.y == page.y) else {
        return Page::Ready(None);
    };
    let n = entry.index().segment_at(t).unwrap_or(0);
    match entry.segments.get(n) {
        Some(segment) => Page::Parts(segment.parts().map(|at| (at, None)).collect()),
        None => Page::Ready(None),
    }
}

/// `rgb`, a [`SIZE`] image, as a PNG.
fn png(rgb: &[u8]) -> anyhow::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, SIZE[0], SIZE[1]);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_compression(png::Compression::Fast);
    encoder.write_header()?.write_image_data(rgb)?;
    Ok(out)
}
