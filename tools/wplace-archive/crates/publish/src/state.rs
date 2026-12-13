//! The uploader's local copy of a destination's index, kept in the timelapse directory under
//! `.publish-<destination>/`: the manifest last uploaded, and a record per index chunk and
//! for the trends that adds to the remote one each local file's size, modification time and
//! checksum as uploaded. It knows where every byte of the destination is, including the
//! segments deleted locally once uploaded, so an upload never lists the bucket.
//!
//! An upload stages the records it changes in `pending/`, marks them ready with its upload
//! number, writes the remote manifest, then installs them. A crash between the manifest and
//! the install is settled at the next start by reading the remote manifest back: if it has the
//! staged upload number, the staged records are installed, otherwise dropped.
//!
//! The records staged with a manifest include the packs it stops keeping, to delete once it
//! is up. The deletes run after the install, and the packs they fail on stay recorded, to be
//! tried again by the next upload.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::Context;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use wpa_codec::pack::{Chunk, ChunkId, ChunkPage, Location, PackedManifest, PackedSegment};

use crate::remote::Remote;

const MANIFEST: &str = "manifest.json";
const CHUNKS: &str = "chunks";
const TRENDS: &str = "trends.json";
/// The packs no manifest keeps that a delete has yet to remove.
const DELETES: &str = "deletes.json";
const PENDING: &str = "pending";
/// In `pending/`, the upload number the staged records belong to, once all are staged.
const READY: &str = "ready";
/// The upload records of format 3, which this state replaces.
const LEGACY: &str = ".publish-uploaded";

/// A local file as uploaded: its size, modification time (Unix nanoseconds) and checksum; for
/// a segment that went up cut at the archive's end, that end; and for a segment, what the
/// destination's copy holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Stamp {
    pub len: u64,
    pub modified_ns: u64,
    pub hash: String,
    /// The upload kept only the segment's events up to this time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut: Option<u64>,
    /// `None` for a trend file, and for a segment recorded before segments went up in parts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published: Option<Published>,
}

/// What the destination's copy of a segment holds, so an upload sends only the events added
/// to it since.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Published {
    /// How many of the file's events, the first, it holds.
    pub events: u64,
    /// The checksum of the keyframe time and those events as encoded: a file whose first
    /// events check the same is the segment with events added, however its keyframe was
    /// re-encoded since.
    pub hash: String,
    /// The bytes of its header and keyframe, which its first part starts with; `None` for a
    /// copy sent before segments went up in parts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<u64>,
}

impl Stamp {
    pub fn stat(&self) -> (u64, u64) {
        (self.len, self.modified_ns)
    }
}

/// Where one uploaded file is, and the local file it was, if it was read from this directory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FileRecord {
    pub at: Location,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<Stamp>,
}

