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

use crate::{HOUR_MS, Hour, TILE_COUNT, hour_of_ms};

/// The directory inside a store that holds the activity files.
pub const ACTIVITY_DIR: &str = "activity";
const JOURNAL: &str = "revisions.jsonl";
const WATCHED_SPANS: &str = "watched.jsonl";
const HOURS_FILE: &str = "hours.bin";
const WATCHED_FILE: &str = "watched.bin";
const RECORD_BYTES: usize = 12;
/// The first word of a block trailer; no real hour reaches it.
const TRAILER: u32 = u32::MAX;
const BITS_PER_WORD: u32 = u64::BITS;

/// Changes to one tile in one hour, as `hours.bin` stores them. `changes == 0` marks the hour
/// the tile was first seen.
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
    /// In `hours.bin` order; one `(hour, tile)` may appear in several records, to be summed.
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
    /// Count a store's whole journal in memory, writing nothing: for stores that must stay
    /// read-only. Unlike [`CountStore`], it includes the journal's last, still open hour.
    pub fn read_journal(store: &Path) -> anyhow::Result<Self> {
        let path = store.join(JOURNAL);
        let file = File::open(&path).with_context(|| format!("opening {}", path.display()))?;
        let (mut blocks, mut bytes) = (Blocks::new(), Vec::new());
        let whole = for_each_line(BufReader::new(file), |revision, at| {
            blocks.push(&revision, at, &mut bytes)
        })
        .with_context(|| format!("reading {}", path.display()))?;
        blocks.close(whole, &mut bytes);
        let mut records = Vec::new();
        read_records(&bytes[..], |record| {
            if let Record::Count(count) = record {
                records.push(count);
            }
        })?;
        Ok(Self { records, watched: Watched::read_spans(store)? })
    }
}

/// The activity counts of one store, appended from its journal by [`sync`](Self::sync).
/// Rebuilt from the journal when `hours.bin` is missing.
pub struct CountStore {
    store: PathBuf,
    dir: PathBuf,
    /// `hours.bin`, opened for appending.
    file: File,
    /// Length of `hours.bin` through its last trailer.
    len: u64,
    /// Journal offset after the last block in `hours.bin`.
    offset: u64,
    /// Which tiles `hours.bin` has seen.
    blocks: Blocks,
}

impl CountStore {
    /// Open `store`'s counts, creating `activity/` if needed, and trim whatever a crash left
    /// after the last whole block. Counts that run past the journal (a replaced journal) are
    /// dropped and rebuilt.
    pub fn open(store: &Path) -> anyhow::Result<Self> {
        let dir = store.join(ACTIVITY_DIR);
        fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
        let path = dir.join(HOURS_FILE);
        let file = OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .open(&path)
            .with_context(|| format!("opening {}", path.display()))?;

        let (mut blocks, mut len, mut offset, mut at) = (Blocks::new(), 0, 0, 0);
        read_records(BufReader::new(&file), |record| {
            at += RECORD_BYTES as u64;
            match record {
                Record::Count(count) => {
                    blocks.see(count.tile.index());
                }
                Record::Trailer(journal_offset) => {
                    blocks.fresh.clear();
                    (len, offset) = (at, journal_offset);
                }
            }
        })
        .with_context(|| format!("reading {}", path.display()))?;
        blocks.discard();

        let journal_len = open_if_exists(&store.join(JOURNAL))?
            .map_or(Ok(0), |journal| journal.metadata().map(|meta| meta.len()))?;
        if offset > journal_len {
            (blocks, len, offset) = (Blocks::new(), 0, 0);
        }
        if file.metadata()?.len() != len {
            file.set_len(len).with_context(|| format!("trimming {}", path.display()))?;
        }
        Ok(Self { store: store.to_owned(), dir, file, len, offset, blocks })
    }

    /// Append every hour the journal has finished since the last sync, then rewrite the
    /// watched time from `watched.jsonl`.
    pub fn sync(&mut self) -> anyhow::Result<()> {
        let path = self.store.join(JOURNAL);
        // Work on a copy, so a failed append leaves the seen tiles matching the file.
        let (mut blocks, mut bytes) = (self.blocks.clone(), Vec::new());
        if let Some(mut journal) = open_if_exists(&path)? {
            let len = journal.metadata()?.len();
            ensure!(self.offset <= len, "{} is shorter than its activity counts", path.display());
            journal.seek(SeekFrom::Start(self.offset))?;
            // Snapshot the length so a busy archiver can't extend this sync indefinitely.
            let base = self.offset;
            for_each_line(BufReader::new(journal.take(len - base)), |revision, at| {
                blocks.push(&revision, base + at, &mut bytes)
            })
            .with_context(|| format!("reading {} from byte {base}", path.display()))?;
            blocks.discard();
        }
        if let Some(trailer) = bytes.last_chunk::<8>() {
            let offset = u64::from_le_bytes(*trailer);
            if let Err(error) = self.file.write_all(&bytes).and_then(|()| self.file.sync_data()) {
                // Keep the file ending on a trailer; the next open trims it if this fails too.
                let _ = self.file.set_len(self.len);
                return Err(error).context("appending activity counts");
            }
            (self.len, self.offset, self.blocks) = (self.len + bytes.len() as u64, offset, blocks);
        }
        let watched = Watched::read_spans(&self.store)?;
        write_atomically(&self.dir.join(WATCHED_FILE), &watched.encode())
    }

    /// Everything synced so far.
    pub fn load(&self) -> anyhow::Result<Counts> {
        let path = self.dir.join(HOURS_FILE);
        let file = File::open(&path).with_context(|| format!("opening {}", path.display()))?;
        let mut records = Vec::new();
        read_records(BufReader::new(file.take(self.len)), |record| {
            if let Record::Count(count) = record {
                records.push(count);
            }
        })
        .with_context(|| format!("reading {}", path.display()))?;
        Ok(Counts { records, watched: Watched::load(&self.store)? })
    }

    /// Stream `store`'s synced counts from byte `from` of `hours.bin`, one whole block at a
    /// time: its count records, then the byte offset after it. Opens nothing for writing, so
    /// it is safe beside the [`CountStore`] that appends. Returns whether the store keeps
    /// counts at all. A file shorter than `from` is being rebuilt, which reproduces the same
    /// bytes, so it reads as nothing new yet.
    pub fn read_blocks(
        store: &Path,
        from: u64,
        mut each: impl FnMut(&[Count], u64) -> anyhow::Result<()>,
    ) -> anyhow::Result<bool> {
        let path = store.join(ACTIVITY_DIR).join(HOURS_FILE);
        let Some(mut file) = open_if_exists(&path)? else {
            return Ok(false);
        };
        let len = file.metadata()?.len();
        if len <= from {
            return Ok(true);
        }
        file.seek(SeekFrom::Start(from))?;
        let (mut block, mut at, mut failure) = (Vec::new(), from, None);
        read_records(BufReader::new(file.take(len - from)), |record| {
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
        .with_context(|| format!("reading {}", path.display()))?;
        failure.map_or(Ok(true), Err)
    }
}

impl Watched {
    /// `store`'s synced watched time; nothing before the first sync.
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

/// Turns journal lines into `hours.bin` blocks, one per hour of `seen_ms`.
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

/// Stream `hours.bin` records into `each`, stopping at a partial final record.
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

/// Replace `path` through a synced temp file and a rename, so readers see the old or the new.
pub(crate) fn write_atomically(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    };
    write().with_context(|| format!("writing {}", path.display()))
}
