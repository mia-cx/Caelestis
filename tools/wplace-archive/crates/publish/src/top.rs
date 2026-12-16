//! What the publisher builds from its shards' directories, up to the archive's end: the pages
//! above [`SHARD_LEVEL`], the manifest and the trends.

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use wpa_codec::Decoder;
use wpa_codec::manifest::{Activity, FORMAT, Manifest, PageIndex, TileBounds, index_path};
use wpa_codec::trends::{self, Grain, INDEX, Period, TrendIndex, decode_rows, encode_rows};
use wpa_encode::{Batch, History, Key, PALETTE, Pyramid, Rect, read_json};
use wpa_pyramid::{PAGE, PageId, SHARD_LEVEL, sample_bytes, unit_index};

use crate::upload::{local_pages, trend_files};

/// How far the levels above the shards have read a level-[`SHARD_LEVEL`] page: up to
/// `events` events of segment `segment`, which starts at `start_ms`, every change up to
/// `until_ms` (the archive's end when it was read).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Position {
    pub segment: usize,
    pub start_ms: u64,
    pub events: usize,
    pub until_ms: u64,
}

/// Each level-[`SHARD_LEVEL`] page read, by its path `<level>/<y>/<x>`.
pub(crate) type Positions = BTreeMap<String, Position>;

/// Each shard's trend file, by path under `trends/`, as last summed: its size and
/// modification time in each shard, `None` where a shard has none.
pub(crate) type TrendStamps = BTreeMap<String, Vec<Option<(u64, u64)>>>;

/// Build the pages above [`SHARD_LEVEL`] from the changes of the shards' level-6 pages up to
/// `until_ms` that `positions` says aren't read yet, bottom-up one subtree at a time
/// ([`Pyramid::build`]), and record how far each page was read. A shard places nothing at or
/// before its own end in a later encode (`wpa_encode::encode`), so what is read up to the
/// archive's end, the earliest of the shards', is final: whenever the publisher runs, the
/// pages come out the same. Returns the changes replayed.
pub(crate) fn build(
    pyramid: &Pyramid<'_>,
    shards: &[PathBuf],
    until_ms: u64,
    positions: &mut Positions,
) -> anyhow::Result<usize> {
    let mut cursors = Vec::new();
    for shard in shards {
        for page in level_pages(shard, SHARD_LEVEL)? {
            let index = read_json::<PageIndex>(&shard.join(index_path(page)))?.unwrap_or_default();
            let resume = positions.get(&page.path()).cloned();
            if let Some(cursor) = Cursor::of_page(shard, page, &index, resume, until_ms) {
                cursors.push(cursor);
            }
        }
    }
    cursors.sort_by_key(|cursor| cursor.page.morton());
    pyramid.build(
        &mut cursors,
        |cursor| cursor.page,
        |_, _, cursor| Ok(Box::new(&mut cursor[0])),
    )?;
    let mut changes = 0;
    for cursor in cursors {
        changes += cursor.changes;
        if let Some(position) = cursor.position() {
            positions.insert(cursor.page.path(), position);
        }
    }
    Ok(changes)
}

/// Build levels above the independently installed regions of one backfill week. Only the
/// level-6 changes in this week feed their parents. Older segments may already be pruned.
pub fn build_above_regions(
    pyramid: &Pyramid<'_>,
    first_ms: u64,
    last_ms: u64,
) -> anyhow::Result<()> {
    let root = pyramid.batch().root();
    let mut pages = level_pages(root, SHARD_LEVEL)?;
    pyramid.build(
        &mut pages,
        |page| *page,
        |_, page, _| {
            let index = read_json::<PageIndex>(&root.join(index_path(page)))?
                .context("missing backfill region index")?;
            let mut cursor = Cursor::of_page(root, page, &index, None, last_ms)
                .context("empty backfill region index")?;
            // Skip entire old segments without opening them. The first surviving segment
            // can start before this week, in which case seek past its earlier events.
            cursor
                .queued
                .retain(|(n, _)| index.segments[*n][1] >= first_ms);
            while cursor.peek()?.is_some_and(|at| at < first_ms) {
                cursor.step();
            }
            Ok(Box::new(cursor))
        },
    )
}

