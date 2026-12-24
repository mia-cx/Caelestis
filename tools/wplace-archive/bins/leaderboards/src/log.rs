//! The records on disk: append-only, compressed JSON lines that survive a crash mid-write.
//! `docs/leaderboards.md` describes the format for readers.
//!
//! Lines collect in memory and go out as one zstd frame with a checksum, synced before anything
//! counts on it. Frames simply follow each other, which every zstd reader takes as one stream.
//! A crash can only tear the last frame of a file; opening the log moves such a tail into a
//! `.torn` file beside it, so appends always follow a whole frame and nothing is deleted.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zstd::bulk::Compressor;
use zstd::stream::read::Decoder;
use zstd::zstd_safe::CParameter;

use crate::board::Board;
use crate::clock::{day_start, rfc3339};

/// The days' files, `<day>.jsonl.zst`, inside the log's directory.
const DAYS_DIR: &str = "days";
const PICTURES_FILE: &str = "pictures.jsonl.zst";
const DAY_SUFFIX: &str = ".jsonl.zst";
const LEVEL: i32 = 12;
/// Lines waiting for their frame go out once they reach this, or when a sweep ends.
const FRAME_BYTES: usize = 4 * 1024 * 1024;

/// One board's answer.
#[derive(Serialize)]
struct Answer<'a> {
    board: &'a str,
    at: u64,
    ms: u64,
    rows: Vec<Value>,
}

/// A board that was asked for, or due, and has no answer.
#[derive(Serialize)]
struct Gap<'a> {
    board: &'a str,
    at: u64,
    error: &'a str,
}

/// A finished sweep over many boards.
#[derive(Clone, Debug, Serialize)]
pub struct Sweep {
    /// `worldwide`, `hourly` or `closing`.
    pub sweep: &'static str,
    pub at: u64,
    pub ms: u64,
    pub boards: usize,
    pub answered: usize,
    /// Archiver stores that couldn't be read, so regions painted there may be missing.
    #[serde(skip_serializing_if = "is_zero")]
    pub unread_stores: usize,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// What a restart reads back from a line.
#[derive(Deserialize)]
struct Line {
    board: Option<String>,
    at: u64,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Picture {
    hash: String,
    picture: String,
}

/// The records under one directory, open for appending by one process at a time.
pub struct Log {
    dir: PathBuf,
    /// The day the waiting lines belong to.
    day: u64,
    lines: Vec<u8>,
    new_pictures: Vec<u8>,
    /// Every picture stored or waiting, by hash.
    pictures: HashSet<String>,
    /// When each board was last asked with an answer, today.
    answered: HashMap<String, u64>,
    _lock: File,
}

impl Log {
    /// Open the records in `dir`, set aside what a crash tore, and read back which boards
    /// were answered on the day of `now`.
    pub fn open(dir: &Path, now: u64) -> anyhow::Result<Self> {
        let days = dir.join(DAYS_DIR);
        fs::create_dir_all(&days).with_context(|| format!("creating {}", days.display()))?;
        let lock = File::create(dir.join("lock"))?;
        lock.try_lock().with_context(|| format!("{} is in use", dir.display()))?;

        let mut pictures = HashSet::new();
        recover(&dir.join(PICTURES_FILE), |line| {
            pictures.insert(serde_json::from_slice::<Picture>(line)?.hash);
            Ok(())
        })?;
        // Answers asked for just before midnight can be written just after, so the last two
        // days' files are the ones a crash may have torn.
        let today = day_start(now);
        let mut answered = HashMap::new();
        let mut names: Vec<_> = fs::read_dir(&days)?.map(|entry| Ok(entry?.file_name())).collect::<std::io::Result<_>>()?;
        names.retain(|name| name.to_string_lossy().ends_with(DAY_SUFFIX));
        names.sort();
        for name in names.iter().rev().take(2) {
            recover(&days.join(name), |line| {
                let line: Line = serde_json::from_slice(line)?;
                if let Line { board: Some(board), at, error: None } = line && at >= today {
                    let last = answered.entry(board).or_default();
                    *last = at.max(*last);
                }
                Ok(())
            })?;
        }
        Ok(Self {
            dir: dir.to_owned(),
            day: today,
            lines: Vec::new(),
            new_pictures: Vec::new(),
            pictures,
            answered,
            _lock: lock,
        })
    }

    /// When `board` was last asked with an answer, in Unix milliseconds; 0 if not today.
    pub fn answered(&self, board: Board) -> u64 {
        self.answered.get(&board.to_string()).copied().unwrap_or(0)
    }

