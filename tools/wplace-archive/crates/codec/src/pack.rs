//! The published timelapse, format 4: a destination in a bucket holds immutable *packs*, each
//! small enough for the CDN in front of the bucket to cache, and one manifest naming where everything is in them. `docs/format-4.md` describes
//! the layout for readers; this module holds its types.
//!
//! A destination (a bucket folder: the root, or a prefix such as `eralyon/`) holds:
//!
//! - `packs/<n>.pack`: the bytes of segments, trend files and index chunks, back to back. A
//!   pack is written once and never changed, and once a manifest names its number, the number
//!   never names other bytes.
//! - `manifest.json`: a [`PackedManifest`]. It names the [`Location`] of every index chunk's
//!   current version, so a reader fetches the manifest, then the chunks it needs, then the
//!   segments they name, each by a byte range of a pack.
//!
//! An index chunk ([`Chunk`]) lists, for each page with history among [`CHUNK`]×[`CHUNK`]
//! pages of one level ([`ChunkId`]), its segments' times and locations. A segment may lie in
//! several places ([`PackedSegment`]): the upload that first sends it writes its keyframe and
//! events so far, and uploads between refills add only new events. Trend files are grouped
//! by period into [`TrendChunk`]s. Chunks are zstd-compressed JSON.
//!
//! Inside a pack, pages come in [`page_order`]: coarsest level first, then Morton order, which sorts by
//! chunk and then by page within it, so the pages of a viewport sit in a few contiguous runs.
//! A page's segments follow each other by number, and a segment's parts in one pack lie
//! together, in order.

use std::collections::BTreeMap;
use std::ops::Range;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use wpa_pyramid::PageId;

use crate::manifest::{Manifest, PageIndex};

/// The published format: packs and a manifest naming their chunks.
pub const FORMAT: u8 = 4;
/// Pages along each side of an index chunk. A power of two, so Morton order sorts by chunk.
pub const CHUNK: u16 = 64;
/// The bits of a page's Morton index below its chunk's.
const CHUNK_BITS: u32 = 2 * CHUNK.trailing_zeros();
/// Where packs live in a destination.
pub const PACKS: &str = "packs";
/// zstd level for chunks: they are small and written once per upload.
#[cfg(feature = "write")]
const CHUNK_LEVEL: i32 = 19;

/// A pack's key in its destination.
pub fn pack_key(pack: u64) -> String {
    format!("{PACKS}/{pack}.pack")
}

/// Where some bytes are: `len` bytes from `offset` in pack `pack`. Written `[pack, offset,
/// len]`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(from = "[u64; 3]", into = "[u64; 3]")]
pub struct Location {
    pub pack: u64,
    pub offset: u64,
    pub len: u64,
}

impl Location {
    /// The byte range in its pack.
    pub fn range(self) -> Range<u64> {
        self.offset..self.offset + self.len
    }
}

impl From<[u64; 3]> for Location {
    fn from([pack, offset, len]: [u64; 3]) -> Self {
        Self { pack, offset, len }
    }
}

impl From<Location> for [u64; 3] {
    fn from(at: Location) -> Self {
        [at.pack, at.offset, at.len]
    }
}

/// The [`CHUNK`]×[`CHUNK`] pages of one level that share an index chunk. A level with fewer
/// pages per side than that is one chunk.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ChunkId {
    pub level: u8,
    pub x: u16,
    pub y: u16,
}

impl ChunkId {
    /// The chunk holding `page`.
    pub fn of(page: PageId) -> Self {
        Self {
            level: page.level,
            x: page.x / CHUNK,
            y: page.y / CHUNK,
        }
    }

    /// Its key in [`PackedManifest::chunks`]: `<level>/<y>/<x>`, as a page's path.
    pub fn key(self) -> String {
        format!("{}/{}/{}", self.level, self.y, self.x)
    }

    /// The chunk a [`key`](Self::key) names.
    pub fn parse(key: &str) -> Option<Self> {
        let mut parts = key.split('/').map(str::parse::<u16>);
        let (Some(Ok(level)), Some(Ok(y)), Some(Ok(x)), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return None;
        };
        Some(Self {
            level: u8::try_from(level).ok()?,
            x,
            y,
        })
    }