/// The pages at `level` with an index in `dir`, in pack order.
fn level_pages(dir: &Path, level: u8) -> anyhow::Result<Vec<PageId>> {
    let mut pages = local_pages(dir, |at| at == level)?;
    pages.retain(|&page| dir.join(index_path(page)).exists());
    Ok(pages)
}

/// One page's history, one change at a time: each segment's keyframe (the page as a whole,
/// which it became at that time), then each of its events, up to `until_ms`. Its changes fall
/// in [`Key`] order by their time, its unit, and their place in its history.
struct Cursor {
    page: PageId,
    unit: u32,
    until_ms: u64,
    /// Where an earlier run stopped, to check against the first segment.
    resume: Option<Position>,
    /// Segments not yet opened: number and file.
    queued: VecDeque<(usize, PathBuf)>,
    open: Option<Decoder>,
    times: Vec<u64>,
    /// Changes of the open segment applied: its keyframe, then each event.
    applied: usize,
    /// The open segment's number and start.
    segment: Option<(usize, u64)>,
    /// Changes replayed so far.
    changes: usize,
}

impl Cursor {
    /// The changes of the page in `shard`'s directory, listed in `index`, after `resume` and
    /// up to `until_ms`; `None` when it has none.
    fn of_page(
        shard: &Path,
        page: PageId,
        index: &PageIndex,
        resume: Option<Position>,
        until_ms: u64,
    ) -> Option<Self> {
        let from = resume.as_ref().map_or(0, |read| read.segment);
        let segments = &index.segments;
        let unread = |read: &Position| {
            let consumed = segments
                .get(read.segment)
                .is_some_and(|&[_, end]| end <= read.until_ms);
            let next = segments.get(read.segment + 1);
            !consumed || next.is_some_and(|&[start, _]| start <= until_ms)
        };
        if from >= segments.len() || resume.as_ref().is_some_and(|read| !unread(read)) {
            return None;
        }
        let dir = shard.join("pages").join(page.path());
        let queued = (from..segments.len())
            .take_while(|&n| segments[n][0] <= until_ms)
            .map(|n| (n, dir.join(format!("{n}.seg"))))
            .collect();
        Some(Self {
            page,
            unit: unit_index(page.ancestor(SHARD_LEVEL)),
            until_ms,
            resume,
            queued,
            open: None,
            times: Vec::new(),
            applied: 0,
            segment: None,
            changes: 0,
        })
    }

    /// How far the cursor has read, once it has opened a segment.
    fn position(&self) -> Option<Position> {
        let (segment, start_ms) = self.segment?;
        Some(Position {
            segment,
            start_ms,
            events: self.applied.saturating_sub(1),
            until_ms: self.until_ms,
        })
    }

    /// The time of the next change, opening the next segment when the open one is done.
    fn peek(&mut self) -> anyhow::Result<Option<u64>> {
        loop {
            if let Some(decoder) = &self.open {
                match self.applied {
                    0 => return Ok(Some(decoder.start_ms())),
                    applied if applied <= self.times.len() => {
                        return Ok(Some(self.times[applied - 1]));
                    }
                    _ => {}
                }
            }
            let Some((segment, file)) = self.queued.pop_front() else {
                return Ok(None);
            };
            let path = format!("{}/{segment}.seg", self.page.path());
            let bytes = match fs::read(&file) {
                Ok(bytes) => bytes,
                // A segment read to its end is deleted once every event is uploaded: carry on
                // from the next one's keyframe.
                Err(error)
                    if error.kind() == io::ErrorKind::NotFound
                        && self.resume.as_ref().is_some_and(|r| r.segment == segment) =>
                {
                    self.resume = None;
                    continue;
                }
                // The first segment of a page the publisher has no record of reading: the
                // uploads deleted it, so the publisher's directory lost how far it read.
                Err(error)
                    if error.kind() == io::ErrorKind::NotFound
                        && self.resume.is_none()
                        && self.segment.is_none() =>
                {
                    return Err(error).with_context(|| {
                        format!(
                            "{} is gone, deleted once uploaded, and the publisher's directory                              has no record of reading it: the levels above {SHARD_LEVEL} can't                              be rebuilt from the shards' directories",
                            file.display()
                        )
                    });
                }
                Err(error) => {
                    return Err(error).with_context(|| format!("reading {}", file.display()));
                }
            };
            let mut decoder =
                Decoder::new(&bytes, &PALETTE).with_context(|| format!("reading {path}"))?;
            self.times = decoder.event_times().collect();
            self.applied = 0;
            if let Some(read) = self.resume.take() {
                ensure!(
                    read.segment == segment
                        && read.start_ms == decoder.start_ms()
                        && read.events <= self.times.len(),
                    "{path} no longer starts as it was read; a shard rewrote its history, so \
                     delete the publisher's directory and publish again"
                );
                decoder.seek_events(read.events);
                self.applied = read.events + 1;
            }
            self.segment = Some((segment, decoder.start_ms()));
            self.open = Some(decoder);
        }
    }

