use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{self, Write};
#[cfg(target_os = "linux")]
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, bail, ensure};
use rayon::prelude::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

const PENDING: &str = ".encode-pending.json";
const TEMP_EXTENSION: &str = "encode-tmp";
/// The file a timelapse directory's writer holds locked while it runs.
pub const LOCK: &str = ".encode-lock";

/// The files of one run of a timelapse directory's writer, staged beside their destinations
/// and installed together. Threads may stage at once. Stage the manifest last, after all
/// workers finish, so it commits the batch. Opening a directory locks it and finishes
/// installing a batch an earlier run left part-way, before anything reads its state.
///
/// Installing survives a crash of the machine, not only of the process. Every staged file
/// and every directory holding one is on disk before the list of them (the pending list) is;
/// every file before the last is installed on disk before the last is, so a manifest never
/// names files a power loss took back (the archiver frees captures once a manifest has passed
/// them); and the pending list is gone for good before another batch stages. The list holds
/// each file's hash, so finishing it never takes a stale file for one it installed.
pub struct Batch<'a> {
    root: &'a Path,
    staged: Mutex<Staged>,
    #[cfg(target_os = "linux")]
    device: Option<u64>,
    _lock: File,
}

/// Each staged file's path, in staging order, and its bytes' hash.
#[derive(Default)]
struct Staged {
    order: Vec<String>,
    hashes: HashMap<String, blake3::Hash>,
    sync_dirs: bool,
}

/// A file in the pending list: its path and the hash of its staged bytes. An encoder from
/// before the hashes listed bare paths; such a list finishes as that encoder finished it.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Entry {
    Hashed(String, String),
    Path(String),
}

impl Entry {
    fn path(&self) -> &str {
        match self {
            Self::Hashed(path, _) | Self::Path(path) => path,
        }
    }
}

