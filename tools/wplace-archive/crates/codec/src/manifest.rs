//! The timelapse directory's index files (format 3), shared by the encoder that writes them,
//! the uploader that packs them, and the player that plays a directory for development. A
//! bucket holds the timelapse as packs instead (format 4, [`pack`](crate::pack)), whose
//! manifest carries this [`Manifest`] and whose chunks carry each page's [`PageIndex`].
//!
//! A timelapse directory holds:
//!
//! - `manifest.json`: a [`Manifest`].
//! - `pages/<level>/<y>/<x>/index.json`: a [`PageIndex`] for each page with history.
//! - `pages/<level>/<y>/<x>/<n>.seg`: that page's `n`th segment, counting from 0.
//! - `trends/`: the trend dataset, when the archive keeps activity counts; see
//!   [`trends`](crate::trends).
//!
//! A page with no `index.json` has no history: it is transparent throughout. Every file is
//! replaced by rename, and the manifest last, so a reader never finds a manifest or index
//! naming a file that isn't there yet.

use serde::{Deserialize, Serialize};
use wpa_pyramid::PageId;

/// The manifest's file name in a timelapse directory.
pub const MANIFEST: &str = "manifest.json";

/// The format of a timelapse directory: palette indices at level 0, RGBA above (see
/// [`wpa_pyramid`]), in version 3 segments, whose keyframes are lossless WebP (see
/// [`crate`]). Older formats must be encoded again. Published, the same timelapse is
/// [`pack::FORMAT`](crate::pack::FORMAT), and readers of a bucket refuse this one.
pub const FORMAT: u8 = 3;

/// What a timelapse covers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    /// The timelapse format; only [`FORMAT`] is readable. Manifests from before the field
    /// existed are format 1, which point-sampled palette indices at every level.
    #[serde(default = "first_format")]
    pub format: u8,
    /// Palette index → RGBA. Index 0 is transparent (never painted). Level 0's keyframes
    /// store these colours, so reading a segment takes the palette.
    pub palette: Vec<[u8; 4]>,
    /// The first and last event, Unix milliseconds.
    pub start_ms: u64,
    pub end_ms: u64,
    /// The tiles with history, inclusive: the area worth looking at.
    pub tiles: TileBounds,
    pub activity: Activity,
    /// Spans the archiver wasn't running, Unix milliseconds `[from, to)`. Changes in them
    /// show up all at once at their end, so the player marks them.
    pub unwatched: Vec<[u64; 2]>,
    /// How far into the archive store's revision journal this timelapse has encoded, as a
    /// logical byte offset (`wpa_store::journal`), which stays valid when the archiver drops
    /// lines already encoded; the encoder carries on from here.
    pub journal_offset: u64,
    /// Where the timelapse's data came from, when someone else collected it; `None` for the
    /// archive's own captures, and then left out of the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Sources>,
}

/// One historical collection. The primary credit stays at the original JSON
/// keys so older players can read a manifest with additional contributors.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sources {
    #[serde(flatten)]
    pub primary: Provenance,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contributors: Vec<Provenance>,
    /// All snapshots in display order for mixed collections. Older archives use activity hours.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub snapshots: Vec<Snapshot>,
}

/// A displayed snapshot and the number of pixels changed at its exact event time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub at_ms: u64,
    /// Zero for the primary credit, otherwise a one-based index into contributors.
    pub source: usize,
    pub count: u64,
}

impl Sources {
    /// The credit of the last snapshot on screen at this Unix millisecond.
    pub fn at(&self, t: u64) -> &Provenance {
        let end = self.snapshots.partition_point(|s| s.at_ms <= t);
        self.snapshots[..end].last()
            .and_then(|s| s.source.checked_sub(1))
            .and_then(|i| self.contributors.get(i))
            .unwrap_or(&self.primary)
    }
}

impl From<Provenance> for Sources {
    fn from(primary: Provenance) -> Self {
        Self { primary, contributors: Vec::new(), snapshots: Vec::new() }
    }
}

fn first_format() -> u8 {
    1
}

/// Credit for a timelapse built from someone else's archive, which the player shows while
/// that timelapse is on screen.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Provenance {
    /// The archive's name, e.g. `Wplace Daily Archives`.
    pub name: String,
    /// The archive's home page.
    pub url: String,
    /// Who maintains it, and a page of theirs.
    pub maintainer: String,
    pub maintainer_url: String,
    /// One line on what the archive holds.
    pub note: String,
}

/// Inclusive tile ranges.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TileBounds {
    pub x: [u16; 2],
    pub y: [u16; 2],
}

/// How many canvas pixels changed in each `bucket_ms` slice of time, from `start_ms`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Activity {
    pub bucket_ms: u64,
    pub counts: Vec<u64>,
}

impl Activity {
    /// The same counts summed into slices `bucket_ms` long, a whole number of the current
    /// ones; both start at `start_ms`.
    pub fn rebucket(&mut self, bucket_ms: u64) -> anyhow::Result<()> {
        if bucket_ms == self.bucket_ms {
            return Ok(());
        }
        anyhow::ensure!(
            bucket_ms.is_multiple_of(self.bucket_ms),
            "can't sum {} ms of activity into {bucket_ms} ms",
            self.bucket_ms
        );
        let per = usize::try_from(bucket_ms / self.bucket_ms)?;
        self.counts = self.counts.chunks(per).map(|counts| counts.iter().sum()).collect();
        self.bucket_ms = bucket_ms;
        Ok(())
    }
}

/// One page's segments, oldest first. Segment `n` is `<n>.seg` beside it, and holds the
/// page from its `start_ms` up to the next segment's.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageIndex {
    /// Each segment's keyframe time and last event time, Unix milliseconds.
    pub segments: Vec<[u64; 2]>,
}

impl PageIndex {
    /// The segment that holds the page at `at_ms`: the last one starting at or before it.
    /// `None` before the first, when the page is still transparent.
    pub fn segment_at(&self, at_ms: u64) -> Option<usize> {
        self.segments
            .partition_point(|[start, _]| *start <= at_ms)
            .checked_sub(1)
    }
}

/// A page's directory, relative to the timelapse directory.
pub fn page_dir(page: PageId) -> String {
    format!("pages/{}", page.path())
}

/// A page's index file, relative to the timelapse directory.
pub fn index_path(page: PageId) -> String {
    format!("{}/index.json", page_dir(page))
}

/// A page's `n`th segment, relative to the timelapse directory.
pub fn segment_path(page: PageId, n: usize) -> String {
    format!("{}/{n}.seg", page_dir(page))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_segment_at_a_time_is_the_last_to_start_by_then() {
        let index = PageIndex {
            segments: vec![[100, 180], [200, 260], [300, 300]],
        };
        assert_eq!(index.segment_at(99), None);
        assert_eq!(index.segment_at(100), Some(0));
        assert_eq!(index.segment_at(250), Some(1));
        assert_eq!(index.segment_at(299), Some(1));
        assert_eq!(index.segment_at(u64::MAX), Some(2));
    }

    #[test]
    fn minutes_of_activity_sum_into_quarter_hours() {
        let mut activity = Activity { bucket_ms: 60_000, counts: (1..=31).collect() };
        activity.rebucket(900_000).unwrap();
        assert_eq!(activity.bucket_ms, 900_000);
        assert_eq!(activity.counts, [(1..=15).sum(), (16..=30).sum(), 31]);
        assert!(activity.rebucket(1_000_000).is_err(), "not a whole number of quarter hours");
    }
}
