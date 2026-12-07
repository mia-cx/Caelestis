//! **wpa-store** — content-addressed, deduplicating tile blobs with a revision history.
//!
//! Each distinct tile body is written once to `root/objects/<aa>/<hash>`, where `<hash>`
//! is its blake3 hex digest and `<aa>` that digest's first byte. Tiles with identical
//! bytes, and a tile that returns to an earlier body, share one object. An object's bytes
//! are synced to disk before it is published, so a crash never leaves a short object.
//!
//! The revision journal, `root/revisions.jsonl`, is the archive's history: every `put`
//! appends one line naming the tile, its object, its `ETag` and when it was stored, and
//! lines are never rewritten. `open` replays it to find each tile's current revision
//! (the last line per tile wins) and trims a torn final line left by a crash. A failed
//! append is trimmed the same way, so the journal only ever holds whole lines.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use wpa_contracts::{ETag, TileId, TileStore};

const OBJECTS_DIR: &str = "objects";
const JOURNAL_FILE: &str = "revisions.jsonl";
const TEMP_EXTENSION: &str = "tmp";

/// One stored revision: at `seen_ms` (Unix milliseconds), `tile` (its row-major index) held
/// object `hash` under `etag`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    pub tile: u32,
    pub seen_ms: u64,
    pub hash: String,
    pub etag: String,
}

/// The journal file and its length, which is always at a line boundary.
struct Journal {
    file: File,
    len: u64,
}

/// A deduplicating blob store for tile bytes. Implements [`TileStore`].
///
/// Object writes run concurrently on the blocking pool. Journal appends are serialized
/// behind their own lock, also on the blocking pool, so a slow disk never stalls the async
/// tasks reading validators. An object is on disk before any journal line names it, and a
/// tile's current validator changes only after its line is appended.
pub struct BlobStore {
    root: PathBuf,
    journal_path: PathBuf,
    /// Each tile's current validator.
    current: Arc<RwLock<HashMap<TileId, ETag>>>,
    journal: Arc<Mutex<Journal>>,
    objects: AtomicUsize,
    /// Numbers each object write's temp file, so concurrent writers never share one.
    writes: AtomicUsize,
}

impl BlobStore {
    /// Open the store at `root`, creating it if absent and replaying its revision journal.
    pub fn open(root: &Path) -> anyhow::Result<Self> {
        let objects_dir = root.join(OBJECTS_DIR);
        fs::create_dir_all(&objects_dir)
            .with_context(|| format!("creating {}", objects_dir.display()))?;

        let journal_path = root.join(JOURNAL_FILE);
        let text = match fs::read_to_string(&journal_path) {
            Ok(text) => text,
            Err(err) if err.kind() == io::ErrorKind::NotFound => String::new(),
            Err(err) => return Err(err).context(format!("reading {}", journal_path.display())),
        };
        let (current, whole) =
            replay(&text).with_context(|| format!("replaying {}", journal_path.display()))?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&journal_path)
            .with_context(|| format!("opening {}", journal_path.display()))?;
        // Drop a torn final line, so the next append starts on a line boundary.
        file.set_len(whole)
            .with_context(|| format!("trimming {}", journal_path.display()))?;

        Ok(Self {
            root: root.to_owned(),
            journal_path,
            current: Arc::new(RwLock::new(current)),
            journal: Arc::new(Mutex::new(Journal { file, len: whole })),
            objects: AtomicUsize::new(count_objects(&objects_dir)?),
            writes: AtomicUsize::new(0),
        })
    }

    /// The number of distinct blobs on disk.
    pub fn object_count(&self) -> usize {
        self.objects.load(Ordering::Relaxed)
    }

    /// Every stored revision of `tile`, oldest first.
    pub fn history(&self, tile: TileId) -> anyhow::Result<Vec<Revision>> {
        let _appends = self.journal.lock().expect("journal poisoned");
        let text = fs::read_to_string(&self.journal_path)?;
        let mut revisions = Vec::new();
        for line in text.lines() {
            let revision: Revision = serde_json::from_str(line)?;
            if revision.tile == tile.index() {
                revisions.push(revision);
            }
        }
        Ok(revisions)
    }

    fn object_path(&self, hash: &blake3::Hash) -> PathBuf {
        let hex = hash.to_hex();
        self.root
            .join(OBJECTS_DIR)
            .join(&hex[..2])
            .join(hex.as_str())
    }
}

