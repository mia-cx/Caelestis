//! Turn a wplace-archive store into a timelapse directory (see [`wpa_codec::manifest`]),
//! incrementally: each [`encode`] carries on from where the last one stopped.

mod batch;

use std::collections::{BTreeMap, HashMap, btree_map::Entry as PageEntry, hash_map::Entry};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;

use anyhow::{Context, bail, ensure};
use serde::{Deserialize, de::DeserializeOwned};
use wpa_codec::SegmentWriter;
use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_pyramid::{PAGE, PAGE_SAMPLES, PageId, Reducer, TILE, TOP, sample_bytes};
use wpa_store::Revision;

use crate::batch::{Batch, read_json};

const JOURNAL: &str = "revisions.jsonl";
const WATCHED: &str = "watched.jsonl";
const TILE_TIMES: &str = ".encode-tile-times.json";
const TILE_PIXELS: usize = (TILE * TILE) as usize;
const BUCKET_MS: u64 = 60_000;

/// Wplace's palette in Wplace's own array order, which every timelapse uses, so shards
/// encoded apart write the same index for the same colour. Index 0 is transparent; the rest
/// are opaque. `packages/shared/src/palette.ts` documents where the order comes from (that
/// file puts transparent last, so its index `i` is index `i + 1` here).
pub const PALETTE: [[u8; 4]; 64] = {
    const RGB: [u32; 63] = [
        0x000000, 0x3C3C3C, 0x787878, 0xD2D2D2, 0xFFFFFF, 0x600018, 0xED1C24, 0xFF7F27,
        0xF6AA09, 0xF9DD3B, 0xFFFABC, 0x0EB968, 0x13E67B, 0x87FF5E, 0x0C816E, 0x10AEA6,
        0x13E1BE, 0x28509E, 0x4093E4, 0x60F7F2, 0x6B50F6, 0x99B1FB, 0x780C99, 0xAA38B9,
        0xE09FF9, 0xCB007A, 0xEC1F80, 0xF38DA9, 0x684634, 0x95682A, 0xF8B277, 0xAAAAAA,
        0xA50E1E, 0xFA8072, 0xE45C1A, 0xD6B594, 0x9C8431, 0xC5AD31, 0xE8D45F, 0x4A6B3A,
        0x5A944A, 0x84C573, 0x0F799F, 0xBBFAF2, 0x7DC7FF, 0x4D31B8, 0x4A4284, 0x7A71C4,
        0xB5AEF1, 0xDBA463, 0xD18051, 0xFFC5A5, 0x9B5249, 0xD18078, 0xFAB6A4, 0x7B6352,
        0x9C846B, 0x333941, 0x6D758D, 0xB3B9D1, 0x6D643F, 0x948C6B, 0xCDC59E,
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
}

/// Encode the whole journal on the first run, then resume from its last complete line.
/// A v1 region has around 150 pages, so every page this run reads or writes stays in memory.
/// Appends keep the activity origin fixed and clamp late playback events to each page's last event.
///
/// A tile event writes its level-0 page, then recomputes, in each ancestor, the samples over
/// what changed one level down, so coarse levels stay exact reductions of level 0.
///
/// The timelapse starts when the archive first looked: the earliest `seen_ms` of the first
/// encode. A tile's first capture names when it last changed (`Last-Modified`), often days
/// earlier, but nothing else about the canvas is known before the archive started watching,
/// so every event is placed at the start or later.
pub fn encode(store: &Path, out: &Path) -> anyhow::Result<Summary> {
    encode_up_to(store, out, TOP)
}

/// [`encode`], building the pyramid only up to level `top`. A shard stops at
/// `wpa_pyramid::SHARD_LEVEL`, since the pages above it straddle shards.
pub fn encode_up_to(store: &Path, out: &Path, top: u8) -> anyhow::Result<Summary> {
    let mut batch = Batch::open(out)?;
    let mut manifest = read_json::<Manifest>(&out.join(MANIFEST))?.unwrap_or_else(empty_manifest);
    ensure!(
        manifest.format == FORMAT,
        "{} holds a format {} timelapse; delete it and encode again",
        out.display(),
        manifest.format
    );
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
    let mut blobs = HashMap::new();
    let mut revisions = Vec::new();
    let journal = store.join(JOURNAL);
    let mut file =
        File::open(&journal).with_context(|| format!("opening {}", journal.display()))?;
    let len = file.metadata()?.len();
    ensure!(
        previous_offset <= len,
        "{} is shorter than the saved journal offset",
        journal.display()
    );
    file.seek(SeekFrom::Start(previous_offset))?;
    // Take a snapshot of the length so a busy archiver can't extend this encode indefinitely.
    let whole = for_each_line(
        BufReader::new(file.take(len - previous_offset)),
        |revision: Revision| {
            ensure!(
                revision.tile < u32::from(CANVAS_TILES).pow(2),
                "tile index {} is outside the canvas",
                revision.tile
            );
            let hash = revision.hash.as_deref().map(blake3::Hash::from_hex).transpose()?;
            if let Some(hash) = hash
                && let Entry::Vacant(slot) = blobs.entry(hash)
            {
                let hex = hash.to_hex();
                let path = store.join("objects").join(&hex[..2]).join(hex.as_str());
                let pixels = decode_tile(&path, &palette).with_context(|| {
                    let tile = TileId::from_index(revision.tile);
                    format!("decoding tile {},{} from {}", tile.x, tile.y, path.display())
                })?;
                slot.insert(pixels);
            }
            revisions.push((revision, hash));
            Ok(())
        },
    )
    .with_context(|| format!("reading {} from byte {previous_offset}", journal.display()))?;
    manifest.journal_offset += whole;

    if previous_offset == 0 {
        manifest.start_ms = revisions.iter().map(|(r, _)| r.seen_ms).min().unwrap_or(0);
    }
    let mut events: Vec<Event> = revisions
        .into_iter()
        .map(|(revision, hash)| {
            let first = !tile_times.contains_key(&revision.tile);
            let at_ms = tile_times.entry(revision.tile).or_insert(manifest.start_ms);
            *at_ms = (*at_ms).max(revision.modified_ms.unwrap_or(revision.seen_ms));
            Event { tile: TileId::from_index(revision.tile), at_ms: *at_ms, hash, first }
        })
        .collect();

    // Preserve journal order at equal times so a tile's clamped events still replay in order.
    events.sort_by_key(|event| event.at_ms);
    let reducer = Reducer::new(&manifest.palette);
    let mut pages = Pages {
        out,
        append: previous_offset != 0,
        loaded: BTreeMap::new(),
    };
    let mut segments = 0;
    let empty_tile = vec![0; TILE_PIXELS];
    let empty_page = vec![0; PAGE_SAMPLES * sample_bytes(1)];
    let mut state = empty_page.clone();
    for (i, event) in events.iter().enumerate() {
        let Event { tile, at_ms, hash, first } = *event;
        if i == 0 && previous_offset == 0 {
            manifest.tiles = TileBounds {
                x: [tile.x; 2],
                y: [tile.y; 2],
            };
        }
        manifest.end_ms = manifest.end_ms.max(at_ms);
        extend(&mut manifest.tiles.x, tile.x);
        extend(&mut manifest.tiles.y, tile.y);

        let pixels = hash
            .as_ref()
            .map_or(empty_tile.as_slice(), |hash| &blobs[hash]);
        let activity_bucket = (at_ms.saturating_sub(manifest.start_ms)) / BUCKET_MS;
        let bucket =
            usize::try_from(activity_bucket).context("activity bucket exceeds address space")?;
        let counts = &mut manifest.activity.counts;
        if counts.len() <= bucket {
            counts.resize(bucket + 1, 0);
        }

        let mut child = PageId::of_tile(tile);
        let page = pages.get(child)?;
        let old = page.state().unwrap_or(&empty_tile);
        if !first {
            counts[bucket] += old.iter().zip(pixels).filter(|(a, b)| a != b).count() as u64;
        }
        let mut dirty = changed_rect(old, pixels);
        segments += page.push(at_ms, pixels, &mut batch)?;

        let parent = |child: PageId| child.parent().filter(|parent| parent.level <= top);
        while let (Some(parent), Some((columns, rows))) = (parent(child), dirty.take()) {
            state.copy_from_slice(pages.get(parent)?.state().unwrap_or(&empty_page));
            let samples = pages.get(child)?.state();
            dirty = Some(reducer.reduce(child, samples, columns, rows, &mut state));
            segments += pages.get(parent)?.push(at_ms, &state, &mut batch)?;
            child = parent;
        }
    }

    let mut changed = 0;
    for page in pages.loaded.values_mut().filter(|page| page.dirty) {
        segments += page.close(&mut batch)?;
        batch.stage(index_path(page.id), &serde_json::to_vec(&page.index)?)?;
        changed += 1;
    }
    manifest.unwatched = unwatched(&store.join(WATCHED), manifest.start_ms, manifest.end_ms)?;
    if whole != 0 {
        batch.stage(TILE_TIMES.into(), &serde_json::to_vec(&tile_times)?)?;
    }
    batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    batch.publish()?;

    Ok(Summary {
        revisions: events.len(),
        pages: changed,
        segments,
    })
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
    }
}