    /// Apply the change [`Cursor::peek`] named; returns the samples it changed.
    fn step(&mut self) -> Option<Rect> {
        let decoder = self.open.as_mut().expect("peek opened a segment");
        self.applied += 1;
        if self.applied == 1 {
            return Some((0..PAGE, 0..PAGE));
        }
        bounds(&decoder.seek_events(self.applied - 1), self.page.level)
    }
}

impl History for Cursor {
    fn next(&mut self) -> anyhow::Result<Option<(Key, Rect)>> {
        while let Some(at_ms) = self.peek()?.filter(|&at_ms| at_ms <= self.until_ms) {
            let changed = self.step();
            self.changes += 1;
            if let Some(rect) = changed {
                let seq = u32::try_from(self.changes).context("too many changes in one run")?;
                let key = Key {
                    at_ms,
                    unit: self.unit,
                    seq,
                };
                return Ok(Some((key, rect)));
            }
        }
        Ok(None)
    }

    fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(Decoder::state)
    }
}

/// The smallest rectangle of a page at `level` holding the byte ranges `changed` of its
/// samples.
fn bounds(changed: &[Range<u32>], level: u8) -> Option<Rect> {
    let sample = sample_bytes(level) as u32;
    changed.iter().fold(None, |rect, range| {
        let (first, last) = (range.start / sample, range.end / sample - 1);
        let rows = first / PAGE..last / PAGE + 1;
        let columns = match rows.len() {
            1 => first % PAGE..last % PAGE + 1,
            _ => 0..PAGE,
        };
        Some(match rect {
            None => (columns, rows),
            Some((c, r)) => (
                c.start.min(columns.start)..c.end.max(columns.end),
                r.start.min(rows.start)..r.end.max(rows.end),
            ),
        })
    })
}

/// The published manifest's activity in quarter hours: 96 counts a day keep the graph under the
/// player's timeline detailed while the manifest, which the player fetches every minute, stays
/// small. The shards keep counting by the minute.
const PUBLISHED_BUCKET_MS: u64 = 15 * 60_000;

/// The archive's manifest from its shards': one moment for the whole canvas, from the latest
/// start (the first moment every shard has a state) to `until_ms`, the earliest end; the
/// shared palette (an error if they differ); the union of their tile bounds; their activity
/// summed bucket by bucket from the start, up to the end, then into [`PUBLISHED_BUCKET_MS`];
/// and every span any shard wasn't watching, since the canvas is incomplete there. It has no
/// journal of its own, so its `journal_offset` is 0.
pub(crate) fn manifest(shards: &[Manifest], until_ms: u64) -> anyhow::Result<Manifest> {
    let first = shards.first().context("an archive has a shard")?;
    let bucket_ms = first.activity.bucket_ms;
    for shard in shards {
        ensure!(
            shard.palette == first.palette,
            "the shards' palettes differ"
        );
        ensure!(
            shard.activity.bucket_ms == bucket_ms,
            "the shards' activity buckets differ"
        );
    }
    let start_ms = shards
        .iter()
        .map(|shard| shard.start_ms)
        .max()
        .expect("a shard");
    let union = |a: [u16; 2], b: [u16; 2]| [a[0].min(b[0]), a[1].max(b[1])];
    let tiles = shards.iter().fold(first.tiles, |tiles, shard| TileBounds {
        x: union(tiles.x, shard.tiles.x),
        y: union(tiles.y, shard.tiles.y),
    });

    let buckets = (until_ms.saturating_sub(start_ms) / bucket_ms) as usize + 1;
    let mut counts = vec![0; buckets];
    for shard in shards {
        // A shard's buckets count from its own start, at or before the archive's.
        let skip = ((start_ms - shard.start_ms) / bucket_ms) as usize;
        for (total, count) in counts
            .iter_mut()
            .zip(shard.activity.counts.iter().skip(skip))
        {
            *total += count;
        }
    }
    while counts.last() == Some(&0) {
        counts.pop();
    }
    // Summed only now: the shards' buckets start at their own starts, so summing them into
    // quarter hours before would mix in activity from outside the archive's.
    let mut activity = Activity { bucket_ms, counts };
    activity.rebucket(PUBLISHED_BUCKET_MS)?;

    let mut spans: Vec<[u64; 2]> = shards
        .iter()
        .flat_map(|shard| shard.unwatched.iter().copied())
        .map(|[from, to]| [from.max(start_ms), to.min(until_ms)])
        .filter(|[from, to]| from < to)
        .collect();
    spans.sort_unstable();
    let mut unwatched: Vec<[u64; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match unwatched.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].max(to),
            _ => unwatched.push([from, to]),
        }
    }

    Ok(Manifest {
        format: FORMAT,
        palette: first.palette.clone(),
        start_ms,
        end_ms: until_ms,
        tiles,
        activity,
        unwatched,
        journal_offset: 0,
        source: None,
    })
}