impl TileStore for BlobStore {
    async fn etag_of(&self, tile: TileId) -> anyhow::Result<Option<ETag>> {
        let current = self.current.read().expect("store state poisoned");
        Ok(current.get(&tile).cloned())
    }

    async fn put(&self, tile: TileId, bytes: &[u8], etag: ETag) -> anyhow::Result<()> {
        let hash = blake3::hash(bytes);
        let object = self.object_path(&hash);
        let write = self.writes.fetch_add(1, Ordering::Relaxed);
        let temp = object.with_extension(format!("{write}.{TEMP_EXTENSION}"));
        let body = bytes.to_vec();
        let mut line = serde_json::to_vec(&Revision {
            tile: tile.index(),
            seen_ms: now_ms(),
            hash: hash.to_hex().to_string(),
            etag: etag.0.clone(),
        })?;
        line.push(b'\n');
        let (journal, current) = (self.journal.clone(), self.current.clone());

        let created = tokio::task::spawn_blocking(move || -> io::Result<bool> {
            let created = write_object(&object, &temp, &body)?;
            let mut journal = journal.lock().expect("journal poisoned");
            journal.append(&line)?;
            let mut current = current.write().expect("store state poisoned");
            current.insert(tile, etag);
            Ok(created)
        })
        .await??;
        if created {
            self.objects.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }
}

impl Journal {
    /// Append one whole line. A write that fails partway is trimmed back off, so a later
    /// append never completes a fragment into a malformed line.
    fn append(&mut self, line: &[u8]) -> io::Result<()> {
        match self.file.write_all(line) {
            Ok(()) => {
                self.len += line.len() as u64;
                Ok(())
            }
            Err(error) => {
                let _ = self.file.set_len(self.len);
                Err(error)
            }
        }
    }
}

fn now_ms() -> u64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    u64::try_from(since_epoch.as_millis()).unwrap_or(u64::MAX)
}

/// Write `bytes` as `object` unless it already exists, staging and syncing it at `temp`.
/// Returns whether this call created the object.
fn write_object(object: &Path, temp: &Path, bytes: &[u8]) -> io::Result<bool> {
    if object.exists() {
        return Ok(false);
    }
    fs::create_dir_all(object.parent().expect("object paths sit inside a shard directory"))?;
    let mut file = File::create(temp)?;
    file.write_all(bytes)?;
    // Synced before publishing: a crash must not leave a short object that `exists()` skips.
    file.sync_data()?;
    // Unlike a rename, a hard link refuses to replace an object another writer just published.
    let created = match fs::hard_link(temp, object) {
        Ok(()) => true,
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => false,
        Err(err) => {
            let _ = fs::remove_file(temp);
            return Err(err);
        }
    };
    fs::remove_file(temp)?;
    Ok(created)
}

/// Rebuild each tile's current validator from journal text, and return the byte length of
/// its whole lines. A final line without its newline is a write torn by a crash and is
/// dropped; any other unreadable line is an error.
fn replay(text: &str) -> anyhow::Result<(HashMap<TileId, ETag>, u64)> {
    let whole = text.rfind('\n').map_or(0, |newline| newline + 1);
    let mut current = HashMap::new();
    for (number, line) in text[..whole].lines().enumerate() {
        let revision: Revision =
            serde_json::from_str(line).with_context(|| format!("line {}", number + 1))?;
        blake3::Hash::from_hex(&revision.hash).with_context(|| format!("line {}", number + 1))?;
        current.insert(TileId::from_index(revision.tile), ETag(revision.etag));
    }
    Ok((current, whole as u64))
}

