//! Per-tile hourly change counts and watched time, kept on disk beside the journal. The crate
//! docs describe the file layout.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use anyhow::{Context, ensure};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use wpa_contracts::TileId;
use wpa_store::Revision;

use crate::{HOUR_MS, Hour, RETAIN_HOURS, TILE_COUNT, WEEK_HOURS, hour_of_ms};

/// The directory inside a store that holds the activity files.
pub const ACTIVITY_DIR: &str = "activity";
const WATCHED_SPANS: &str = "watched.jsonl";
/// The directory of `hours` segments, inside [`ACTIVITY_DIR`].
const HOURS_DIR: &str = "hours";
const SEGMENT_EXTENSION: &str = "bin";
const WATCHED_FILE: &str = "watched.bin";
/// The journal offset the counts have consumed, as decimal text.
const SYNCED_FILE: &str = "synced";
const RECORD_BYTES: usize = 12;
/// The first word of a block trailer; no real hour reaches it.
const TRAILER: u32 = u32::MAX;
const BITS_PER_WORD: u32 = u64::BITS;

/// Changes to one tile in one hour, as `hours` stores them. `changes == 0` marks the hour the
/// tile was first seen.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Count {
    pub hour: Hour,
    pub tile: TileId,
    pub changes: u32,
}

/// Seconds the archive watched in each hour, from the union of its runs' spans.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Watched {
    first: Hour,
    secs: Vec<u16>,
}

/// A journal's counts and watched time, from [`CountStore::load`] or [`Counts::read_journal`].
#[derive(Clone, Debug, Default)]
pub struct Counts {
    /// In `hours` order; one `(hour, tile)` may appear in several records, to be summed.
    pub records: Vec<Count>,
    pub watched: Watched,
}

impl Watched {
    /// The hours from the first watched one through the last.
    pub fn hours(&self) -> Range<Hour> {
        self.first..self.first + self.secs.len() as Hour
    }

    /// Seconds watched during `hour`, `0..=3600`.
    pub fn secs(&self, hour: Hour) -> u32 {
        hour.checked_sub(self.first)
            .and_then(|i| self.secs.get(i as usize))
            .map_or(0, |&secs| u32::from(secs))
    }

    /// The first hour whose counts are kept: [`RETAIN_HOURS`] before the end of watching.
    pub fn retained_from(&self) -> Hour {
        self.hours().end.saturating_sub(RETAIN_HOURS)
    }

    /// Only the hours from [`retained_from`](Self::retained_from) on, which the kept counts
    /// cover.
    fn retained(mut self) -> Self {
        let dropped = self.retained_from().saturating_sub(self.first).min(self.secs.len() as Hour);
        self.secs.drain(..dropped as usize);
        self.first += dropped;
        self
    }

    /// Read `watched.jsonl`; nothing is watched before it exists. Each run appends its span at
    /// every checkpoint with the same start, so the latest end per start counts.
    fn read_spans(store: &Path) -> anyhow::Result<Self> {
        #[derive(Deserialize)]
        struct Span {
            from_ms: u64,
            to_ms: u64,
        }
        let path = store.join(WATCHED_SPANS);
        let Some(file) = open_if_exists(&path)? else {
            return Ok(Self::default());
        };
        let mut runs = BTreeMap::<u64, u64>::new();
        for_each_line(BufReader::new(file), |span: Span, _| {
            let end = runs.entry(span.from_ms).or_insert(span.from_ms);
            *end = (*end).max(span.to_ms);
            Ok(())
        })
        .with_context(|| format!("reading {}", path.display()))?;
        let (Some(&first_ms), Some(&last_ms)) = (runs.keys().next(), runs.values().max()) else {
            return Ok(Self::default());
        };

        let first = hour_of_ms(first_ms);
        let mut ms = vec![0_u64; (hour_of_ms(last_ms) - first + 1) as usize];
        let mut covered = first_ms;
        for (from, to) in runs {
            let mut at = from.max(covered);
            while at < to {
                let hour = hour_of_ms(at);
                let end = to.min(u64::from(hour + 1) * HOUR_MS);
                ms[(hour - first) as usize] += end - at;
                at = end;
            }
            covered = covered.max(to);
        }
        let secs = ms.into_iter().map(|ms| ms.div_ceil(1_000) as u16).collect();
        Ok(Self { first, secs })
    }

