//! The alliances' records on disk, beside the leaderboards' in the same directory:
//! `alliances/<day>.jsonl.zst` and the pictures they name, `images/<hash>.png`.
//! `docs/leaderboards.md` describes both for readers.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, Permissions};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::clock::{day_start, rfc3339};
use crate::frames::{FRAME_BYTES, append_frame, push, recover};
use crate::log::DAY_SUFFIX;

pub const ALLIANCES_DIR: &str = "alliances";
pub const IMAGES_DIR: &str = "images";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// One line of a day's file. `Pin`, `Profile` and `Canvas` are Wplace's own answers, with every
/// field it sent; a reader names types holding only the fields it wants.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Line<Pin = Value, Profile = Value, Canvas = Value> {
    /// Every headquarters on the map, as changes since the sweep before.
    Sweep {
        /// Those new or changed, or with `all`, every one there is.
        headquarters: Vec<Pin>,
        all: bool,
        /// Alliances whose headquarters is off the map since the sweep before.
        gone: Vec<u32>,
        at: u64,
        ms: u64,
        requests: usize,
    },
    /// An alliance's profile, its headquarters' state when it has one, and its pictures.
    Profile { alliance: u32, at: u64, profile: Profile, canvas: Option<Canvas>, images: Images },
    /// An alliance that no longer exists.
    Gone { alliance: u32, at: u64, gone: bool },
    /// An alliance, or without one a headquarters sweep, that was due and has no answer.
    Gap { alliance: Option<u32>, at: u64, error: String },
}

/// An alliance's pictures as last fetched.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Images {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture: Option<Image>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner: Option<Image>,
    /// The headquarters' canvas.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canvas: Option<Image>,
}

/// A picture at one of Wplace's versions of it, stored as `images/<hash>.png`.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Image {
    pub v: u64,
    pub hash: String,
}

/// What the records last say of an alliance.
#[derive(Clone, Debug, Default)]
pub struct Known {
    /// When its profile was last answered.
    pub at: u64,
    pub images: Images,
}

/// The alliances' records, open for appending. The [`Log`](crate::log::Log) of the same
/// directory holds the lock on both.
pub struct AllianceLog {
    dir: PathBuf,
    day: u64,
    lines: Vec<u8>,
    /// Whether the last write failed, so the day's file may end in part of a frame.
    torn: bool,
    known: HashMap<u32, Known>,
    /// Alliances whose headquarters changed since their profile was recorded.
    changed: HashSet<u32>,
    /// The alliances recorded by earlier runs, and when.
    restored: HashMap<u32, u64>,
    /// Every headquarters in the last sweep; `None` before this run's first.
    pins: Option<BTreeMap<u32, Value>>,
    /// When the last whole sweep started.
    swept: u64,
}

impl AllianceLog {
    /// Open the records in `dir`, set aside what a crash tore, and read back what the last two
    /// days say of each alliance.
    pub fn open(dir: &Path, now: u64) -> anyhow::Result<Self> {
        let days = dir.join(ALLIANCES_DIR);
        for dir in [&days, &dir.join(IMAGES_DIR)] {
            fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        }
        let mut names: Vec<_> = fs::read_dir(&days)?.map(|entry| Ok(entry?.file_name())).collect::<std::io::Result<_>>()?;
        names.retain(|name| name.to_string_lossy().ends_with(DAY_SUFFIX));
        names.sort();
        let (mut known, mut changed, mut swept) = (HashMap::<u32, Known>::new(), HashSet::new(), 0);
        for name in names.iter().skip(names.len().saturating_sub(2)) {
            recover(&days.join(name), |line| {
                match serde_json::from_slice(line)? {
                    Line::<Value>::Sweep { at, all, headquarters, gone, .. } => {
                        swept = swept.max(at);
                        if !all {
                            changed.extend(headquarters.iter().filter_map(|pin| id(pin, "allianceId")).chain(gone));
                        }
                    }
                    Line::Profile { alliance, at, images, .. } => {
                        known.insert(alliance, Known { at, images });
                        changed.remove(&alliance);
                    }
                    Line::Gone { alliance, .. } => {
                        known.remove(&alliance);
                        changed.remove(&alliance);
                    }
                    Line::Gap { .. } => {}
                }
                Ok(())
            })?;
        }
        let restored = known.iter().map(|(&id, known)| (id, known.at)).collect();
        Ok(Self {
            dir: dir.to_owned(),
            day: day_start(now),
            lines: Vec::new(),
            torn: false,
            known,
            changed,
            restored,
            pins: None,
            swept,
        })
    }

    pub fn known(&self) -> &HashMap<u32, Known> {
        &self.known
    }

    /// The alliances whose headquarters came, changed or left since their profile was recorded.
    pub fn changed(&self) -> &HashSet<u32> {
        &self.changed
    }