    /// Where the chunk falls in pack order.
    pub fn order(self) -> (u8, u32) {
        let first = PageId {
            level: self.level,
            x: self.x * CHUNK,
            y: self.y * CHUNK,
        };
        (!self.level, first.morton() >> CHUNK_BITS)
    }
}

/// Where `page` falls in pack order: coarsest first, then by Morton index, which orders chunks
/// first ([`ChunkId::order`]) and pages within each.
pub fn page_order(page: PageId) -> (u8, u32) {
    (!page.level, page.morton())
}

/// A destination's manifest: the timelapse's [`Manifest`] (with `format` [`FORMAT`]), and
/// where its chunks and packs are.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackedManifest {
    #[serde(flatten)]
    pub timelapse: Manifest,
    /// The manifest's number, from the sequence pack numbers come from too: greater than the
    /// last manifest's, and no less than any pack it names.
    pub upload: u64,
    /// The packs this manifest reads from.
    pub packs: Vec<Pack>,
    /// Packs earlier manifests read from, kept for readers still holding one.
    #[serde(default)]
    pub retired: Vec<Retired>,
    /// Each index chunk with pages, by [`ChunkId::key`].
    pub chunks: BTreeMap<String, Location>,
    /// Each trend period's [`TrendChunk`], by `<grain>/<period>`.
    #[serde(default)]
    pub trends: BTreeMap<String, Location>,
    /// `trends/index.json`, the trend dataset's index.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trend_index: Option<Location>,
}

impl PackedManifest {
    /// Where `page`'s chunk is, if it has one.
    pub fn chunk(&self, page: PageId) -> Option<Location> {
        self.chunks.get(&ChunkId::of(page).key()).copied()
    }
}

/// A pack a manifest reads from: its size, and how many of its bytes the manifest still
/// names. The rest are garbage, superseded by later packs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pack {
    pub pack: u64,
    pub size: u64,
    pub live: u64,
}

/// A pack the manifest of upload `upload` stopped reading from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Retired {
    pub pack: u64,
    pub upload: u64,
}

/// One index chunk: each of its pages with history, in [`page_order`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Chunk {
    pub pages: Vec<ChunkPage>,
}

/// A page of a [`Chunk`] and its segments, oldest first.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChunkPage {
    pub x: u16,
    pub y: u16,
    /// Optional keyframe-only segment at the last published event, outside the timeline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest: Option<Location>,
    pub segments: Vec<PackedSegment>,
}

impl ChunkPage {
    /// The page's index, as a directory's `index.json` holds it.
    pub fn index(&self) -> PageIndex {
        PageIndex {
            segments: self
                .segments
                .iter()
                .map(|s| [s.start_ms, s.end_ms])
                .collect(),
        }
    }
}

/// A segment's keyframe time, last event time, and where its bytes are: `at`, then each of
/// `frames`. Joined in that order they are the segment (`wpa_codec`'s module docs): `at` holds
/// its header, keyframe and first events, and each of `frames` one or more zstd frames of the
/// events after. Written `[start_ms, end_ms, pack, offset, len]`, then `pack, offset, len`
/// again for each of `frames`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<u64>", into = "Vec<u64>")]
pub struct PackedSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub at: Location,
    pub frames: Vec<Location>,
}

impl PackedSegment {
    /// Where its bytes are, in order.
    pub fn parts(&self) -> impl Iterator<Item = Location> + '_ {
        std::iter::once(self.at).chain(self.frames.iter().copied())
    }
}

impl TryFrom<Vec<u64>> for PackedSegment {
    type Error = String;

    fn try_from(numbers: Vec<u64>) -> Result<Self, String> {
        let [start_ms, end_ms, rest @ ..] = &numbers[..] else {
            return Err(format!("a segment is at least 5 numbers, not {numbers:?}"));
        };
        let (parts, []) = rest.as_chunks::<3>() else {
            return Err(format!(
                "a segment's locations are 3 numbers each: {numbers:?}"
            ));
        };
        let mut parts = parts.iter().map(|&part| Location::from(part));
        let at = parts.next().ok_or("a segment has a location")?;
        Ok(Self {
            start_ms: *start_ms,
            end_ms: *end_ms,
            at,
            frames: parts.collect(),
        })
    }
}

impl From<PackedSegment> for Vec<u64> {
    fn from(s: PackedSegment) -> Self {
        let parts = s.parts().flat_map(<[u64; 3]>::from);
        [s.start_ms, s.end_ms].into_iter().chain(parts).collect()
    }
}