    fn encode(&self) -> Vec<u8> {
        let mut bytes = self.first.to_le_bytes().to_vec();
        bytes.extend(self.secs.iter().flat_map(|secs| secs.to_le_bytes()));
        bytes
    }

    fn decode(bytes: &[u8]) -> anyhow::Result<Self> {
        let (first, secs) = bytes.split_first_chunk::<4>().context("watched time has no header")?;
        ensure!(secs.len() % 2 == 0, "watched time ends mid-hour");
        Ok(Self {
            first: Hour::from_le_bytes(*first),
            secs: secs.chunks_exact(2).map(|s| u16::from_le_bytes([s[0], s[1]])).collect(),
        })
    }
}

impl Counts {
    /// Count a store's journal, as far back as it reaches, in memory, writing nothing: for
    /// stores that must stay read-only. Unlike [`CountStore`], it includes the journal's last,
    /// still open hour, and every watched hour.
    pub fn read_journal(store: &Path) -> anyhow::Result<Self> {
        let start = wpa_store::journal_span(store)?.context("the store has no journal")?.start;
        let (mut blocks, mut bytes) = (Blocks::new(), Vec::new());
        let end = wpa_store::read_journal(store, start, |revision, at| blocks.push(&revision, at, &mut bytes))?;
        blocks.close(end, &mut bytes);
        let mut records = Vec::new();
        read_records(&bytes[..], |record| {
            if let Record::Count(count) = record {
                records.push(count);
            }
        })?;
        Ok(Self { records, watched: Watched::read_spans(store)? })
    }
}

/// One file of `hours`: the bytes from logical offset `start` on.
struct Segment {
    start: u64,
    path: PathBuf,
    /// The latest hour any of its records counts, once it has one.
    newest: Option<Hour>,
}

/// The activity counts of one store, appended from its journal by [`sync`](Self::sync), and
/// their newest [`RETAIN_HOURS`] kept. Rebuilt from the journal, as far back as it reaches,
/// when `hours/` is empty.
pub struct CountStore {
    store: PathBuf,
    dir: PathBuf,
    /// Oldest first; the last is the one appended to.
    segments: Vec<Segment>,
    /// The last segment, opened for appending.
    file: Option<File>,
    /// Logical length of `hours` through its last trailer.
    len: u64,
    /// Journal offset after the last block.
    offset: u64,
    /// Which tiles the kept counts, and the counts dropped while open, have seen.
    blocks: Blocks,
}

impl CountStore {
    /// Open `store`'s counts, creating `activity/` if needed, and trim whatever a crash left
    /// after the last whole block. Counts that run past the journal (a replaced journal) are
    /// dropped and rebuilt.
    pub fn open(store: &Path) -> anyhow::Result<Self> {
        let dir = store.join(ACTIVITY_DIR);
        let hours = dir.join(HOURS_DIR);
        fs::create_dir_all(&hours).with_context(|| format!("creating {}", hours.display()))?;
        // `activity/` itself, which the consumed offset's write below doesn't sync.
        sync_dir(store)?;
        let mut segments = list_segments(&hours)?;

        let (mut blocks, mut len, mut offset) = (Blocks::new(), segments.first().map_or(0, |s| s.start), 0);
        let count = segments.len();
        for (i, segment) in segments.iter_mut().enumerate() {
            ensure!(segment.start == len, "{} doesn't follow on from the counts before it", segment.path.display());
            let file = File::open(&segment.path).with_context(|| format!("opening {}", segment.path.display()))?;
            let (mut at, mut whole) = (segment.start, segment.start);
            read_records(BufReader::new(&file), |record| {
                at += RECORD_BYTES as u64;
                match record {
                    Record::Count(count) => {
                        blocks.see(count.tile.index());
                        segment.newest = segment.newest.max(Some(count.hour));
                    }
                    Record::Trailer(journal_offset) => {
                        blocks.fresh.clear();
                        (whole, offset) = (at, journal_offset);
                    }
                }
            })
            .with_context(|| format!("reading {}", segment.path.display()))?;
            let size = file.metadata()?.len();
            ensure!(i + 1 == count || whole == segment.start + size, "{} ends mid-block", segment.path.display());
            len = whole;
        }
        blocks.discard();

        let journal_end = wpa_store::journal_span(store)?.map_or(0, |span| span.end);
        if offset > journal_end {
            for segment in segments.drain(..) {
                fs::remove_file(&segment.path).with_context(|| format!("deleting {}", segment.path.display()))?;
            }
            (blocks, len, offset) = (Blocks::new(), 0, 0);
        }
        let file = match segments.last() {
            Some(segment) => {
                let file = OpenOptions::new().append(true).open(&segment.path)?;
                // Drop what a crash left after the last whole block.
                file.set_len(len - segment.start).with_context(|| format!("trimming {}", segment.path.display()))?;
                Some(file)
            }
            None => None,
        };
        write_atomically(&dir.join(SYNCED_FILE), offset.to_string().as_bytes())?;
        Ok(Self { store: store.to_owned(), dir, segments, file, len, offset, blocks })
    }