    /// Record `body`, `board`'s answer to a request sent at `at` that took `ms`, storing each
    /// picture once. Returns whether it was a leaderboard; if not, nothing is recorded.
    pub fn answer(&mut self, board: Board, at: u64, ms: u64, body: &[u8]) -> anyhow::Result<bool> {
        let Ok(mut rows) = serde_json::from_slice::<Vec<Value>>(body) else {
            return Ok(false);
        };
        for row in &mut rows {
            let Some(picture) = row.get_mut("picture") else { continue };
            if let Value::String(data) = picture {
                let hash = blake3::hash(data.as_bytes()).to_hex()[..32].to_owned();
                if self.pictures.insert(hash.clone()) {
                    push(&mut self.new_pictures, &Picture { hash: hash.clone(), picture: std::mem::take(data) })?;
                }
                *picture = Value::String(hash);
            }
        }
        let board = board.to_string();
        self.line(at, &Answer { board: &board, at, ms, rows })?;
        self.answered.insert(board, at);
        Ok(true)
    }

    /// Record that `board` has no answer as of `at`, and why.
    pub fn gap(&mut self, board: Board, at: u64, error: &str) -> anyhow::Result<()> {
        self.line(at, &Gap { board: &board.to_string(), at, error })
    }

    /// Record a finished sweep, and make everything so far durable.
    pub fn sweep(&mut self, sweep: &Sweep) -> anyhow::Result<()> {
        self.line(sweep.at, sweep)?;
        self.flush()
    }

    /// Add a line to the file of the day `at` falls in.
    fn line(&mut self, at: u64, line: &impl Serialize) -> anyhow::Result<()> {
        let day = day_start(at);
        if day != self.day {
            self.flush()?;
            self.day = day;
            self.answered.retain(|_, at| *at >= day);
        }
        push(&mut self.lines, line)?;
        if self.lines.len() >= FRAME_BYTES { self.flush() } else { Ok(()) }
    }

    /// Write and sync every waiting line. Pictures go first, so a line never names a picture
    /// that isn't stored.
    pub fn flush(&mut self) -> anyhow::Result<()> {
        append_frame(&self.dir.join(PICTURES_FILE), &mut self.new_pictures)?;
        let name = format!("{}{DAY_SUFFIX}", &rfc3339(self.day)[..10]);
        append_frame(&self.dir.join(DAYS_DIR).join(name), &mut self.lines)
    }
}

fn push(lines: &mut Vec<u8>, line: &impl Serialize) -> anyhow::Result<()> {
    serde_json::to_writer(&mut *lines, line)?;
    lines.push(b'\n');
    Ok(())
}

/// Append `lines` to the file at `path` as one frame, sync it, and empty `lines`.
fn append_frame(path: &Path, lines: &mut Vec<u8>) -> anyhow::Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    let mut compressor = Compressor::new(LEVEL)?;
    compressor.set_parameter(CParameter::ChecksumFlag(true))?;
    let frame = compressor.compress(lines)?;
    let new = !path.exists();
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .with_context(|| format!("opening {}", path.display()))?;
    file.write_all(&frame).and_then(|()| file.sync_data()).with_context(|| format!("appending to {}", path.display()))?;
    if new {
        File::open(path.parent().expect("the file is in a directory"))?.sync_all()?;
    }
    lines.clear();
    Ok(())
}

/// Pass each line of the file at `path` to `each`, frame by frame, and move whatever follows
/// the last whole frame to `<path>.torn`. A missing file has no lines.
fn recover(path: &Path, mut each: impl FnMut(&[u8]) -> anyhow::Result<()>) -> anyhow::Result<()> {
    let file = match OpenOptions::new().read(true).write(true).open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
    };
    let mut reader = BufReader::new(&file);
    let mut frame = Vec::new();
    let mut whole = 0;
    while !reader.fill_buf()?.is_empty() {
        frame.clear();
        let decoded = Decoder::with_buffer(&mut reader)?.single_frame().read_to_end(&mut frame);
        if decoded.is_err() || frame.last() != Some(&b'\n') {
            break;
        }
        for line in frame.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
            each(line).with_context(|| format!("reading {}", path.display()))?;
        }
        whole = reader.stream_position()?;
    }
    let len = file.metadata()?.len();
    ensure!(whole <= len, "{} shrank while it was read", path.display());
    if whole == len {
        return Ok(());
    }
    let mut torn_path = path.as_os_str().to_owned();
    torn_path.push(".torn");
    eprintln!("{}: setting aside {} bytes a crash tore", path.display(), len - whole);
    reader.seek(SeekFrom::Start(whole))?;
    let mut torn = OpenOptions::new().create(true).append(true).open(&torn_path)?;
    std::io::copy(&mut reader, &mut torn)?;
    torn.sync_all()?;
    file.set_len(whole)?;
    file.sync_all()?;
    Ok(())
}