/// Stage the archive's trend files that changed in any shard since `stamps` were taken: each
/// block the sum of the shards' blocks, and the index from all of theirs
/// ([`trend_index`]). Updates `stamps`.
pub(crate) fn sum_trends(
    batch: &Batch<'_>,
    shards: &[PathBuf],
    stamps: &mut TrendStamps,
) -> anyhow::Result<()> {
    let mut now = TrendStamps::new();
    for (k, shard) in shards.iter().enumerate() {
        for path in trend_files(shard)? {
            let stat = crate::state::stat(&shard.join("trends").join(&path))?;
            now.entry(path).or_insert_with(|| vec![None; shards.len()])[k] = stat;
        }
    }
    // A file every shard deleted (an hour past the horizon) goes from the sums too, and its
    // directories once empty, so no upload walks them again.
    let root = batch.root().join("trends");
    for path in stamps.keys().filter(|path| !now.contains_key(*path)) {
        let file = root.join(path);
        match fs::remove_file(&file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(error).with_context(|| format!("deleting {}", file.display()));
            }
            _ => {}
        }
        for dir in file.ancestors().skip(1).take_while(|dir| *dir != root) {
            match fs::remove_dir(dir) {
                Ok(()) => {}
                // Gone already: a cleanup a crash interrupted may have left its parents.
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) if error.kind() == io::ErrorKind::DirectoryNotEmpty => break,
                Err(error) => {
                    return Err(error).with_context(|| format!("deleting {}", dir.display()));
                }
            }
        }
    }
    let changed: Vec<&String> = now
        .iter()
        .filter(|(path, stat)| stamps.get(*path) != Some(stat))
        .map(|(path, _)| path)
        .collect();
    let mut index_changed = false;
    for path in changed {
        if path == "index.json" {
            index_changed = true;
            continue;
        }
        let mut rows = BTreeMap::<u32, u64>::new();
        for shard in shards {
            let Some(bytes) = read(&shard.join("trends").join(path))? else {
                continue;
            };
            let block = decode_rows(&bytes)
                .with_context(|| format!("reading {path} of {}", shard.display()))?;
            for (area, changes) in block {
                *rows.entry(area).or_default() += changes;
            }
        }
        batch.stage(format!("trends/{path}"), &encode_rows(rows))?;
    }
    if index_changed {
        let indexes = shards
            .iter()
            .filter_map(|shard| read_json::<TrendIndex>(&shard.join(INDEX)).transpose())
            .collect::<anyhow::Result<Vec<_>>>()?;
        batch.stage(INDEX.into(), &serde_json::to_vec(&trend_index(&indexes)?)?)?;
    }
    *stamps = now;
    Ok(())
}