/// A remote index chunk, with what the local files were.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ChunkRecord {
    pub pages: Vec<PageRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PageRecord {
    pub x: u16,
    pub y: u16,
    /// The size and modification time of the `index.json` the times were read from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<(u64, u64)>,
    pub segments: Vec<SegmentRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SegmentRecord {
    /// Keyframe and last event time.
    pub time: [u64; 2],
    /// Where its header, keyframe and first events are, and the local file.
    #[serde(flatten)]
    pub file: FileRecord,
    /// Where the events after those are, in order ([`PackedSegment::frames`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<Location>,
}

impl ChunkRecord {
    /// The chunk as published, at `level`: without the segments above level 0 playback
    /// can't reach ([`unreachable`]).
    pub fn remote(&self, level: u8) -> Chunk {
        let pages = self.pages.iter().map(|page| {
            let times: Vec<[u64; 2]> = page.segments.iter().map(|s| s.time).collect();
            let segments = page.segments.iter().enumerate();
            let reached = segments.filter(|&(n, _)| !unreachable(level, &times, n));
            ChunkPage {
                x: page.x,
                y: page.y,
                segments: reached
                    .map(|(_, s)| PackedSegment {
                        start_ms: s.time[0],
                        end_ms: s.time[1],
                        at: s.file.at,
                        frames: s.frames.clone(),
                    })
                    .collect(),
            }
        });
        Chunk {
            pages: pages.collect(),
        }
    }

    /// Whether the destination may still name a segment of it at `level` playback can't
    /// reach: one whose record points somewhere, as before such segments went unpublished.
    pub fn names_unreachable(&self, level: u8) -> bool {
        self.pages.iter().any(|page| {
            let times: Vec<[u64; 2]> = page.segments.iter().map(|s| s.time).collect();
            let mut segments = page.segments.iter().enumerate();
            segments.any(|(n, s)| unreachable(level, &times, n) && s.file.at != NOWHERE)
        })
    }

    /// A record of a published chunk, knowing nothing of local files.
    pub fn from_remote(chunk: Chunk) -> Self {
        let pages = chunk.pages.into_iter().map(|page| PageRecord {
            x: page.x,
            y: page.y,
            index: None,
            segments: page
                .segments
                .into_iter()
                .map(|s| SegmentRecord {
                    time: [s.start_ms, s.end_ms],
                    file: FileRecord {
                        at: s.at,
                        file: None,
                    },
                    frames: s.frames,
                })
                .collect(),
        });
        Self {
            pages: pages.collect(),
        }
    }
}

/// Where the record of a segment the destination doesn't name ([`unreachable`]) says it is.
pub(crate) const NOWHERE: Location = Location {
    pack: 0,
    offset: 0,
    len: 0,
};

/// Whether segment `n` of a page at `level` whose segments have keyframe and last event times
/// `times` is one playback never shows: a closed segment above level 0 that the next starts
/// at the same time as. A reader at a time plays the last segment starting at or before it,
/// so the next always wins. The encoder made such segments when a page took a state per
/// child change at one time; their bytes are better freed. Level 0 keeps every one: it is the
/// record the levels above are rebuilt from.
pub(crate) fn unreachable(level: u8, times: &[[u64; 2]], n: usize) -> bool {
    level > 0 && times.get(n + 1).is_some_and(|next| next[0] <= times[n][0])
}

/// Each trend file uploaded, by path under `trends/`.
pub(crate) type TrendRecords = BTreeMap<String, FileRecord>;

/// The local copy of one destination's index.
pub(crate) struct State {
    root: PathBuf,
}

impl State {
    /// The state of `dir`'s uploads to the destination `identity` names, created empty if
    /// there is none. Format 3's upload records in `dir` are deleted then: they name objects
    /// format 4 no longer reads.
    pub fn open(dir: &Path, identity: &str) -> anyhow::Result<Self> {
        let name = format!(
            ".publish-{}",
            &blake3::hash(identity.as_bytes()).to_hex()[..12]
        );
        let root = dir.join(name);
        if !root.exists() {
            for entry in fs::read_dir(dir).with_context(|| format!("reading {}", dir.display()))? {
                let path = entry?.path();
                if path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with(LEGACY))
                {
                    fs::remove_file(&path)
                        .with_context(|| format!("deleting {}", path.display()))?;
                }
            }
        }
        fs::create_dir_all(root.join(CHUNKS))
            .with_context(|| format!("creating {}", root.display()))?;
        Ok(Self { root })
    }

    /// The manifest last uploaded; `None` before the first upload.
    pub fn manifest(&self) -> anyhow::Result<Option<PackedManifest>> {
        read(&self.root.join(MANIFEST))
    }

    /// The chunks recorded, in no order.
    pub fn chunk_ids(&self) -> anyhow::Result<Vec<ChunkId>> {
        let dir = self.root.join(CHUNKS);
        let mut ids = Vec::new();
        for entry in fs::read_dir(&dir).with_context(|| format!("reading {}", dir.display()))? {
            let name = entry?.file_name();
            let Some(key) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
                continue;
            };
            ids.extend(ChunkId::parse(&key.replace('-', "/")));
        }
        Ok(ids)
    }

    /// The record of chunk `id`; empty if it has none.
    pub fn chunk(&self, id: ChunkId) -> anyhow::Result<ChunkRecord> {
        Ok(read(&self.root.join(chunk_path(id)))?.unwrap_or_default())
    }

    pub fn trends(&self) -> anyhow::Result<TrendRecords> {
        Ok(read(&self.root.join(TRENDS))?.unwrap_or_default())
    }

    /// The packs no manifest keeps that are still to be deleted.
    pub fn deletes(&self) -> anyhow::Result<Vec<u64>> {
        Ok(read(&self.root.join(DELETES))?.unwrap_or_default())
    }

    /// Record `packs` as the packs still to be deleted.
    pub fn set_deletes(&self, packs: &[u64]) -> anyhow::Result<()> {
        let path = self.root.join(DELETES);
        let temp = path.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec(packs)?)
            .with_context(|| format!("writing {}", temp.display()))?;
        fs::rename(&temp, &path).with_context(|| format!("writing {}", path.display()))
    }

    /// Start staging the next records, dropping any left staged.
    pub fn stage(&self) -> anyhow::Result<Staging> {
        let dir = self.root.join(PENDING);
        remove_dir(&dir)?;
        fs::create_dir_all(dir.join(CHUNKS))
            .with_context(|| format!("creating {}", dir.display()))?;
        Ok(Staging {
            root: self.root.clone(),
            paths: Vec::new(),
        })
    }

    /// Settle records a crash left staged: install them if the destination's manifest is the
    /// one they were staged for, otherwise drop them.
    pub async fn recover(&self, remote: &Remote<'_>) -> anyhow::Result<()> {
        let pending = self.root.join(PENDING);
        let Some(upload) = read::<u64>(&pending.join(READY))? else {
            return remove_dir(&pending);
        };
        let uploaded = remote
            .manifest()
            .await?
            .is_some_and(|manifest| manifest.upload == upload);
        if !uploaded {
            return remove_dir(&pending);
        }
        let mut paths = Vec::new();
        list_files(&pending, "", &mut paths)?;
        paths.retain(|path| path != READY);
        // The manifest goes last, as when first installed.
        paths.sort_by_key(|path| path == MANIFEST);
        Staging {
            root: self.root.clone(),
            paths,
        }
        .install()
    }
}