impl<'a> Batch<'a> {
    /// Lock the output and complete any interrupted install before reading its files.
    pub fn open(root: &'a Path) -> anyhow::Result<Self> {
        wpa_store::create_dir_durably(root)?;
        let lock = File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(LOCK))?;
        lock.try_lock()
            .with_context(|| format!("locking the encoder output at {}", root.display()))?;
        // A killed writer may have just renamed or removed the list. Make that durable
        // before installing anything or reusing the staged names.
        sync_dir(root)?;
        if let Some(pending) = read_json::<Vec<Entry>>(&root.join(PENDING))? {
            // An older batch may span mounts. Its staged data is already durable.
            finish(root, &pending, sync_dirs)?;
        }
        Ok(Self {
            root,
            staged: Mutex::default(),
            #[cfg(target_os = "linux")]
            device: sync_device(&lock)?,
            _lock: lock,
        })
    }

    /// Recover the pending install, then reclaim staging space under the same lock.
    /// Backfills can afford a tree walk at startup. Live encoders open a batch every tick.
    pub fn open_and_reclaim(root: &'a Path) -> anyhow::Result<Self> {
        let batch = Self::open(root)?;
        remove_abandoned(root)
            .with_context(|| format!("reclaiming staged files under {}", root.display()))?;
        Ok(batch)
    }

    /// The directory this batch writes into.
    pub fn root(&self) -> &'a Path {
        self.root
    }

    /// Stage `bytes` for the file at `relative`, a path inside the directory. Staging a path
    /// again replaces its bytes and keeps its place in the order.
    pub fn stage(&self, relative: String, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.root.join(&relative);
        let parent = path.parent().expect("output files have a parent");
        fs::create_dir_all(parent).with_context(|| format!("creating {}", parent.display()))?;
        let mut file = File::create(temp_path(&path))
            .with_context(|| format!("creating a staged file for {}", path.display()))?;
        #[cfg(target_os = "linux")]
        let sync = self.device != Some(file.metadata()?.dev());
        #[cfg(not(target_os = "linux"))]
        let sync = true;
        let hash = blake3::hash(bytes);
        {
            let mut staged = self.staged.lock().expect("staged paths poisoned");
            staged.sync_dirs |= sync;
            if staged.hashes.insert(relative.clone(), hash).is_none() {
                staged.order.push(relative);
            }
        }
        file.write_all(bytes)
            .with_context(|| format!("staging {}", path.display()))?;
        if sync {
            file.sync_data()
                .with_context(|| format!("syncing {}", path.display()))?;
        }
        Ok(())
    }

    /// Where [`Batch::stage`] put the file at `relative` until [`Batch::publish`] installs it.
    pub fn staged_path(&self, relative: &str) -> PathBuf {
        temp_path(&self.root.join(relative))
    }

    /// Install the staged files in parallel, then commit with the last file staged.
    pub fn publish(self) -> anyhow::Result<()> {
        self.checkpoint().map(drop)
    }

    /// Install this batch and start the next without releasing the directory lock.
    /// On failure only a fresh open may recover the pending install.
    pub fn checkpoint(mut self) -> anyhow::Result<Self> {
        let staged = self.staged.get_mut().expect("staged paths poisoned");
        // Move the map's copies of the paths into the list. Drop still needs the
        // originals if writing or committing the list fails.
        let pending: Vec<Entry> = staged
            .order
            .iter()
            .map(|path| {
                let (path, hash) = staged.hashes.remove_entry(path).expect("a staged path");
                Entry::Hashed(path, hash.to_hex().to_string())
            })
            .collect();
        let flush = |root: &Path, files: &[Entry]| {
            // Use the descriptor held since before staging. A newly opened descriptor
            // would miss writeback errors that occurred while the batch was building.
            #[cfg(target_os = "linux")]
            if self.device.is_some() {
                rustix::fs::syncfs(&self._lock)
                    .map_err(io::Error::from)
                    .with_context(|| format!("syncing the filesystem of {}", root.display()))?;
            }
            if staged.sync_dirs {
                sync_dirs(root, files)?;
            }
            Ok(())
        };
        flush(self.root, &pending)?;
        let list = self.root.join(PENDING);
        staged.order.push(PENDING.to_owned());
        write_synced(&temp_path(&list), &serde_json::to_vec(&pending)?)?;
        fs::rename(temp_path(&list), &list)?;
        // Recovery owns the files from the rename on, even if the directory sync fails.
        staged.order.clear();
        sync_dir(self.root)?;
        finish(self.root, &pending, flush)?;
        self.staged = Mutex::default();
        Ok(self)
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        let staged = self
            .staged
            .get_mut()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for path in &staged.order {
            let _ = fs::remove_file(temp_path(&self.root.join(path)));
        }
    }
}

fn remove_abandoned(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            remove_abandoned(&entry.path())?;
        } else if kind.is_file()
            && entry
                .path()
                .extension()
                .is_some_and(|ext| ext == TEMP_EXTENSION)
        {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .expect("an output file has a name")
        .to_os_string();
    name.push(".");
    name.push(TEMP_EXTENSION);
    path.with_file_name(name)
}

/// Only batch writes on the lock's device when syncfs reports writeback errors.
#[cfg(target_os = "linux")]
fn sync_device(lock: &File) -> io::Result<Option<u64>> {
    let kernel = rustix::system::uname();
    let filesystem = rustix::fs::fstatfs(lock)?;
    if !can_syncfs(kernel.release().to_bytes(), filesystem.f_type) {
        return Ok(None);
    }
    Ok(Some(lock.metadata()?.dev()))
}

#[cfg(target_os = "linux")]
const OVERLAYFS_SUPER_MAGIC: rustix::fs::FsWord = 0x794c_7630;

/// Linux 5.8 added writeback error reporting to syncfs, but OverlayFS can still
/// report success after a write to its upper layer failed.
#[cfg(target_os = "linux")]
fn can_syncfs(release: &[u8], filesystem: rustix::fs::FsWord) -> bool {
    if filesystem == OVERLAYFS_SUPER_MAGIC {
        return false;
    }
    let mut parts = release.split(|&b| b == b'.');
    let mut number = || std::str::from_utf8(parts.next()?).ok()?.parse::<u32>().ok();
    matches!((number(), number()), (Some(major), Some(minor)) if (major, minor) >= (5, 8))
}