    /// Append every hour the journal has finished since the last sync, then rewrite the
    /// watched time from `watched.jsonl` and drop the segments whose counts are all older than
    /// [`Watched::retained_from`]. A rebuild starts where the journal does.
    pub fn sync(&mut self) -> anyhow::Result<()> {
        // Work on a copy, so a failed append leaves the seen tiles matching the file.
        let (mut blocks, mut bytes) = (self.blocks.clone(), Vec::new());
        if let Some(span) = wpa_store::journal_span(&self.store)? {
            ensure!(self.offset <= span.end, "the journal is shorter than its activity counts");
            wpa_store::read_journal(&self.store, self.offset.max(span.start), |revision, at| {
                blocks.push(&revision, at, &mut bytes)
            })?;
            blocks.discard();
        }
        if let Some(trailer) = bytes.last_chunk::<8>() {
            let offset = u64::from_le_bytes(*trailer);
            self.append(&bytes)?;
            (self.offset, self.blocks) = (offset, blocks);
            write_atomically(&self.dir.join(SYNCED_FILE), offset.to_string().as_bytes())?;
        }
        let watched = Watched::read_spans(&self.store)?;
        write_atomically(&self.dir.join(WATCHED_FILE), &watched.encode())?;
        self.drop_older_than(watched.retained_from())
    }

    /// Append whole blocks, starting a new segment when they begin a later week than the last
    /// segment's newest count. A failed append is trimmed back off.
    fn append(&mut self, bytes: &[u8]) -> anyhow::Result<()> {
        let mut newest = None;
        read_records(bytes, |record| {
            if let Record::Count(count) = record {
                newest = newest.max(Some(count.hour));
            }
        })?;
        let week = |hour: Option<Hour>| hour.map(|hour| hour / WEEK_HOURS);
        let rotate = self.segments.last().is_none_or(|last| last.newest.is_some() && week(last.newest) < week(newest));
        if rotate {
            let path = self.dir.join(HOURS_DIR).join(format!("{:020}.{SEGMENT_EXTENSION}", self.len));
            // Appending, like a segment reopened: after a failed append is trimmed off, the
            // next write must land at the new end, not at a cursor past it.
            let file = OpenOptions::new().create(true).append(true).open(&path);
            self.file = Some(file.with_context(|| format!("creating {}", path.display()))?);
            // Before the consumed offset moves past its counts and the journal drops them.
            sync_dir(&self.dir.join(HOURS_DIR))?;
            self.segments.push(Segment { start: self.len, path, newest: None });
        }
        let (file, segment) = (self.file.as_mut().expect("a segment is open"), self.segments.last_mut().expect("a segment exists"));
        if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_data()) {
            // Keep the file ending on a trailer; the next open trims it if this fails too.
            let _ = file.set_len(self.len - segment.start);
            return Err(error).context("appending activity counts");
        }
        segment.newest = segment.newest.max(newest);
        self.len += bytes.len() as u64;
        Ok(())
    }

    /// Delete each segment, but the last, whose counts are all before `hour`.
    fn drop_older_than(&mut self, hour: Hour) -> anyhow::Result<()> {
        let old = self.segments.iter().take(self.segments.len().saturating_sub(1));
        let dropped = old.take_while(|segment| segment.newest.is_some_and(|newest| newest < hour)).count();
        for segment in self.segments.drain(..dropped) {
            fs::remove_file(&segment.path).with_context(|| format!("deleting {}", segment.path.display()))?;
        }
        Ok(())
    }

    /// Everything kept, with the watched time it covers.
    pub fn load(&self) -> anyhow::Result<Counts> {
        let mut records = Vec::new();
        for segment in &self.segments {
            let file = File::open(&segment.path).with_context(|| format!("opening {}", segment.path.display()))?;
            let size = (self.len - segment.start).min(file.metadata()?.len());
            read_records(BufReader::new(file.take(size)), |record| {
                if let Record::Count(count) = record {
                    records.push(count);
                }
            })
            .with_context(|| format!("reading {}", segment.path.display()))?;
        }
        Ok(Counts { records, watched: Watched::load(&self.store)?.retained() })
    }

    /// The journal offset `store`'s counts have consumed: every line before it is counted.
    /// `None` when the store keeps no counts. Reads one small file, so it is cheap beside the
    /// [`CountStore`] that syncs.
    pub fn synced(store: &Path) -> anyhow::Result<Option<u64>> {
        let path = store.join(ACTIVITY_DIR).join(SYNCED_FILE);
        match fs::read_to_string(&path) {
            Ok(text) => Ok(Some(text.trim().parse().with_context(|| format!("reading {}", path.display()))?)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
        }
    }

    /// Stream `store`'s synced counts from logical byte `from` of `hours`, one whole block at
    /// a time: its count records, then the logical offset after it. Opens nothing for writing,
    /// so it is safe beside the [`CountStore`] that appends. Returns whether the store keeps
    /// counts at all. Counts shorter than `from` are being rebuilt, which reproduces the same
    /// bytes, so they read as nothing new yet. Counts dropped before `from` was reached are
    /// skipped.
    pub fn read_blocks(
        store: &Path,
        from: u64,
        mut each: impl FnMut(&[Count], u64) -> anyhow::Result<()>,
    ) -> anyhow::Result<bool> {
        let hours = store.join(ACTIVITY_DIR).join(HOURS_DIR);
        if !hours.is_dir() {
            return Ok(false);
        }
        let mut failure = None;
        for segment in list_segments(&hours)? {
            // A segment the archiver dropped meanwhile held only counts older than `from`.
            let Some(mut file) = open_if_exists(&segment.path)? else { continue };
            let size = file.metadata()?.len();
            if segment.start + size <= from {
                continue;
            }
            let skip = from.saturating_sub(segment.start);
            file.seek(SeekFrom::Start(skip))?;
            let (mut block, mut at) = (Vec::new(), segment.start + skip);
            read_records(BufReader::new(file.take(size - skip)), |record| {
                at += RECORD_BYTES as u64;
                match record {
                    Record::Count(count) => block.push(count),
                    Record::Trailer(_) if failure.is_none() => {
                        failure = each(&block, at).err();
                        block.clear();
                    }
                    Record::Trailer(_) => {}
                }
            })
            .with_context(|| format!("reading {}", segment.path.display()))?;
        }
        failure.map_or(Ok(true), Err)
    }
}

