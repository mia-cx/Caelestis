//! Turn a wplace-archive store into a timelapse directory (see [`wpa_codec::manifest`]),
//! incrementally: each [`encode`] carries on from where the last one stopped.

mod batch;
mod overpaint;
mod pyramid;

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Cursor};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, bail, ensure};
use serde::{Deserialize, de::DeserializeOwned};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, TileBounds};
use wpa_codec::trends::{PixelCount, encode_pixel_counts, pixel_counts_path};

use crate::overpaint::DayPixels;
use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_pyramid::{PageId, TILE, TOP};

pub use crate::batch::{Batch, LOCK, read_json, write_json};
pub use crate::pyramid::{Child, History, Key, Leaf, Pyramid, Rect, Written};

const WATCHED: &str = "watched.jsonl";
const TILE_TIMES: &str = ".encode-tile-times.json";
const TILE_PIXELS: usize = (TILE * TILE) as usize;
/// The manifest's activity in quarter hours: 96 counts a day keep the graph under the
/// timeline detailed while the manifest, which the player fetches every minute, stays small.
const BUCKET_MS: u64 = 15 * 60_000;
/// What the PNG decoder may allocate for one tile beyond its pixels: just above a decoded
/// RGBA tile, rather than png's default 64 MiB, which a small chunk can inflate to.
const PNG_LIMIT_BYTES: usize = TILE_PIXELS * 4 + (1 << 20);

/// Wplace's palette in Wplace's own array order, which every timelapse uses, so shards
/// encoded apart write the same index for the same colour. Index 0 is transparent; the rest
/// are opaque. `packages/shared/src/palette.ts` documents where the order comes from (that
/// file puts transparent last, so its index `i` is index `i + 1` here).
pub const PALETTE: [[u8; 4]; 64] = {
    const RGB: [u32; 63] = [
        0x000000, 0x3C3C3C, 0x787878, 0xD2D2D2, 0xFFFFFF, 0x600018, 0xED1C24, 0xFF7F27, 0xF6AA09,
        0xF9DD3B, 0xFFFABC, 0x0EB968, 0x13E67B, 0x87FF5E, 0x0C816E, 0x10AEA6, 0x13E1BE, 0x28509E,
        0x4093E4, 0x60F7F2, 0x6B50F6, 0x99B1FB, 0x780C99, 0xAA38B9, 0xE09FF9, 0xCB007A, 0xEC1F80,
        0xF38DA9, 0x684634, 0x95682A, 0xF8B277, 0xAAAAAA, 0xA50E1E, 0xFA8072, 0xE45C1A, 0xD6B594,
        0x9C8431, 0xC5AD31, 0xE8D45F, 0x4A6B3A, 0x5A944A, 0x84C573, 0x0F799F, 0xBBFAF2, 0x7DC7FF,
        0x4D31B8, 0x4A4284, 0x7A71C4, 0xB5AEF1, 0xDBA463, 0xD18051, 0xFFC5A5, 0x9B5249, 0xD18078,
        0xFAB6A4, 0x7B6352, 0x9C846B, 0x333941, 0x6D758D, 0xB3B9D1, 0x6D643F, 0x948C6B, 0xCDC59E,
    ];
    let mut palette = [[0; 4]; 64];
    let mut i = 0;
    while i < RGB.len() {
        let [_, r, g, b] = RGB[i].to_be_bytes();
        palette[i + 1] = [r, g, b, 255];
        i += 1;
    }
    palette
};

/// What one [`encode`] did.
#[derive(Clone, Copy, Debug)]
pub struct Summary {
    /// Journal revisions read: the captured changes this run encoded.
    pub revisions: usize,
    /// It stopped at its cap on revisions, so the journal may hold more to encode now.
    pub capped: bool,
    /// Pages whose index changed.
    pub pages: usize,
    /// Segment files written.
    pub segments: usize,
}