/// Count finished objects across every shard, skipping temp files a crash left behind.
fn count_objects(objects_dir: &Path) -> anyhow::Result<usize> {
    let mut count = 0;
    for shard in fs::read_dir(objects_dir)? {
        for object in fs::read_dir(shard?.path())? {
            let path = object?.path();
            if path.extension().is_none_or(|ext| ext != TEMP_EXTENSION) {
                count += 1;
            }
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn etag(value: &str) -> ETag {
        ETag(value.to_owned())
    }

    #[tokio::test]
    async fn put_then_etag_of_returns_the_latest_etag() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let tile = TileId::new(1100, 671);

        assert_eq!(store.etag_of(tile).await.unwrap(), None);
        store.put(tile, b"first", etag("\"a\"")).await.unwrap();
        store.put(tile, b"second", etag("\"b\"")).await.unwrap();

        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("\"b\"")));
    }

    #[tokio::test]
    async fn identical_bytes_share_one_object() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();

        store
            .put(TileId::new(0, 0), b"same", etag("1"))
            .await
            .unwrap();
        store
            .put(TileId::new(5, 9), b"same", etag("2"))
            .await
            .unwrap();
        assert_eq!(store.object_count(), 1);

        store
            .put(TileId::new(0, 0), b"other", etag("3"))
            .await
            .unwrap();
        assert_eq!(store.object_count(), 2);
    }

    /// Concurrent puts of one body race to publish the same object: all succeed, one object
    /// lands, and no staging file is left behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_identical_puts_publish_one_object() {
        let dir = tempfile::tempdir().unwrap();
        let store = std::sync::Arc::new(BlobStore::open(dir.path()).unwrap());

        let puts: Vec<_> = (0..64)
            .map(|x| {
                let store = store.clone();
                tokio::spawn(async move { store.put(TileId::new(x, 0), b"same", etag("1")).await })
            })
            .collect();
        for put in puts {
            put.await.unwrap().unwrap();
        }

        assert_eq!(store.object_count(), 1);
        let shards: Vec<_> = fs::read_dir(dir.path().join(OBJECTS_DIR)).unwrap().collect();
        assert_eq!(shards.len(), 1);
        let files = fs::read_dir(shards[0].as_ref().unwrap().path()).unwrap().count();
        assert_eq!(files, 1, "only the object itself, no temp files");
    }

    #[tokio::test]
    async fn objects_are_written_under_their_sharded_hash() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();

        store
            .put(TileId::new(3, 4), b"pixels", etag("x"))
            .await
            .unwrap();

        let hex = blake3::hash(b"pixels").to_hex();
        let object = dir
            .path()
            .join("objects")
            .join(&hex[..2])
            .join(hex.as_str());
        assert_eq!(fs::read(object).unwrap(), b"pixels");
    }

    #[tokio::test]
    async fn reopen_keeps_etags_and_objects() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(7, 8);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, b"old", etag("old")).await.unwrap();
            store.put(tile, b"new", etag("new")).await.unwrap();
            store
                .put(TileId::new(9, 9), b"new", etag("twin"))
                .await
                .unwrap();
        }

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("new")));
        assert_eq!(
            store.etag_of(TileId::new(9, 9)).await.unwrap(),
            Some(etag("twin"))
        );
        assert_eq!(store.object_count(), 2);
    }

    /// The journal is the archive's history: a tile that goes A → B → A keeps all three
    /// revisions, in order and timestamped, across a reopen, while sharing two objects.
    #[tokio::test]
    async fn history_keeps_every_revision_across_a_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(7, 8);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, b"A", etag("1")).await.unwrap();
            store.put(tile, b"B", etag("2")).await.unwrap();
            store.put(TileId::new(9, 9), b"B", etag("other")).await.unwrap();
        }

        let store = BlobStore::open(dir.path()).unwrap();
        store.put(tile, b"A", etag("3")).await.unwrap();

        let history = store.history(tile).unwrap();
        let etags: Vec<_> = history.iter().map(|revision| revision.etag.as_str()).collect();
        assert_eq!(etags, ["1", "2", "3"]);
        assert_eq!(history[0].hash, history[2].hash, "A's revisions share an object");
        assert!(history.windows(2).all(|pair| pair[0].seen_ms <= pair[1].seen_ms));
        assert!(history[0].seen_ms > 1_700_000_000_000, "stamped with wall-clock time");
        assert_eq!(store.object_count(), 2);
    }

    #[tokio::test]
    async fn reopen_drops_a_torn_final_journal_line() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(1, 2);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, b"kept", etag("kept")).await.unwrap();
        }
        let journal = dir.path().join(JOURNAL_FILE);
        let mut text = fs::read(&journal).unwrap();
        text.extend_from_slice(br#"{"tile":5,"hash":"ab"#);
        fs::write(&journal, text).unwrap();

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("kept")));
        store.put(tile, b"after", etag("after")).await.unwrap();
        drop(store);

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("after")));
    }
}