#[cfg(target_os = "linux")]
#[test]
fn overlayfs_needs_per_file_sync_even_on_new_kernels() {
    const EXT4_SUPER_MAGIC: rustix::fs::FsWord = 0xef53;
    assert!(can_syncfs(b"5.8.0", EXT4_SUPER_MAGIC));
    assert!(!can_syncfs(b"5.7.19", EXT4_SUPER_MAGIC));
    assert!(!can_syncfs(b"6.12.0", OVERLAYFS_SUPER_MAGIC));
}

/// Write `bytes` to `path` and wait until they are on disk.
fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_data()
}

fn sync_dir(dir: &Path) -> anyhow::Result<()> {
    File::open(dir)
        .and_then(|dir| dir.sync_all())
        .with_context(|| format!("syncing {}", dir.display()))
}

/// Sync every directory under `root` holding one of `files`, and every directory between it
/// and `root`, so their names, and the directories made for them, are on disk.
fn sync_dirs(root: &Path, files: &[Entry]) -> anyhow::Result<()> {
    let mut dirs = BTreeSet::new();
    for file in files {
        let mut dir = root.join(file.path()).parent().map(Path::to_owned);
        while let Some(parent) = dir.filter(|parent| parent.starts_with(root)) {
            dir = parent.parent().map(Path::to_owned);
            if !dirs.insert(parent) {
                break;
            }
        }
    }
    dirs.par_iter().try_for_each(|dir| sync_dir(dir))
}

/// Install the last entry only once all other names are on disk, then drop the list for good.
fn finish(
    root: &Path,
    pending: &[Entry],
    flush: impl Fn(&Path, &[Entry]) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    if let Some((last, rest)) = pending.split_last() {
        rest.par_iter().try_for_each(|file| install(root, file))?;
        flush(root, rest)?;
        install(root, last)?;
        sync_dirs(root, std::slice::from_ref(last))?;
    }
    fs::remove_file(root.join(PENDING)).context("clearing the pending encoder publish")?;
    sync_dir(root)
}

/// Move the staged file for `entry` into place. With nothing staged there, the file must
/// already be installed: its bytes must hash to the entry's hash.
fn install(root: &Path, entry: &Entry) -> anyhow::Result<()> {
    let relative = entry.path();
    ensure!(
        !relative.is_empty()
            && Path::new(relative)
                .components()
                .all(|part| matches!(part, Component::Normal(_))),
        "invalid pending output path {relative:?}",
    );
    let path = root.join(relative);
    let error = match fs::rename(temp_path(&path), &path) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => error,
        Err(error) => return Err(error).with_context(|| format!("installing {}", path.display())),
    };
    // A previous attempt already installed this file, or its staged copy was lost.
    match (fs::read(&path), entry) {
        (Ok(_), Entry::Path(_)) => Ok(()),
        (Ok(bytes), Entry::Hashed(_, hash)) if blake3::hash(&bytes).to_hex().as_str() == hash => {
            Ok(())
        }
        (Ok(_), Entry::Hashed(..)) => bail!(
            "installing {}: its staged copy is gone and the file there is an older one",
            path.display()
        ),
        (Err(_), _) => Err(error).with_context(|| format!("installing {}", path.display())),
    }
}

/// Write `value` to `path` as JSON, whole or not at all, and durably: to a temporary file
/// first, synced, then renamed over it, and its directory synced.
pub fn write_json(path: &Path, value: &impl Serialize) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    write_synced(&temp, &serde_json::to_vec(value)?)
        .with_context(|| format!("writing {}", temp.display()))?;
    fs::rename(&temp, path).with_context(|| format!("writing {}", path.display()))?;
    let dir = path.parent().filter(|dir| !dir.as_os_str().is_empty());
    sync_dir(dir.unwrap_or(Path::new(".")))
}

/// The JSON at `path`; `None` if there is no file.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> anyhow::Result<Option<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    serde_json::from_slice(&bytes).with_context(|| format!("reading {}", path.display()))
}