/// Records staged for the next install.
pub(crate) struct Staging {
    root: PathBuf,
    /// Paths staged, relative to the state's root.
    paths: Vec<String>,
}

impl Staging {
    pub fn chunk(&mut self, id: ChunkId, record: &ChunkRecord) -> anyhow::Result<()> {
        self.write(chunk_path(id), record)
    }

    pub fn trends(&mut self, records: &TrendRecords) -> anyhow::Result<()> {
        self.write(TRENDS.to_owned(), records)
    }

    /// The packs to delete once the staged manifest is up.
    pub fn deletes(&mut self, packs: &[u64]) -> anyhow::Result<()> {
        self.write(DELETES.to_owned(), &packs)
    }

    pub fn manifest(&mut self, manifest: &PackedManifest) -> anyhow::Result<()> {
        self.write(MANIFEST.to_owned(), manifest)
    }

    fn write(&mut self, path: String, value: &impl Serialize) -> anyhow::Result<()> {
        let staged = self.root.join(PENDING).join(&path);
        fs::write(&staged, serde_json::to_vec(value)?)
            .with_context(|| format!("writing {}", staged.display()))?;
        self.paths.push(path);
        Ok(())
    }

    /// Mark everything staged as upload `upload`'s, for [`State::recover`].
    pub fn ready(&self, upload: u64) -> anyhow::Result<()> {
        let pending = self.root.join(PENDING);
        for path in &self.paths {
            fs::File::open(pending.join(path))?.sync_all()?;
        }
        let temp = pending.join(format!("{READY}.tmp"));
        fs::write(&temp, upload.to_string())?;
        fs::File::open(&temp)?.sync_all()?;
        fs::rename(&temp, pending.join(READY)).context("marking the upload's records ready")
    }

    /// Replace the records with those staged, manifest last.
    pub fn install(self) -> anyhow::Result<()> {
        let pending = self.root.join(PENDING);
        for path in &self.paths {
            let (from, to) = (pending.join(path), self.root.join(path));
            match fs::rename(&from, &to) {
                Ok(()) => {}
                // An earlier install got this far.
                Err(error) if error.kind() == io::ErrorKind::NotFound && to.exists() => {}
                Err(error) => {
                    return Err(error).with_context(|| format!("installing {}", to.display()));
                }
            }
        }
        remove_dir(&pending)
    }
}

fn chunk_path(id: ChunkId) -> String {
    format!("{CHUNKS}/{}.json", id.key().replace('/', "-"))
}

fn read<T: DeserializeOwned>(path: &Path) -> anyhow::Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(
            serde_json::from_slice(&bytes)
                .with_context(|| format!("reading {}", path.display()))?,
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

fn remove_dir(dir: &Path) -> anyhow::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => {
            Err(error).with_context(|| format!("deleting {}", dir.display()))
        }
        _ => Ok(()),
    }
}

/// Every file under `dir/relative`, as paths relative to `dir`.
fn list_files(dir: &Path, relative: &str, out: &mut Vec<String>) -> anyhow::Result<()> {
    for entry in fs::read_dir(dir.join(relative))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = if relative.is_empty() {
            name
        } else {
            format!("{relative}/{name}")
        };
        if entry.file_type()?.is_dir() {
            list_files(dir, &path, out)?;
        } else {
            out.push(path);
        }
    }
    Ok(())
}

/// A file's size and modification time in Unix nanoseconds; `None` if it doesn't exist.
pub(crate) fn stat(path: &Path) -> anyhow::Result<Option<(u64, u64)>> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    let modified_ns = u64::try_from(metadata.modified()?.duration_since(UNIX_EPOCH)?.as_nanos())?;
    Ok(Some((metadata.len(), modified_ns)))
}

/// The checksum a [`Stamp`] keeps: 128 bits of blake3, which only tells versions of one file
/// apart.
pub(crate) fn checksum(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex()[..32].to_owned()
}
