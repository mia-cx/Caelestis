use std::fs::{self, File};
use std::io;
use std::path::{Component, Path, PathBuf};

use anyhow::{Context, ensure};
use serde::de::DeserializeOwned;

const PENDING: &str = ".encode-pending.json";

/// A batch is staged beside its destinations before any page becomes visible. The pending
/// list lets a later invocation finish an interrupted publish before using the journal offset.
pub struct Batch<'a> {
    root: &'a Path,
    paths: Vec<String>,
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
            .open(root.join(".encode-lock"))?;
        lock.try_lock()
            .with_context(|| format!("locking the encoder output at {}", root.display()))?;
        if let Some(paths) = read_json::<Vec<String>>(&root.join(PENDING))? {
            finish(root, &paths)?;
        }
        Ok(Self {
            root,
            paths: Vec::new(),
            ready: false,
            _lock: lock,
        })
    }

    pub fn stage(&mut self, relative: String, bytes: &[u8]) -> anyhow::Result<()> {
        let path = self.root.join(&relative);
        self.paths.push(relative);
        stage(&path, bytes).with_context(|| format!("staging {}", path.display()))
    }

    /// Install files in staging order, with the manifest last.
    pub fn publish(mut self) -> anyhow::Result<()> {
        let pending = self.root.join(PENDING);
        stage(&pending, &serde_json::to_vec(&self.paths)?)?;
        fs::rename(temp_path(&pending), &pending)?;
        self.ready = true;
        finish(self.root, &self.paths)
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        if !self.ready {
            for path in &self.paths {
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
    fs::write(temp_path(path), bytes)
}

fn finish(root: &Path, paths: &[String]) -> anyhow::Result<()> {
    for relative in paths {
        ensure!(
            !relative.is_empty()
                && Path::new(relative)
                    .components()
                    .all(|part| matches!(part, Component::Normal(_))),
            "invalid pending output path {relative:?}",
        );
        let path = root.join(relative);
        match fs::rename(temp_path(&path), &path) {
            Ok(()) => {}
            // A previous attempt already installed this file.
            Err(error) if error.kind() == io::ErrorKind::NotFound && path.is_file() => {}
            Err(error) => {
                return Err(error).with_context(|| format!("installing {}", path.display()));
            }
        }
    }
    fs::remove_file(root.join(PENDING)).context("clearing the pending encoder publish")
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> anyhow::Result<Option<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    serde_json::from_slice(&bytes).with_context(|| format!("reading {}", path.display()))
}
