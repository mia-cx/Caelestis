use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, bail, ensure};
use rayon::prelude::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

const PENDING: &str = ".encode-pending.json";
/// The file a timelapse directory's writer holds locked while it runs.
pub const LOCK: &str = ".encode-lock";

/// The files of one run of a timelapse directory's writer, staged beside their destinations
/// and installed together in staging order, so the manifest goes last. Threads may stage at
/// once; each thread's files keep their order. Opening a directory locks it and finishes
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
    ready: bool,
    _lock: File,
}

/// Each staged file's path, in staging order, and its bytes' hash.
#[derive(Default)]
struct Staged {
    order: Vec<String>,
    hashes: HashMap<String, blake3::Hash>,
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
    pub fn open(root: &'a Path) -> anyhow::Result<Self> {
        wpa_store::create_dir_durably(root)?;
        let lock = File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(LOCK))?;
        lock.try_lock()
            .with_context(|| format!("locking the encoder output at {}", root.display()))?;
        if let Some(pending) = read_json::<Vec<Entry>>(&root.join(PENDING))? {
            finish(root, &pending)?;
        }
        Ok(Self {
            root,
            staged: Mutex::default(),
            ready: false,
            _lock: lock,
        })
    }

    /// The directory this batch writes into.
    pub fn root(&self) -> &'a Path {
        self.root
    }

    /// Stage `bytes` for the file at `relative`, a path inside the directory. Staging a path
    /// again replaces its bytes and keeps its place in the order.
    pub fn stage(&self, relative: String, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.root.join(&relative);
        let hash = blake3::hash(bytes);
        {
            let mut staged = self.staged.lock().expect("staged paths poisoned");
            if staged.hashes.insert(relative.clone(), hash).is_none() {
                staged.order.push(relative);
            }
        }
        stage(&path, bytes).with_context(|| format!("staging {}", path.display()))
    }

    /// Where [`Batch::stage`] put the file at `relative` until [`Batch::publish`] installs it.
    pub fn staged_path(&self, relative: &str) -> PathBuf {
        temp_path(&self.root.join(relative))
    }

    /// Install files in staging order, with the manifest last.
    pub fn publish(mut self) -> anyhow::Result<()> {
        let Staged { order, hashes } =
            std::mem::take(self.staged.get_mut().expect("staged paths poisoned"));
        let pending: Vec<Entry> = order
            .into_iter()
            .map(|path| {
                let hash = hashes[&path].to_hex().to_string();
                Entry::Hashed(path, hash)
            })
            .collect();
        sync_dirs(self.root, &pending)?;
        let list = self.root.join(PENDING);
        stage(&list, &serde_json::to_vec(&pending)?)?;
        fs::rename(temp_path(&list), &list)?;
        sync_dir(self.root)?;
        self.ready = true;
        finish(self.root, &pending)
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        if !self.ready {
            let staged = self
                .staged
                .get_mut()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            for path in &staged.order {
                let _ = fs::remove_file(temp_path(&self.root.join(path)));
            }
        }
    }
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .expect("an output file has a name")
        .to_os_string();
    name.push(".encode-tmp");
    path.with_file_name(name)
}

fn stage(path: &Path, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(path.parent().expect("output files have a parent"))?;
    write_synced(&temp_path(path), bytes)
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

/// Install `pending` in order, the last only once the others' names are on disk, then drop
/// the pending list for good.
fn finish(root: &Path, pending: &[Entry]) -> anyhow::Result<()> {
    if let Some((last, rest)) = pending.split_last() {
        for file in rest {
            install(root, file)?;
        }
        sync_dirs(root, rest)?;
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