struct Event {
    tile: TileId,
    at_ms: u64,
    hash: Option<blake3::Hash>,
    /// The tile's first revision: it appears rather than changes, so it isn't activity.
    first: bool,
    /// The revision's place in this run's journal.
    seq: u32,
}

/// Encode the whole journal on the first run, then resume from its last complete line.
/// Appends keep the activity origin fixed and clamp late playback events to each page's last event.
/// The manifest keeps the journal's logical offset (see `wpa_store::journal`), so an encode
/// resumes after the archiver has dropped the lines it consumed; a first encode needs the
/// journal from its start.
///
/// Pages are built bottom-up ([`Pyramid::build`]): each tile's revisions are decoded one at a
/// time into its level-0 page, then each coarser page is reduced from its children's changes
/// over the area each changed, so coarse levels stay exact reductions of level 0. Memory stays
/// bounded by a few pages and the run's list of revisions, whatever the canvas size.
///
/// The timelapse starts when the archive first looked: the earliest `seen_ms` of the first
/// encode. A tile's first capture names when it last changed (`Last-Modified`), often days
/// earlier, but nothing else about the canvas is known before the archive started watching,
/// so every event is placed at the start or later. An event is never later than its capture:
/// a `Last-Modified` after it (a clock off) is taken as the capture time.
///
/// The manifest's end is the latest capture time encoded (or the last event, if later): the
/// timelapse is complete up to there. Above level 0, a tile's first state counts from the
/// start, and a run places nothing at or before the end the last run reached
/// ([`Pyramid::dated`]), so those levels up to the end never change again. A run that reads
/// anything moves the end past the last one's, so its changes above level 0 lie within it.
pub fn encode(store: &Path, out: &Path) -> anyhow::Result<Summary> {
    encode_up_to(store, out, TOP, usize::MAX)
}