/// The segments in `hours`, oldest first, by the logical offset each file is named for.
fn list_segments(hours: &Path) -> anyhow::Result<Vec<Segment>> {
    let mut segments = Vec::new();
    for entry in fs::read_dir(hours).with_context(|| format!("listing {}", hours.display()))? {
        let path = entry?.path();
        let start = path.extension().filter(|extension| *extension == SEGMENT_EXTENSION).and_then(|_| {
            path.file_stem()?.to_str()?.parse().ok()
        });
        if let Some(start) = start {
            segments.push(Segment { start, path, newest: None });
        }
    }
    segments.sort_by_key(|segment| segment.start);
    Ok(segments)
}

impl Watched {
    /// `store`'s synced watched time, all of it; nothing before the first sync.
    pub fn load(store: &Path) -> anyhow::Result<Self> {
        let path = store.join(ACTIVITY_DIR).join(WATCHED_FILE);
        match fs::read(&path) {
            Ok(bytes) => Self::decode(&bytes),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
        }
    }
}

/// One tile per bit, for the canvas.
#[derive(Clone)]
struct TileSet(Box<[u64]>);

impl TileSet {
    fn new() -> Self {
        Self(vec![0; TILE_COUNT / BITS_PER_WORD as usize].into_boxed_slice())
    }

    /// Add `tile`; returns whether it was new.
    fn insert(&mut self, tile: u32) -> bool {
        let (word, bit) = ((tile / BITS_PER_WORD) as usize, 1 << (tile % BITS_PER_WORD));
        let new = self.0[word] & bit == 0;
        self.0[word] |= bit;
        new
    }

    fn remove(&mut self, tile: u32) {
        self.0[(tile / BITS_PER_WORD) as usize] &= !(1 << (tile % BITS_PER_WORD));
    }
}