fn extend(bounds: &mut [u16; 2], value: u16) {
    bounds[0] = bounds[0].min(value);
    bounds[1] = bounds[1].max(value);
}

/// The smallest rectangle of a level-0 page, as column and row ranges, holding every sample
/// where `old` and `new` differ. `None` when they are equal.
fn changed_rect(old: &[u8], new: &[u8]) -> Option<(Range<u32>, Range<u32>)> {
    let width = PAGE as usize;
    let mut rect: Option<(Range<u32>, Range<u32>)> = None;
    for (j, (a, b)) in old.chunks(width).zip(new.chunks(width)).enumerate() {
        let differs = |(x, y): (&u8, &u8)| x != y;
        let Some(first) = a.iter().zip(b).position(differs) else {
            continue;
        };
        let last = a.iter().zip(b).rposition(differs).expect("the row differs");
        let (first, end, j) = (first as u32, last as u32 + 1, j as u32);
        rect = Some(match rect {
            None => (first..end, j..j + 1),
            Some((columns, rows)) => (
                columns.start.min(first)..columns.end.max(end),
                rows.start..j + 1,
            ),
        });
    }
    rect
}

/// Every page this run reads or writes, loaded on first use.
struct Pages<'a> {
    out: &'a Path,
    append: bool,
    loaded: BTreeMap<PageId, Page>,
}