/// [`encode`], building the pyramid only up to level `top` and reading at most
/// `max_revisions` journal lines. A shard stops at `wpa_pyramid::SHARD_LEVEL`, since the pages
/// above it straddle shards. A capped run installs what it read and records where it stopped,
/// so the next run carries on from there and a backlog encodes in bounded batches.
pub fn encode_up_to(
    store: &Path,
    out: &Path,
    top: u8,
    max_revisions: usize,
) -> anyhow::Result<Summary> {
    let batch = Batch::open(out)?;
    let mut manifest = read_json::<Manifest>(&out.join(MANIFEST))?.unwrap_or_else(empty_manifest);
    ensure!(
        manifest.format == FORMAT,
        "{} holds a format {} timelapse; delete it and encode again",
        out.display(),
        manifest.format
    );
    // A timelapse encoded with shorter slices of activity keeps its history, summed.
    manifest.activity.rebucket(BUCKET_MS)?;
    let previous_offset = manifest.journal_offset;
    let mut tile_times = if previous_offset == 0 {
        HashMap::<u32, u64>::new()
    } else {
        // A no-op can advance a tile's time without leaving an event in its segment.
        read_json(&out.join(TILE_TIMES))?.context("missing encoder tile times")?
    };

    ensure!(
        manifest.palette == PALETTE,
        "{} was encoded with another palette than Wplace's; delete it and encode again",
        out.display()
    );

    let palette: HashMap<[u8; 4], u8> = (1..)
        .zip(PALETTE[1..].iter().copied())
        .map(|(index, color)| (color, index))
        .collect();
    let mut revisions = Vec::new();
    // Reads to the journal's end as it is now, or to the cap, so a busy archiver can't extend
    // this encode indefinitely.
    let read =
        wpa_store::read_journal_lines(store, previous_offset, max_revisions, |revision, _| {
            ensure!(
                revision.tile < u32::from(CANVAS_TILES).pow(2),
                "tile index {} is outside the canvas",
                revision.tile
            );
            let hash = revision
                .hash
                .as_deref()
                .map(blake3::Hash::from_hex)
                .transpose()?;
            let at_ms = revision
                .modified_ms
                .unwrap_or(revision.seen_ms)
                .min(revision.seen_ms);
            revisions.push((revision.tile, revision.seen_ms, at_ms, hash));
            Ok(())
        })
        .context("reading the revision journal")?;
    manifest.journal_offset = read;
    let capped = revisions.len() == max_revisions;
    let whole = manifest.journal_offset - previous_offset;

    if previous_offset == 0 {
        manifest.start_ms = revisions
            .iter()
            .map(|&(_, seen_ms, ..)| seen_ms)
            .min()
            .unwrap_or(0);
        if let Some(&(tile, ..)) = revisions.first() {
            let tile = TileId::from_index(tile);
            manifest.tiles = TileBounds {
                x: [tile.x; 2],
                y: [tile.y; 2],
            };
        }
    }
    // The levels above 0 are final up to the end the last run reached.
    let floor_ms = match previous_offset {
        0 => 0,
        _ => manifest.end_ms + 1,
    };
    let mut events = Vec::with_capacity(revisions.len());
    for (seq, (tile, seen_ms, revision_ms, hash)) in revisions.into_iter().enumerate() {
        let first = !tile_times.contains_key(&tile);
        let at_ms = tile_times.entry(tile).or_insert(manifest.start_ms);
        *at_ms = (*at_ms).max(revision_ms);
        let tile = TileId::from_index(tile);
        // The levels above 0 place this change at `floor_ms` or later, so the end covers it
        // even when every capture this run read predates the end the last run reached.
        manifest.end_ms = manifest.end_ms.max(*at_ms).max(seen_ms).max(floor_ms);
        extend(&mut manifest.tiles.x, tile.x);
        extend(&mut manifest.tiles.y, tile.y);
        let bucket = usize::try_from(at_ms.saturating_sub(manifest.start_ms) / BUCKET_MS)
            .context("activity bucket exceeds address space")?;
        let counts = &mut manifest.activity.counts;
        if counts.len() <= bucket {
            counts.resize(bucket + 1, 0);
        }
        let seq = u32::try_from(seq).context("too many revisions for one encode")?;
        events.push(Event {
            tile,
            at_ms: *at_ms,
            hash,
            first,
            seq,
        });
    }

    // Each tile's events in journal order, tiles in Morton order, as `Pyramid::build` takes
    // them. A tile's clamped times rise in journal order, so it replays them in order.
    events.sort_by_key(|event| PageId::of_tile(event.tile).morton());
    let pyramid =
        Pyramid::new(batch, 0..=top, previous_offset != 0).dated(manifest.start_ms, floor_ms);
    let tiles = Tiles {
        store,
        palette,
        start_ms: manifest.start_ms,
        empty: vec![0; TILE_PIXELS].into(),
    };
    // Tiles encode in parallel, so they count changed pixels into shared buckets.
    let counts: Vec<AtomicU64> = manifest
        .activity
        .counts
        .iter()
        .map(|&count| AtomicU64::new(count))
        .collect();
    let pixel_counts = Mutex::new(Vec::new());
    pyramid.build(
        &mut events,
        |event| PageId::of_tile(event.tile),
        |pyramid, id, events| tiles.encode(pyramid, id, events, &counts, &pixel_counts),
    )?;
    manifest.activity.counts = counts.into_iter().map(AtomicU64::into_inner).collect();

    let (batch, written) = pyramid.close()?;
    let mut pixel_counts = pixel_counts.into_inner().expect("pixel counts poisoned");
    let latest_day = pixel_counts.iter().map(|count| count.day).max();
    if !pixel_counts.is_empty() {
        pixel_counts.sort_by_key(|count| (count.day, count.tile));
        batch.stage(
            pixel_counts_path(manifest.journal_offset),
            &encode_pixel_counts(&pixel_counts),
        )?;
    }
    manifest.unwatched = unwatched(&store.join(WATCHED), manifest.start_ms, manifest.end_ms)?;
    if whole != 0 {
        batch.stage(TILE_TIMES.into(), &serde_json::to_vec(&tile_times)?)?;
    }
    batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    batch.publish()?;
    if let Some(day) = latest_day {
        overpaint::prune(out, day)?;
    }

    Ok(Summary {
        revisions: events.len(),
        capped,
        pages: written.pages,
        segments: written.segments,
    })
}