/// One trend period's files, by path under its `trends/<grain>/<period>/`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrendChunk {
    pub files: BTreeMap<String, Location>,
}

/// A chunk's bytes: zstd-compressed JSON.
#[cfg(feature = "write")]
pub fn encode_chunk<T: Serialize>(chunk: &T) -> anyhow::Result<Vec<u8>> {
    Ok(zstd::bulk::compress(
        &serde_json::to_vec(chunk)?,
        CHUNK_LEVEL,
    )?)
}

/// A chunk from its bytes.
pub fn decode_chunk<T: DeserializeOwned>(bytes: &[u8]) -> anyhow::Result<T> {
    let mut json = Vec::new();
    std::io::Read::read_to_end(
        &mut ruzstd::decoding::StreamingDecoder::new(bytes)?,
        &mut json,
    )?;
    Ok(serde_json::from_slice(&json)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Morton order keeps a chunk's pages together, so a pack holds each chunk's pages in
    /// one run.
    #[test]
    fn pack_order_sorts_by_chunk_then_page() {
        let mut pages: Vec<PageId> = (0..130)
            .flat_map(|y| (0..130).map(move |x| PageId::new(0, x, y)))
            .collect();
        pages.push(PageId::new(1, 0, 0));
        pages.sort_by_key(|page| page_order(*page));
        let chunks: Vec<ChunkId> = pages.iter().map(|page| ChunkId::of(*page)).collect();
        let mut runs = chunks.clone();
        runs.dedup();
        assert_eq!(runs.len(), 3 * 3 + 1, "each chunk is one run");
        assert!(runs.is_sorted_by_key(|chunk| chunk.order()));
        assert_eq!(
            runs.first(),
            Some(&ChunkId {
                level: 1,
                x: 0,
                y: 0
            })
        );
        let chunk = ChunkId::of(PageId::new(3, 200, 70));
        assert_eq!(ChunkId::parse(&chunk.key()), Some(chunk));
        assert_eq!(ChunkId::parse("3/1"), None);
    }

    /// A segment in one place is written as five numbers, as before segments had frames, and
    /// each frame adds three; anything else is refused.
    #[test]
    fn a_chunk_round_trips_compactly() {
        // Segment `n` has `n` frames.
        let segment = |n: u64| PackedSegment {
            start_ms: 1_780_272_000_000 + n * 3_600_000,
            end_ms: 1_780_272_000_000 + n * 3_600_000 + 1_000,
            at: Location {
                pack: 7,
                offset: n * 100_000,
                len: 99_000,
            },
            frames: (0..n)
                .map(|f| Location {
                    pack: 8 + f,
                    offset: n * 700,
                    len: 650,
                })
                .collect(),
        };
        let page: ChunkPage = serde_json::from_str(
            r#"{"x":1,"y":2,"segments":[[5,9,7,0,99000],[9,12,7,99000,40,8,0,6]]}"#,
        )
        .unwrap();
        assert_eq!(page.segments[0].frames, []);
        assert_eq!(
            page.segments[1].parts().collect::<Vec<_>>(),
            [Location::from([7, 99_000, 40]), Location::from([8, 0, 6])]
        );
        for bad in ["[5,9,7,0]", "[5,9,7,0,99000,8]", "[5,9]"] {
            assert!(serde_json::from_str::<PackedSegment>(bad).is_err(), "{bad}");
        }
        let chunk = Chunk {
            pages: (0..4096)
                .map(|i| ChunkPage {
                    x: i % 64,
                    y: i / 64,
                    latest: None,
                    segments: (0..3).map(segment).collect(),
                })
                .collect(),
        };
        let bytes = encode_chunk(&chunk).unwrap();
        assert_eq!(decode_chunk::<Chunk>(&bytes).unwrap(), chunk);
        assert!(bytes.len() < 4096 * 3 * 8, "{} bytes", bytes.len());
        let json = serde_json::to_string(&chunk.pages[1]).unwrap();
        assert!(
            json.contains("[1780272000000,1780272001000,7,0,99000]"),
            "{json}"
        );
        assert!(
            json.contains("[1780275600000,1780275601000,7,100000,99000,8,700,650]"),
            "{json}"
        );
    }
}
