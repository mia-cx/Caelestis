//! The journal file's layout, and reading it by logical offset.
//!
//! A journal never trimmed is plain JSON lines, one [`Revision`] each. Once trimmed
//! ([`BlobStore::trim_journal`](crate::BlobStore::trim_journal)), it starts with a header line,
//! `{"base":N,"state_bytes":K}`. The K bytes after it are the store's state when it was
//! trimmed: one line per tile holding an object, with its hash and validator and times of 0.
//! The lines after those are the journal from offset N on.
//!
//! Offsets into the journal are logical: they count every line ever appended, dropped ones
//! included, so an offset a reader saved (the encoder's, the activity counts') still names the
//! same line after a trim.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};

use crate::{JOURNAL_FILE, Revision, SYNCED_FILE};

/// A trimmed journal's first line.
#[derive(Serialize, Deserialize)]
pub(crate) struct Header {
    /// The logical offset of the first line after the state.
    pub base: u64,
    pub state_bytes: u64,
}

/// What every header line starts with; a revision line starts with `{"tile"`.
const HEADER_START: &[u8] = b"{\"base\":";

/// Where a journal file's parts sit: the state at bytes `state..head`, the lines from logical
/// offset `base` on at `head` and after. All zero for a journal never trimmed.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Layout {
    pub base: u64,
    pub state: u64,
    pub head: u64,
}

impl Layout {
    /// Read the layout from `file`'s header, if it has one. Moves the file's position.
    pub fn of(file: &File) -> anyhow::Result<Self> {
        let mut line = Vec::new();
        BufReader::new(file).read_until(b'\n', &mut line)?;
        if !line.starts_with(HEADER_START) || line.last() != Some(&b'\n') {
            return Ok(Self::default());
        }
        let Header { base, state_bytes } = serde_json::from_slice(&line).context("reading the header")?;
        let state = line.len() as u64;
        Ok(Self { base, state, head: state + state_bytes })
    }

    /// The layout of a file holding `header` and then its state.
    pub fn after(header: &Header, header_len: u64) -> Self {
        Self { base: header.base, state: header_len, head: header_len + header.state_bytes }
    }

    /// The file position of logical offset `offset`, which must be at least `base`.
    pub fn physical(self, offset: u64) -> u64 {
        offset - self.base + self.head
    }

    /// The logical offset at file position `position`, at least `head`.
    pub fn logical(self, position: u64) -> u64 {
        position - self.head + self.base
    }
}

/// The logical offsets the journal in store `root` spans: from its first kept line to its end,
/// a torn final line included. `None` before the store has a journal.
pub fn journal_span(root: &Path) -> anyhow::Result<Option<Range<u64>>> {
    let path = root.join(JOURNAL_FILE);
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
    };
    let layout = Layout::of(&file).with_context(|| format!("reading {}", path.display()))?;
    let len = file.metadata()?.len();
    Ok(Some(layout.base..layout.logical(len.max(layout.head))))
}

/// Stream the whole lines of store `root`'s journal from logical offset `from`, which must
/// start a line, to its end as last synced when this was called, into `each` with each line's
/// offset: a line a crash could still take back is never read. Returns the offset after the
/// last whole line. Fails if `from` is outside the journal: before its first kept line, which
/// a trim dropped, or past its end.
pub fn read_journal(
    root: &Path,
    from: u64,
    each: impl FnMut(Revision, u64) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    read_journal_lines(root, from, usize::MAX, each)
}

/// [`read_journal`], stopping after `limit` lines. The offset it returns starts the next line,
/// so a read from there carries on with nothing skipped or read twice.
pub fn read_journal_lines(
    root: &Path,
    from: u64,
    limit: usize,
    each: impl FnMut(Revision, u64) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    read_lines(&root.join(JOURNAL_FILE), from, || synced_end(root), limit, each)
}

/// The journal's logical end as of its last sync, from [`SYNCED_FILE`]; `None` when no store
/// has it open, so every line is synced. An empty file, which an older store could leave,
/// counts as an end every reader is already past.
fn synced_end(root: &Path) -> anyhow::Result<Option<u64>> {
    let path = root.join(SYNCED_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) if text.trim().is_empty() => Ok(Some(0)),
        Ok(text) => Ok(Some(text.trim().parse().with_context(|| format!("reading {}", path.display()))?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

/// [`read_journal`] from the file at `path`, stopping after `limit` lines and at the logical
/// offset `to` gives, if any. `to` is asked only once the file's length is known, so a line
/// appended in between, before an end that counts it is noted, is beyond the length read. An
/// end before `from`, which a crash can leave behind a reader's saved offset, reads nothing.
pub(crate) fn read_lines(
    path: &Path,
    from: u64,
    to: impl FnOnce() -> anyhow::Result<Option<u64>>,
    limit: usize,
    mut each: impl FnMut(Revision, u64) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let mut file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let layout = Layout::of(&file).with_context(|| format!("reading {}", path.display()))?;
    let len = layout.logical(file.metadata()?.len().max(layout.head));
    ensure!(
        from >= layout.base,
        "{} starts at byte {}, after byte {from}: the lines before it were dropped once encoded and counted",
        path.display(),
        layout.base,
    );
    ensure!(from <= len, "{} is shorter than byte {from}", path.display());
    let end = to()?.map_or(len, |to| to.clamp(from, len));
    file.seek(SeekFrom::Start(layout.physical(from)))?;
    let read = for_each_revision(BufReader::new(file.take(end - from)), limit, |revision, at| {
        each(revision, from + at)
    })
    .with_context(|| format!("reading {} from byte {from}", path.display()))?;
    Ok(from + read)
}

/// Stream the journal's whole lines into `each` with their offset from the reader's start,
/// returning their total length in bytes. Stops after `limit` lines. A final line without its
/// newline is a write torn by a crash, or one still being appended, and is skipped; any other
/// unreadable line is an error.
pub(crate) fn for_each_revision(
    mut reader: impl BufRead,
    limit: usize,
    mut each: impl FnMut(Revision, u64) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let (mut line, mut whole, mut number) = (Vec::new(), 0, 0_usize);
    loop {
        if number == limit {
            return Ok(whole);
        }
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 || line.last() != Some(&b'\n') {
            return Ok(whole);
        }
        number += 1;
        let revision = serde_json::from_slice(&line).with_context(|| format!("line {number}"))?;
        each(revision, whole).with_context(|| format!("line {number}"))?;
        whole += read as u64;
    }
}