/// What encoding a tile's revisions reads.
struct Tiles<'a> {
    store: &'a Path,
    palette: HashMap<[u8; 4], u8>,
    /// The activity origin.
    start_ms: u64,
    /// A tile with no image.
    empty: Box<[u8]>,
}

impl Tiles<'_> {
    /// Push `events`, one tile's in journal order, into its level-0 page `id`, decoding one
    /// image at a time; count the pixels each changes into `counts`, and the tile's pixel
    /// changes and overpaints per day into `pixel_counts`.
    fn encode<'s>(
        &self,
        pyramid: &Pyramid<'_>,
        id: PageId,
        events: &[Event],
        counts: &[AtomicU64],
        pixel_counts: &Mutex<Vec<PixelCount>>,
    ) -> anyhow::Result<Child<'s>> {
        let mut leaf = pyramid.leaf(id)?;
        let mut day = DayPixels::new(TileId::new(id.x, id.y).index());
        let mut counted = Vec::new();
        // The last image decoded: a tile often comes back to the same one.
        let mut decoded: Option<(blake3::Hash, Box<[u8]>)> = None;
        for &Event {
            tile,
            at_ms,
            hash,
            first,
            seq,
        } in events
        {
            if let Some(hash) = hash
                && decoded.as_ref().is_none_or(|(last, _)| *last != hash)
            {
                let hex = hash.to_hex();
                let path = self
                    .store
                    .join("objects")
                    .join(&hex[..2])
                    .join(hex.as_str());
                let pixels = decode_tile(&path, &self.palette).with_context(|| {
                    format!(
                        "decoding tile {},{} from {}",
                        tile.x,
                        tile.y,
                        path.display()
                    )
                })?;
                decoded = Some((hash, pixels));
            }
            let pixels = match (hash, &decoded) {
                (Some(_), Some((_, pixels))) => pixels,
                _ => &self.empty,
            };

            if !first {
                let old = leaf.state().unwrap_or(&self.empty);
                day.count(pyramid.batch(), at_ms, old, pixels, &mut counted)?;
            }
            let differ = leaf.push(pyramid, at_ms, seq, pixels)?;
            if !first {
                let bucket = (at_ms.saturating_sub(self.start_ms) / BUCKET_MS) as usize;
                counts[bucket].fetch_add(differ, Ordering::Relaxed);
            }
        }
        day.finish(pyramid.batch(), &mut counted)?;
        pixel_counts
            .lock()
            .expect("pixel counts poisoned")
            .extend(counted);
        leaf.finish(pyramid)
    }
}

fn empty_manifest() -> Manifest {
    Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: 0,
        end_ms: 0,
        tiles: TileBounds {
            x: [0; 2],
            y: [0; 2],
        },
        activity: Activity {
            bucket_ms: BUCKET_MS,
            counts: Vec::new(),
        },
        unwatched: Vec::new(),
        journal_offset: 0,
        source: None,
    }
}

fn extend(bounds: &mut [u16; 2], value: u16) {
    bounds[0] = bounds[0].min(value);
    bounds[1] = bounds[1].max(value);
}

/// A tile's pixels, decoded: the channel bytes, the bytes per pixel, and how to read one
/// pixel's bytes as RGBA.
type Pixels = (Vec<u8>, usize, fn(&[u8]) -> [u8; 4]);

