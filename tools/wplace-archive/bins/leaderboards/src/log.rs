//! The records on disk: append-only, compressed JSON lines that survive a crash mid-write.
//! `docs/leaderboards.md` describes the format for readers.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::board::Board;
use crate::clock::{day_start, rfc3339};
use crate::frames::{FRAME_BYTES, append_frame, push, recover};

/// The days' files, `<day>.jsonl.zst`, inside the log's directory.
pub const DAYS_DIR: &str = "days";
pub const PICTURES_FILE: &str = "pictures.jsonl.zst";
pub const DAY_SUFFIX: &str = ".jsonl.zst";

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
    #[serde(default)]
    rows: Vec<Value>,
}

/// A line of the pictures' file: a data URL and what it hashes to.
#[derive(Serialize, Deserialize)]
pub struct Picture {
    pub hash: String,
    pub picture: String,
}

/// An alliance's last appearance in an answer.
#[derive(Clone, Copy, Debug, Default)]
pub struct Sighting {
    pub at: u64,
    /// The version of its picture then, 0 without one.
    pub picture: u64,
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
    /// The alliances on any board answered since yesterday, or since the log was opened.
    sightings: HashMap<u32, Sighting>,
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
        let (mut answered, mut sightings) = (HashMap::new(), HashMap::new());
        let mut names: Vec<_> = fs::read_dir(&days)?.map(|entry| Ok(entry?.file_name())).collect::<std::io::Result<_>>()?;
        names.retain(|name| name.to_string_lossy().ends_with(DAY_SUFFIX));
        names.sort();
        for name in names.iter().rev().take(2) {
            recover(&days.join(name), |line| {
                let line: Line = serde_json::from_slice(line)?;
                if let Line { board: Some(board), at, error: None, rows } = line {
                    rows.iter().for_each(|row| see(&mut sightings, &board, at, row));
                    if at >= today {
                        let last = answered.entry(board).or_default();
                        *last = at.max(*last);
                    }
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
            sightings,
            _lock: lock,
        })
    }

    /// When `board` was last asked with an answer, in Unix milliseconds; 0 if not today.
    pub fn answered(&self, board: Board) -> u64 {
        self.answered.get(&board.to_string()).copied().unwrap_or(0)
    }

    /// Each alliance on a board answered since yesterday, or since the log was opened.
    pub fn sightings(&self) -> HashMap<u32, Sighting> {
        self.sightings.clone()
    }

    /// Record `body`, `board`'s answer to a request sent at `at` that took `ms`, storing each
    /// picture once. Returns whether it was a leaderboard; if not, nothing is recorded.
    pub fn answer(&mut self, board: Board, at: u64, ms: u64, body: &[u8]) -> anyhow::Result<bool> {
        let Ok(mut rows) = serde_json::from_slice::<Vec<Value>>(body) else {
            return Ok(false);
        };
        let board = board.to_string();
        for row in &mut rows {
            see(&mut self.sightings, &board, at, row);
            let Some(picture) = row.get_mut("picture") else { continue };
            if let Value::String(data) = picture {
                let hash = blake3::hash(data.as_bytes()).to_hex()[..32].to_owned();
                if self.pictures.insert(hash.clone()) {
                    push(&mut self.new_pictures, &Picture { hash: hash.clone(), picture: std::mem::take(data) })?;
                }
                *picture = Value::String(hash);
            }
        }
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

/// Note the alliance in `row` of `board`: its own on a board of alliances, else its player's.
fn see(sightings: &mut HashMap<u32, Sighting>, board: &str, at: u64, row: &Value) {
    let of_alliances = board.starts_with("alliance/") || board.starts_with("region/alliances/");
    let number = |field| row.get(field).and_then(Value::as_u64).unwrap_or(0);
    let alliance = number(if of_alliances { "id" } else { "allianceId" });
    if let Ok(alliance @ 1..) = u32::try_from(alliance) {
        let sighting = sightings.entry(alliance).or_default();
        let picture = sighting.picture.max(number("pictureVersionId"));
        *sighting = Sighting { at: sighting.at.max(at), picture };
    }
}
