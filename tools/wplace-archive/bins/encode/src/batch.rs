use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, ensure};
use rayon::prelude::*;
use serde::Serialize;
use serde::de::DeserializeOwned;

const PENDING: &str = ".encode-pending.json";
/// The file a timelapse directory's writer holds locked while it runs.
pub const LOCK: &str = ".encode-lock";

/// The files of one run of a timelapse directory's writer, staged beside their destinations
/// and installed together in staging order, so the manifest goes last. Threads may stage at
/// once; each thread's files keep their order. Opening a directory locks it and finishes
/// installing a batch an earlier run left part-way, before anything reads its state.
///
/// Installing survives a crash of the machine, not only of the process: every staged file is
/// on disk before the list of them is, and every file before the last is installed on disk
/// before the last is, so a manifest never names files a power loss took back (the archiver
/// frees captures once a manifest has passed them).
pub struct Batch<'a> {
    root: &'a Path,
    paths: Mutex<Vec<String>>,
    ready: bool,
    _lock: File,
}

impl<'a> Batch<'a> {
    pub fn open(root: &'a Path) -> anyhow::Result<Self> {
        fs::create_dir_all(root)?;
        let lock = File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(LOCK))?;
        lock.try_lock()
            .with_context(|| format!("locking the encoder output at {}", root.display()))?;
        if let Some(paths) = read_json::<Vec<String>>(&root.join(PENDING))? {
            finish(root, &paths)?;
        }
        Ok(Self {
            root,
            paths: Mutex::default(),
            ready: false,
            _lock: lock,
        })
    }

    /// The directory this batch writes into.
    pub fn root(&self) -> &'a Path {
        self.root
    }

    /// Stage `bytes` for the file at `relative`, a path inside the directory.
    pub fn stage(&self, relative: String, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.root.join(&relative);
        self.paths.lock().expect("staged paths poisoned").push(relative);
        stage(&path, bytes).with_context(|| format!("staging {}", path.display()))
    }

    /// Where [`Batch::stage`] put the file at `relative` until [`Batch::publish`] installs it.
    pub fn staged_path(&self, relative: &str) -> PathBuf {
        temp_path(&self.root.join(relative))
    }

    /// Install files in staging order, with the manifest last.
    pub fn publish(mut self) -> anyhow::Result<()> {
        let pending = self.root.join(PENDING);
        let paths = std::mem::take(self.paths.get_mut().expect("staged paths poisoned"));
        stage(&pending, &serde_json::to_vec(&paths)?)?;
        fs::rename(temp_path(&pending), &pending)?;
        sync_dir(self.root)?;
        self.ready = true;
        finish(self.root, &paths)
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        if !self.ready {
            let paths = self.paths.get_mut().unwrap_or_else(|poisoned| poisoned.into_inner());
            for path in paths.iter() {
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
pub(crate) fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_data()
}

fn sync_dir(dir: &Path) -> anyhow::Result<()> {
    File::open(dir)
        .and_then(|dir| dir.sync_all())
        .with_context(|| format!("syncing {}", dir.display()))
}

/// Install `paths` in order, the last only once the others' names are on disk, along with
/// every directory leading to them.
fn finish(root: &Path, paths: &[String]) -> anyhow::Result<()> {
    let Some((last, rest)) = paths.split_last() else {
        return fs::remove_file(root.join(PENDING)).context("clearing the pending encoder publish");
    };
    let mut dirs = BTreeSet::new();
    for relative in rest {
        let path = install(root, relative)?;
        let mut dir = path.parent();
        while let Some(parent) = dir.filter(|parent| parent.starts_with(root)) {
            if !dirs.insert(parent.to_owned()) {
                break;
            }
            dir = parent.parent();
        }
    }
    dirs.par_iter().try_for_each(|dir| sync_dir(dir))?;
    let last = install(root, last)?;
    sync_dir(last.parent().expect("output files have a parent"))?;
    fs::remove_file(root.join(PENDING)).context("clearing the pending encoder publish")
}

/// Move the staged file for `relative` into place; returns where it went.
fn install(root: &Path, relative: &str) -> anyhow::Result<PathBuf> {
    ensure!(
        !relative.is_empty()
            && Path::new(relative)
                .components()
                .all(|part| matches!(part, Component::Normal(_))),
        "invalid pending output path {relative:?}",
    );
    let path = root.join(relative);
    match fs::rename(temp_path(&path), &path) {
        Ok(()) => Ok(path),
        // A previous attempt already installed this file.
        Err(error) if error.kind() == io::ErrorKind::NotFound && path.is_file() => Ok(path),
        Err(error) => Err(error).with_context(|| format!("installing {}", path.display())),
    }
}

/// Write `value` to `path` as JSON, whole or not at all: to a temporary file first, then
/// renamed over it.
pub fn write_json(path: &Path, value: &impl Serialize) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec(value)?)
        .with_context(|| format!("writing {}", temp.display()))?;
    fs::rename(&temp, path).with_context(|| format!("writing {}", path.display()))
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