/// The trend index of the whole canvas from its shards': every period any shard has, its
/// changes summed, and its watched time the least any shard watched (none for a shard
/// without the period). Changes cover the whole canvas only while every shard watched it,
/// so a rate of changes over watched time stays honest when one shard was down.
pub(crate) fn trend_index(shards: &[TrendIndex]) -> anyhow::Result<TrendIndex> {
    for shard in shards {
        ensure!(
            shard.format == trends::FORMAT,
            "a shard's trends are format {}, not {}",
            shard.format,
            trends::FORMAT
        );
    }
    // Pixel counts cover the whole canvas once every shard counts them.
    let pixels_from_ms = shards
        .iter()
        .map(|shard| shard.pixels_from_ms)
        .collect::<Option<Vec<_>>>();
    let mut merged = TrendIndex {
        pixels_from_ms: pixels_from_ms.and_then(|starts| starts.into_iter().max()),
        ..TrendIndex::default()
    };
    for grain in Grain::ALL {
        let mut periods = BTreeMap::<u64, Period>::new();
        for shard in shards {
            for period in shard.periods(grain) {
                let total = periods.entry(period.start_ms).or_insert_with(|| Period {
                    watched_secs: u64::MAX,
                    changes: 0,
                    pixels: 0,
                    overpaints: 0,
                    ..period.clone()
                });
                total.changes += period.changes;
                total.pixels += period.pixels;
                total.overpaints += period.overpaints;
            }
        }
        for (start_ms, total) in &mut periods {
            let watched = |shard: &TrendIndex| {
                let periods = shard.periods(grain);
                let at = periods.binary_search_by_key(start_ms, |period| period.start_ms);
                at.map_or(0, |at| periods[at].watched_secs)
            };
            total.watched_secs = shards.iter().map(watched).min().unwrap_or(0);
        }
        *merged.periods_mut(grain) = periods.into_values().collect();
    }
    Ok(merged)
}

/// A file's bytes; `None` if it doesn't exist.
fn read(path: &Path) -> anyhow::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An hour every shard deleted goes from the archive's trends with its directories, so
    /// the walk of each upload never meets it again, also when an interrupted cleanup took
    /// some of them already.
    #[test]
    fn an_hour_every_shard_deleted_leaves_no_directory_behind() {
        let (top, shard) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let hours = ["trends/hour/2026-12-10T14", "trends/hour/2026-12-10T15"];
        for hour in hours {
            let block = shard.path().join(hour).join("0/0");
            fs::create_dir_all(&block).unwrap();
            fs::write(block.join("0.bin"), encode_rows(BTreeMap::from([(0, 1)]))).unwrap();
        }
        let shards = [shard.path().to_owned()];
        let mut stamps = TrendStamps::new();
        let mut sum = || {
            let batch = Batch::open(top.path()).unwrap();
            sum_trends(&batch, &shards, &mut stamps).unwrap();
            batch.publish().unwrap();
        };
        sum();
        assert!(top.path().join(hours[1]).join("0/0/0.bin").exists());

        for hour in hours {
            fs::remove_dir_all(shard.path().join(hour)).unwrap();
        }
        // The second hour's cleanup stopped after its file and innermost directory.
        fs::remove_dir_all(top.path().join(hours[1]).join("0/0")).unwrap();
        sum();
        assert!(!top.path().join("trends/hour").exists());
    }

    /// The shards' minutes line up from the archive's start before they're summed into the
    /// quarter hours the manifest publishes, so a shard that started earlier adds nothing from
    /// before it.
    #[test]
    fn the_shards_minutes_sum_into_quarter_hours_from_the_archives_start() {
        const MINUTE: u64 = 60_000;
        let shard = |start_ms: u64, counts: Vec<u64>| Manifest {
            format: FORMAT,
            palette: vec![[0; 4]],
            start_ms,
            end_ms: 40 * MINUTE,
            tiles: TileBounds { x: [0, 0], y: [0, 0] },
            activity: Activity { bucket_ms: MINUTE, counts },
            unwatched: Vec::new(),
            journal_offset: 0,
            source: None,
        };
        // One shard from minute 0, counting its minute plus one; one from minute 5, 1,000 a minute.
        let early = shard(0, (1..=40).collect());
        let late = shard(5 * MINUTE, vec![1_000; 35]);

        let manifest = manifest(&[early, late], 40 * MINUTE - 1).unwrap();
        let minutes: Vec<u64> = (0..35).map(|minute| minute + 6 + 1_000).collect();
        let quarters: Vec<u64> = minutes.chunks(15).map(|quarter| quarter.iter().sum()).collect();
        assert_eq!(manifest.start_ms, 5 * MINUTE);
        assert_eq!(manifest.activity.bucket_ms, 15 * MINUTE);
        assert_eq!(manifest.activity.counts, quarters);
    }
}
