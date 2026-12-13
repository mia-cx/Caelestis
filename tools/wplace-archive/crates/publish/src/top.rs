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

use crate::upload::trend_files;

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
    replay(pyramid, cursors, positions)
}

/// Build the pages above `cursors`' pages from their changes, and record in `positions` how
/// far each was read. Returns the changes replayed.
pub(crate) fn replay(
    pyramid: &Pyramid<'_>,
    mut cursors: Vec<Cursor>,
    positions: &mut Positions,
) -> anyhow::Result<usize> {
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

/// The pages at `level` with an index in `dir`.
pub(crate) fn level_pages(dir: &Path, level: u8) -> anyhow::Result<Vec<PageId>> {
    let mut pages = Vec::new();
    for (y, row) in numbered(&dir.join("pages").join(level.to_string()))? {
        for (x, page) in numbered(&row)? {
            if page.join("index.json").exists() {
                pages.push(PageId::new(level, x, y));
            }
        }
    }
    Ok(pages)
}

fn numbered(dir: &Path) -> anyhow::Result<Vec<(u16, PathBuf)>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("reading {}", dir.display())),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        if let Some(n) = entry.file_name().to_str().and_then(|name| name.parse().ok()) {
            found.push((n, entry.path()));
        }
    }
    Ok(found)
}

/// Where a segment's bytes are.
pub(crate) enum Source {
    File(PathBuf),
    Bytes(Vec<u8>),
}

/// One page's history, one change at a time: each segment's keyframe (the page as a whole,
/// which it became at that time), then each of its events, up to `until_ms`. Its changes fall
/// in [`Key`] order by their time, its unit, and their place in its history.
pub(crate) struct Cursor {
    page: PageId,
    unit: u32,
    /// The time its first keyframe counts from, when it starts at its first segment: the
    /// timelapse's start, so the levels above show the page from the first frame.
    first_ms: Option<u64>,
    until_ms: u64,
    /// Where an earlier run stopped, to check against the first segment.
    resume: Option<Position>,
    /// Segments not yet opened: number and bytes.
    queued: VecDeque<(usize, Source)>,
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
    /// The history of `segments`, a page's from its first (in order, each from its number),
    /// with its first keyframe counting from `first_ms`.
    pub(crate) fn new(page: PageId, segments: Vec<(usize, Source)>, first_ms: u64) -> Self {
        let first_ms = segments.first().filter(|(n, _)| *n == 0).map(|_| first_ms);
        Self {
            page,
            unit: unit_index(page.ancestor(SHARD_LEVEL)),
            first_ms,
            until_ms: u64::MAX,
            resume: None,
            queued: segments.into(),
            open: None,
            times: Vec::new(),
            applied: 0,
            segment: None,
            changes: 0,
        }
    }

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
            .map(|n| (n, Source::File(dir.join(format!("{n}.seg")))))
            .collect();
        Some(Self {
            until_ms,
            resume,
            queued,
            first_ms: None,
            ..Self::new(page, Vec::new(), 0)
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
            let Some((segment, source)) = self.queued.pop_front() else {
                return Ok(None);
            };
            let path = format!("{}/{segment}.seg", self.page.path());
            let bytes = match source {
                Source::Bytes(bytes) => bytes,
                Source::File(file) => match fs::read(&file) {
                    Ok(bytes) => bytes,
                    // A segment read to its end is deleted once every event is uploaded: carry on from
                    // the next one's keyframe.
                    Err(error)
                        if error.kind() == io::ErrorKind::NotFound
                            && self.resume.as_ref().is_some_and(|r| r.segment == segment) =>
                    {
                        self.resume = None;
                        continue;
                    }
                    Err(error) => {
                        return Err(error).with_context(|| format!("reading {}", file.display()));
                    }
                },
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
            let keyframe = self.applied == 0;
            let first = keyframe && self.segment.is_some_and(|(n, _)| n == 0);
            let changed = self.step();
            self.changes += 1;
            if let Some(rect) = changed {
                let at_ms = match self.first_ms {
                    Some(first_ms) if first => first_ms.min(at_ms),
                    _ => at_ms,
                };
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

/// The archive's manifest from its shards': one moment for the whole canvas, from the latest
/// start (the first moment every shard has a state) to `until_ms`, the earliest end; the
/// shared palette (an error if they differ); the union of their tile bounds; their activity
/// summed bucket by bucket from the start, up to the end; and every span any shard wasn't
/// watching, since the canvas is incomplete there. It has no journal of its own, so its
/// `journal_offset` is 0.
pub(crate) fn manifest(shards: &[Manifest], until_ms: u64) -> anyhow::Result<Manifest> {
    let first = shards.first().context("an archive has a shard")?;
    let bucket_ms = first.activity.bucket_ms;
    for shard in shards {
        ensure!(shard.palette == first.palette, "the shards' palettes differ");
        ensure!(shard.activity.bucket_ms == bucket_ms, "the shards' activity buckets differ");
    }
    let start_ms = shards.iter().map(|shard| shard.start_ms).max().expect("a shard");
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
        for (total, count) in counts.iter_mut().zip(shard.activity.counts.iter().skip(skip)) {
            *total += count;
        }
    }
    while counts.last() == Some(&0) {
        counts.pop();
    }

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
        activity: Activity { bucket_ms, counts },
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
    // A file every shard deleted (an hour past the horizon) goes from the sums too.
    for path in stamps.keys().filter(|path| !now.contains_key(*path)) {
        let file = batch.root().join("trends").join(path);
        match fs::remove_file(&file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(error).with_context(|| format!("deleting {}", file.display()));
            }
            _ => {}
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