/// Turns journal lines into `hours` blocks, one per hour of `seen_ms`.
#[derive(Clone)]
struct Blocks {
    seen: TileSet,
    /// The open block's hour: the latest `seen_ms` hour so far.
    hour: Option<Hour>,
    counts: BTreeMap<(Hour, u32), u32>,
    /// Tiles first seen in the open block, forgotten again if it is discarded.
    fresh: Vec<u32>,
}

impl Blocks {
    fn new() -> Self {
        Self { seen: TileSet::new(), hour: None, counts: BTreeMap::new(), fresh: Vec::new() }
    }

    fn see(&mut self, tile: u32) -> bool {
        let new = self.seen.insert(tile);
        if new {
            self.fresh.push(tile);
        }
        new
    }

    /// Count the revision whose journal line starts at `offset`. A line from a later hour
    /// first closes the open block into `out`.
    fn push(&mut self, revision: &Revision, offset: u64, out: &mut Vec<u8>) -> anyhow::Result<()> {
        ensure!((revision.tile as usize) < TILE_COUNT, "tile index {} is off the canvas", revision.tile);
        let seen = hour_of_ms(revision.seen_ms);
        if self.hour.is_some_and(|open| seen > open) {
            self.close(offset, out);
        }
        self.hour = Some(self.hour.map_or(seen, |open| open.max(seen)));
        let (hour, changes) = match self.see(revision.tile) {
            true => (seen, 0),
            false => (hour_of_ms(revision.modified_ms.map_or(revision.seen_ms, |m| m.min(revision.seen_ms))), 1),
        };
        *self.counts.entry((hour, revision.tile)).or_default() += changes;
        Ok(())
    }

    /// Write the open block and its trailer, `offset` being the journal offset after it.
    fn close(&mut self, offset: u64, out: &mut Vec<u8>) {
        for ((hour, tile), changes) in std::mem::take(&mut self.counts) {
            out.extend([hour, tile, changes].iter().flat_map(|word| word.to_le_bytes()));
        }
        out.extend(TRAILER.to_le_bytes());
        out.extend(offset.to_le_bytes());
        self.fresh.clear();
        self.hour = None;
    }

    /// Drop the open block, so the next sync counts its lines again.
    fn discard(&mut self) {
        for tile in self.fresh.drain(..) {
            self.seen.remove(tile);
        }
        self.counts.clear();
        self.hour = None;
    }
}

enum Record {
    Count(Count),
    /// The journal offset after the block this ends.
    Trailer(u64),
}

/// Stream `hours` records into `each`, stopping at a partial final record.
fn read_records(mut reader: impl Read, mut each: impl FnMut(Record)) -> io::Result<()> {
    let mut bytes = [0; RECORD_BYTES];
    loop {
        match reader.read_exact(&mut bytes) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::UnexpectedEof => return Ok(()),
            Err(error) => return Err(error),
        }
        let word = |i: usize| u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().unwrap());
        each(match word(0) {
            TRAILER => Record::Trailer(u64::from_le_bytes(bytes[4..].try_into().unwrap())),
            hour => Record::Count(Count { hour, tile: TileId::from_index(word(1)), changes: word(2) }),
        });
    }
}

/// Stream whole JSON lines into `each` with their offset, returning the bytes consumed. A
/// final line without its newline is still being written and is left for later.
fn for_each_line<T: DeserializeOwned>(
    mut reader: impl BufRead,
    mut each: impl FnMut(T, u64) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let (mut line, mut whole) = (Vec::new(), 0);
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if line.last() != Some(&b'\n') {
            return Ok(whole);
        }
        let at = || format!("line at byte {whole}");
        let record = serde_json::from_slice(&line).with_context(at)?;
        each(record, whole).with_context(at)?;
        whole += read as u64;
    }
}

fn open_if_exists(path: &Path) -> anyhow::Result<Option<File>> {
    match File::open(path) {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("opening {}", path.display())),
    }
}

/// Replace `path` through a synced temp file and a rename, so readers see the old or the new,
/// then sync its directory, so the new is there to stay before anything relies on it.
pub(crate) fn write_atomically(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    };
    write().with_context(|| format!("writing {}", path.display()))?;
    sync_dir(path.parent().expect("a file sits in a directory"))
}

/// Sync `dir`, so the entries made in it, by creating, renaming or deleting, survive a crash.
pub(crate) fn sync_dir(dir: &Path) -> anyhow::Result<()> {
    File::open(dir).and_then(|dir| dir.sync_all()).with_context(|| format!("syncing {}", dir.display()))
}