impl Pages<'_> {
    fn get(&mut self, id: PageId) -> anyhow::Result<&mut Page> {
        Ok(match self.loaded.entry(id) {
            PageEntry::Occupied(slot) => slot.into_mut(),
            PageEntry::Vacant(slot) => slot.insert(Page::load(self.out, id, self.append)?),
        })
    }
}

struct Page {
    id: PageId,
    index: PageIndex,
    open: Option<SegmentWriter>,
    dirty: bool,
}

impl Page {
    fn load(out: &Path, id: PageId, append: bool) -> anyhow::Result<Self> {
        let mut page = Self {
            id,
            index: PageIndex::default(),
            open: None,
            dirty: false,
        };
        if append && let Some(mut index) = read_json::<PageIndex>(&out.join(index_path(id)))? {
            if index.segments.pop().is_some() {
                let path = out.join(segment_path(id, index.segments.len()));
                let load = || SegmentWriter::resume(&fs::read(&path)?);
                page.open = Some(load().with_context(|| format!("resuming {}", path.display()))?);
            }
            page.index = index;
        }
        Ok(page)
    }

    /// The page's current samples; `None` while it has no history.
    fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(SegmentWriter::state)
    }

    fn push(&mut self, at_ms: u64, state: &[u8], batch: &mut Batch<'_>) -> anyhow::Result<usize> {
        let mut written = 0;
        let mut at_ms = at_ms;
        if let Some(writer) = &mut self.open {
            if !writer.is_full() {
                self.dirty |= writer.push(at_ms, state);
                return Ok(0);
            }
            if writer.state() == state {
                return Ok(0);
            }
            // Match SegmentWriter::push when a late event arrives after an earlier append.
            at_ms = at_ms.max(writer.end_ms());
            written = self.close(batch)?;
        }
        self.open = Some(SegmentWriter::new(at_ms, state));
        self.dirty = true;
        Ok(written)
    }

    fn close(&mut self, batch: &mut Batch<'_>) -> anyhow::Result<usize> {
        let writer = self.open.take().expect("only an open segment can close");
        let written = usize::from(self.dirty);
        if self.dirty {
            batch.stage(
                segment_path(self.id, self.index.segments.len()),
                &writer.encode(),
            )?;
        }
        self.index
            .segments
            .push([writer.start_ms(), writer.end_ms()]);
        Ok(written)
    }
}

/// A tile's pixels as [`PALETTE`] indices: any fully transparent pixel is 0, and an opaque
/// one must be a palette colour exactly.
fn decode_tile(path: &Path, palette: &HashMap<[u8; 4], u8>) -> anyhow::Result<Box<[u8]>> {
    let mut decoder = png::Decoder::new(BufReader::new(File::open(path)?));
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
    let mut indices = Vec::with_capacity(TILE_PIXELS);
    let (mut last, mut index) = (PALETTE[0], 0);
    for pixel in pixels[..frame.buffer_size()].chunks_exact(frame.color_type.samples()) {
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