    /// The alliances recorded by earlier runs, and when each last was.
    pub fn restored(&self) -> &HashMap<u32, u64> {
        &self.restored
    }

    /// The alliances with a headquarters in this run's last sweep.
    pub fn pinned(&self) -> impl Iterator<Item = &u32> {
        self.pins.iter().flat_map(BTreeMap::keys)
    }

    pub fn swept(&self) -> u64 {
        self.swept
    }

    /// Record a whole sweep of `requests` requests that found `pins`, and make it durable.
    pub fn sweep(&mut self, at: u64, ms: u64, requests: usize, pins: BTreeMap<u32, Value>) -> anyhow::Result<()> {
        let all = self.pins.is_none();
        let before = self.pins.take().unwrap_or_default();
        let gone: Vec<_> = before.keys().filter(|id| !pins.contains_key(id)).copied().collect();
        let changed: Vec<_> = pins.iter().filter(|(id, pin)| before.get(id) != Some(pin)).collect();
        if !all {
            self.changed.extend(changed.iter().map(|(id, _)| **id).chain(gone.iter().copied()));
        }
        let headquarters = changed.into_iter().map(|(_, pin)| pin).collect();
        let line = Line::<_, (), ()>::Sweep { headquarters, all, gone, at, ms, requests };
        self.line(at, &line)?;
        self.pins = Some(pins);
        self.swept = at;
        self.flush()
    }

    /// Record an alliance's answers. Its images must be [stored](store_image) already.
    pub fn profile(&mut self, alliance: u32, at: u64, profile: Value, canvas: Option<Value>, images: Images) -> anyhow::Result<()> {
        let known = Known { at, images: images.clone() };
        self.line(at, &Line::<Value>::Profile { alliance, at, profile, canvas, images })?;
        self.known.insert(alliance, known);
        self.changed.remove(&alliance);
        Ok(())
    }

    pub fn gone(&mut self, alliance: u32, at: u64) -> anyhow::Result<()> {
        self.line(at, &Line::<Value>::Gone { alliance, at, gone: true })?;
        self.known.remove(&alliance);
        self.changed.remove(&alliance);
        Ok(())
    }

    pub fn gap(&mut self, alliance: Option<u32>, at: u64, error: String) -> anyhow::Result<()> {
        self.line(at, &Line::<Value>::Gap { alliance, at, error })
    }

    /// Add a line to the file of the day `at` falls in.
    fn line(&mut self, at: u64, line: &impl Serialize) -> anyhow::Result<()> {
        if day_start(at) != self.day {
            self.flush()?;
            self.day = day_start(at);
        }
        push(&mut self.lines, line)?;
        if self.lines.len() >= FRAME_BYTES { self.flush() } else { Ok(()) }
    }

    /// Write and sync every waiting line. After a failure they wait for the next call, which
    /// first sets aside what the failed write left: nothing behind a torn frame can be read.
    pub fn flush(&mut self) -> anyhow::Result<()> {
        let path = day_path(&self.dir, &rfc3339(self.day)[..10]);
        if self.torn {
            recover(&path, |_| Ok(()))?;
        }
        let written = append_frame(&path, &mut self.lines);
        self.torn = written.is_err();
        written
    }
}

/// The id in `field` of one of Wplace's answers.
pub(crate) fn id(of: &Value, field: &str) -> Option<u32> {
    u32::try_from(of.get(field)?.as_u64()?).ok()
}

/// The alliances' file of `day` (`2026-12-26`) among the records in `dir`.
pub fn day_path(dir: &Path, day: &str) -> PathBuf {
    dir.join(ALLIANCES_DIR).join(format!("{day}{DAY_SUFFIX}"))
}

pub fn image_path(dir: &Path, hash: &str) -> PathBuf {
    dir.join(IMAGES_DIR).join(format!("{hash}.png"))
}

/// Store `png` among the records in `dir`, once and durably, and return its hash: the first 32
/// hex digits of its blake3. `None` if it isn't a PNG.
pub fn store_image(dir: &Path, png: &[u8]) -> anyhow::Result<Option<String>> {
    if !png.starts_with(PNG) {
        return Ok(None);
    }
    let hash = blake3::hash(png).to_hex()[..32].to_owned();
    let path = image_path(dir, &hash);
    if !path.exists() {
        // Another profile, or the backfill, may be storing the same picture, so each save has a file
        // of its own. The publisher only needs to read it.
        let context = || format!("storing {}", path.display());
        let mut file = tempfile::Builder::new()
            .suffix(".new")
            .permissions(Permissions::from_mode(0o644))
            .tempfile_in(dir.join(IMAGES_DIR))
            .with_context(context)?;
        file.write_all(png).and_then(|()| file.as_file().sync_all()).with_context(context)?;
        file.persist(&path).with_context(context)?;
        File::open(dir.join(IMAGES_DIR))?.sync_all()?;
    }
    Ok(Some(hash))
}