/// A stored tile's pixels as [`PALETTE`] indices: any fully transparent pixel is 0, and an
/// opaque one must be a palette colour exactly. The object is the PNG the server sent.
fn decode_tile(path: &Path, palette: &HashMap<[u8; 4], u8>) -> anyhow::Result<Box<[u8]>> {
    let (pixels, channels, rgba) = decode_png(&fs::read(path)?)?;
    let mut indices = Vec::with_capacity(TILE_PIXELS);
    let (mut last, mut index) = (PALETTE[0], 0);
    for pixel in pixels.chunks_exact(channels) {
        let color = rgba(pixel);
        if color != last {
            index = match (color, palette.get(&color)) {
                ([.., 0], _) => 0,
                (_, Some(&index)) => index,
                ([r, g, b, a], None) => {
                    bail!("rgba({r}, {g}, {b}, {a}) isn't a colour on Wplace's palette")
                }
            };
            last = color;
        }
        indices.push(index);
    }
    Ok(indices.into_boxed_slice())
}

fn decode_png(bytes: &[u8]) -> anyhow::Result<Pixels> {
    let limits = png::Limits {
        bytes: PNG_LIMIT_BYTES,
    };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(bytes), limits);
    // Only the pixels matter; colour profiles and text are compressed chunks left unread.
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info()?;
    ensure!(
        reader.info().size() == (TILE, TILE),
        "expected a {TILE}×{TILE} tile"
    );
    let mut pixels = vec![
        0;
        reader
            .output_buffer_size()
            .context("PNG buffer is too large")?
    ];
    let frame = reader.next_frame(&mut pixels)?;
    ensure!(
        (frame.width, frame.height) == (TILE, TILE) && frame.bit_depth == png::BitDepth::Eight,
        "expected a {TILE}×{TILE} tile with 8-bit channels"
    );
    let rgba: fn(&[u8]) -> [u8; 4] = match frame.color_type {
        png::ColorType::Rgba => |p| [p[0], p[1], p[2], p[3]],
        png::ColorType::Rgb => |p| [p[0], p[1], p[2], 255],
        png::ColorType::GrayscaleAlpha => |p| [p[0], p[0], p[0], p[1]],
        png::ColorType::Grayscale => |p| [p[0], p[0], p[0], 255],
        png::ColorType::Indexed => bail!("PNG palette didn't expand"),
    };
    pixels.truncate(frame.buffer_size());
    Ok((pixels, frame.color_type.samples(), rgba))
}

#[derive(Deserialize)]
struct WatchedSpan {
    from_ms: u64,
    to_ms: u64,
}

fn unwatched(path: &Path, start_ms: u64, end_ms: u64) -> anyhow::Result<Vec<[u64; 2]>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
    };
    let mut spans = BTreeMap::<u64, u64>::new();
    for_each_line(BufReader::new(file), |WatchedSpan { from_ms, to_ms }| {
        let end = spans.entry(from_ms).or_insert(from_ms);
        *end = (*end).max(to_ms);
        Ok(())
    })
    .with_context(|| format!("reading {}", path.display()))?;
    let mut gaps = Vec::new();
    let mut previous_end = None;
    for (from, to) in spans {
        if let Some(end) = previous_end {
            let gap = [start_ms.max(end), end_ms.min(from)];
            if gap[0] < gap[1] {
                gaps.push(gap);
            }
        }
        previous_end = Some(previous_end.map_or(to, |end| to.max(end)));
    }
    Ok(gaps)
}

/// Leave a torn final line for the next invocation and return the bytes consumed.
fn for_each_line<T: DeserializeOwned>(
    mut reader: impl BufRead,
    mut accept: impl FnMut(T) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let mut line = Vec::new();
    let mut whole = 0;
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if line.last() != Some(&b'\n') {
            return Ok(whole);
        }
        let at = || format!("line at relative byte {whole}");
        let record = serde_json::from_slice(&line).with_context(at)?;
        accept(record).with_context(at)?;
        whole += read as u64;
    }
}
