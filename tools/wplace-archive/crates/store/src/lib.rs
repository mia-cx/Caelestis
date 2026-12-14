//! **wpa-store** — content-addressed, deduplicating tile blobs with a revision history.
//!
//! Each distinct tile body is stored once at `root/objects/<aa>/<hash>`, exactly as the server
//! sent it (a PNG), where `<hash>` is its blake3 hex digest and `<aa>` that digest's first
//! byte. Tiles with identical bytes, and a tile that returns to an earlier body, share one
//! object. An object's bytes and its directory entry are synced before any journal line names
//! it, so a crash never leaves a short or missing object behind a revision.
//!
//! The revision journal, `root/revisions.jsonl`, is the archive's recent history: one line per
//! revision, naming the tile, its object and `ETag` (or neither, when the tile went back to
//! 404), and when it was stored. Lines are never rewritten. The same bytes served again are
//! not a new revision. `open` streams the journal to find each tile's current revision (the
//! last line per tile wins) and trims a torn final line left by a crash; a failed append is
//! trimmed the same way, so the journal only ever holds whole lines. Appends are synced at
//! least every [`SYNC_EVERY`] while writing and on [`BlobStore::sync`]; a failed sync stops
//! further appends until the store is reopened.
//!
//! The timelapse is the long-term history. Once its encoder has consumed the journal up to
//! some offset, [`BlobStore::prune`] deletes the objects no later line names. A write holds the
//! prune lock shared from the moment it finds its object present until its line is appended,
//! and the prune holds it exclusively, so a capture never names an object the prune deletes.
//! Once the activity counts have consumed the lines too, [`BlobStore::trim_journal`] drops
//! them, keeping each tile's current revision in the journal's header ([`journal`] describes
//! the layout). Journal offsets are logical, so they survive a trim; [`read_journal`] reads
//! from one.
//!
//! One process at a time: `open` takes an exclusive lock on `root/lock` for the store's life.
//! Another process may still read the store without opening it, as the timelapse encoder does:
//! [`read_journal`] sees only whole, synced lines, a trim keeps every offset a reader saved, and an
//! object stays until a prune from past every line naming it.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, anyhow, ensure};
use serde::{Deserialize, Serialize};
use wpa_contracts::{ETag, TileId, TileStore};

pub mod journal;
use journal::{Header, Layout, for_each_revision, read_lines};
pub use journal::{journal_span, read_journal, read_journal_lines};

const OBJECTS_DIR: &str = "objects";
const JOURNAL_FILE: &str = "revisions.jsonl";
/// While the store is open, the journal's logical end as of its last sync, in decimal. Readers
/// outside the store stop there, so nothing they consume can vanish in a crash. It is written
/// before the store's first append and replaced whole after each sync, and a store closed
/// cleanly has synced everything and removes it.
const SYNCED_FILE: &str = "revisions.synced";
/// Where [`SYNCED_FILE`] is staged before its rename.
const SYNCED_TEMP_FILE: &str = "revisions.synced.tmp";
const LOCK_FILE: &str = "lock";
const TEMP_EXTENSION: &str = "tmp";
/// The longest a journal line waits in the page cache while revisions keep arriving.
pub const SYNC_EVERY: Duration = Duration::from_secs(1);

/// One stored revision: at `seen_ms` (Unix milliseconds), `tile` (its row-major index) held
/// object `hash` under `etag`, or was gone (404) when both are `None`. `modified_ms` is when
/// the server says the tile changed to it (its `Last-Modified`), if it said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    pub tile: u32,
    pub seen_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<u64>,
    pub hash: Option<String>,
    pub etag: Option<String>,
}

/// A tile's current revision.
struct Current {
    hash: blake3::Hash,
    etag: ETag,
}

/// The journal file, its layout, its length up to the last whole line, and when it was last
/// synced.
struct Journal {
    file: File,
    /// The store's root, holding [`SYNCED_FILE`].
    root: PathBuf,
    layout: Layout,
    len: u64,
    synced: Instant,
    /// The first unrecoverable failure: a sync that failed, or a failed append that couldn't
    /// be trimmed back off. It never clears, because Linux reports a writeback error only once
    /// and a later sync can succeed after data was lost. Every later append and sync fails
    /// with it, and [`TileStore::check`] reports it.
    failure: Arc<OnceLock<String>>,
    #[cfg(test)]
    fail_next_sync: bool,
}

/// A deduplicating blob store for tile bytes. Implements [`TileStore`].
///
/// Object writes run concurrently on the blocking pool. Journal appends are serialized behind their own lock, also on the
/// blocking pool, so a slow disk never stalls the async tasks reading validators. A tile's
/// current validator changes only after its line is appended.
pub struct BlobStore {
    root: PathBuf,
    journal_path: PathBuf,
    current: Arc<RwLock<HashMap<TileId, Current>>>,
    journal: Arc<Mutex<Journal>>,
    /// Held shared by each write from its object check to its journal line, and exclusively
    /// by [`BlobStore::prune`] while it deletes.
    pruning: Arc<RwLock<()>>,
    /// The journal's failure, readable without waiting on its lock.
    failure: Arc<OnceLock<String>>,
    objects: Arc<AtomicUsize>,
    /// Numbers each object write's temp file, so concurrent writers never share one.
    writes: AtomicUsize,
    /// Runs once inside the next write, after its object is stored and before its line.
    #[cfg(test)]
    during_write: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// Held exclusively for the store's life.
    _lock: File,
}

impl BlobStore {
    /// Open the store at `root`, creating it if absent and replaying its revision journal.
    /// Fails if another process has it open.
    pub fn open(root: &Path) -> anyhow::Result<Self> {
        let objects_dir = root.join(OBJECTS_DIR);
        create_dir_durably(&objects_dir)?;
        let lock = File::create(root.join(LOCK_FILE))
            .with_context(|| format!("creating the lock in {}", root.display()))?;
        lock.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => anyhow!("{} is in use by another archiver", root.display()),
            TryLockError::Error(error) => anyhow!(error).context("locking the store"),
        })?;

        let journal_path = root.join(JOURNAL_FILE);
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(&journal_path)
            .with_context(|| format!("opening {}", journal_path.display()))?;
        // Every shard exists before any object is written, and the shards' and the journal's
        // own directory entries are durable, so a put only ever has to sync its shard.
        for shard in 0..=u8::MAX {
            fs::create_dir_all(objects_dir.join(format!("{shard:02x}")))
                .with_context(|| format!("creating shards in {}", objects_dir.display()))?;
        }
        sync_dir(&objects_dir)?;
        sync_dir(root)?;
        let replay = || -> anyhow::Result<_> {
            let layout = Layout::of(&file)?;
            (&file).seek(SeekFrom::Start(layout.state))?;
            let mut current = HashMap::new();
            // The state after a trim, then the lines since: the last line per tile wins.
            let whole =
                for_each_revision(BufReader::new(&file), usize::MAX, |revision, _| apply(&mut current, revision))?;
            Ok((layout, current, layout.state + whole))
        };
        let (layout, current, whole) = replay().with_context(|| format!("replaying {}", journal_path.display()))?;
        // Drop a torn final line, so the next append starts on a line boundary.
        file.set_len(whole)
            .with_context(|| format!("trimming {}", journal_path.display()))?;

        let failure = Arc::new(OnceLock::new());
        let mut journal = Journal {
            file,
            root: root.to_owned(),
            layout,
            len: whole,
            synced: Instant::now(),
            failure: failure.clone(),
            #[cfg(test)]
            fail_next_sync: false,
        };
        // A restart after a crash of the process alone may find lines that never reached the
        // disk: sync them before any reader is told they are there.
        journal.sync().with_context(|| format!("syncing {}", journal_path.display()))?;
        Ok(Self {
            root: root.to_owned(),
            journal_path,
            current: Arc::new(RwLock::new(current)),
            journal: Arc::new(Mutex::new(journal)),
            pruning: Arc::default(),
            failure,
            objects: Arc::new(AtomicUsize::new(count_objects(&objects_dir)?)),
            writes: AtomicUsize::new(0),
            #[cfg(test)]
            during_write: Mutex::default(),
            _lock: lock,
        })
    }

    /// The number of distinct blobs on disk.
    pub fn object_count(&self) -> usize {
        self.objects.load(Ordering::Relaxed)
    }

    /// Every revision of `tile` the journal still holds, oldest first.
    pub fn history(&self, tile: TileId) -> anyhow::Result<Vec<Revision>> {
        let mut revisions = Vec::new();
        let start = self.journal.lock().expect("journal poisoned").layout.base;
        read_lines(&self.journal_path, start, || Ok(None), usize::MAX, |revision, _| {
            if revision.tile == tile.index() {
                revisions.push(revision);
            }
            Ok(())
        })?;
        Ok(revisions)
    }

    /// The store's directory.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The revision journal's file.
    pub fn journal_path(&self) -> &Path {
        &self.journal_path
    }

    /// The journal's logical end: the offset its next line will start at.
    pub fn journal_end(&self) -> u64 {
        self.journal.lock().expect("journal poisoned").end()
    }

    /// Drop the journal's lines before logical offset `before`, which must start a line, once
    /// they outweigh what dropping them copies: the lines from `before` on, and a line per tile
    /// holding an object, which keep each tile's current revision. So the copying stays within
    /// what was appended, while the journal stays within about twice that. Call it only with an
    /// offset every reader has consumed: the timelapse encoder and the activity counts. Returns
    /// how many bytes of lines it dropped.
    ///
    /// The journal is rewritten through a synced temp file and a rename, so a crash leaves the
    /// old journal or the new one, both whole. Appends wait while it rewrites.
    pub fn trim_journal(&self, before: u64) -> anyhow::Result<u64> {
        let mut journal = self.journal.lock().expect("journal poisoned");
        journal.failed()?;
        let (base, end) = (journal.layout.base, journal.end());
        ensure!(before <= end, "trimming to byte {before}, past the journal's end ({end})");
        let mut state = Vec::new();
        for (tile, Current { hash, etag }) in self.current.read().expect("store state poisoned").iter() {
            let held = Revision {
                tile: tile.index(),
                seen_ms: 0,
                modified_ms: None,
                hash: Some(hash.to_hex().to_string()),
                etag: Some(etag.0.clone()),
            };
            serde_json::to_writer(&mut state, &held)?;
            state.push(b'\n');
        }
        let kept = end - before;
        if before <= base || before - base < state.len() as u64 + kept {
            return Ok(0);
        }

        let header = Header { base: before, state_bytes: state.len() as u64 };
        let mut header_line = serde_json::to_vec(&header)?;
        header_line.push(b'\n');
        let temp = self.journal_path.with_extension(TEMP_EXTENSION);
        let write = || -> io::Result<()> {
            let mut new = File::create(&temp)?;
            new.write_all(&header_line)?;
            new.write_all(&state)?;
            let mut old = File::open(&self.journal_path)?;
            old.seek(SeekFrom::Start(journal.layout.physical(before)))?;
            io::copy(&mut old.take(kept), &mut new)?;
            new.sync_all()
        };
        write().with_context(|| format!("writing {}", temp.display()))?;
        fs::rename(&temp, &self.journal_path)
            .with_context(|| format!("replacing {}", self.journal_path.display()))?;
        // From here the old journal is gone: appending to its file would lose the lines.
        let reopened = sync_dir(&self.root).map_err(io::Error::other).and_then(|()| {
            OpenOptions::new().read(true).append(true).open(&self.journal_path)
        });
        journal.file = reopened.map_err(|error| journal.fail("reopening the trimmed journal", error))?;
        journal.layout = Layout::after(&header, header_line.len() as u64);
        journal.len = journal.layout.head + kept;
        journal.synced = Instant::now();
        journal.note_synced()?;
        Ok(before - base)
    }

    /// Stream the whole journal lines between logical offsets `from` and `to` into `each`,
    /// returning the offset after the last one. `from` must start a line.
    fn revisions(&self, from: u64, to: u64, mut each: impl FnMut(Revision) -> anyhow::Result<()>) -> anyhow::Result<u64> {
        read_lines(&self.journal_path, from, || Ok(Some(to)), usize::MAX, |revision, _| each(revision))
    }

    /// Delete every object no journal line from offset `from` on names: those only the lines
    /// before it name, which the timelapse holds once its encoder has read them, and any a
    /// crash left unnamed. `from` must start a line. Returns how many it deleted.
    ///
    /// It reads most of the journal without the prune lock, then one shard at a time takes
    /// the lock exclusively, catches up on the lines appended meanwhile, and deletes, so
    /// captures wait on at most one shard's deletions.
    pub fn prune(&self, from: u64) -> anyhow::Result<usize> {
        let mut named = HashSet::new();
        let mut read = self.name_objects(from, &mut named)?;
        let objects_dir = self.root.join(OBJECTS_DIR);
        let mut deleted = 0;
        for shard in 0..=u8::MAX {
            let _exclusive = self.pruning.write().expect("prune lock poisoned");
            read = self.name_objects(read, &mut named)?;
            let shard = objects_dir.join(format!("{shard:02x}"));
            for entry in fs::read_dir(&shard).with_context(|| format!("listing {}", shard.display()))? {
                let path = entry?.path();
                // Writers stage under the lock shared, which this one keeps out: a temp file
                // here is a crash's, perhaps a second link to an object, holding its space.
                if path.extension().is_some_and(|ext| ext == TEMP_EXTENSION) {
                    fs::remove_file(&path).with_context(|| format!("deleting {}", path.display()))?;
                    continue;
                }
                let hash = path.file_name().and_then(|name| name.to_str()).map(blake3::Hash::from_hex);
                let Some(Ok(hash)) = hash else { continue };
                if !named.contains(&hash) {
                    fs::remove_file(&path).with_context(|| format!("deleting {}", path.display()))?;
                    self.objects.fetch_sub(1, Ordering::Relaxed);
                    deleted += 1;
                }
            }
        }
        Ok(deleted)
    }

    /// Add the objects the journal names from offset `from` to its end into `named`,
    /// returning the offset read to.
    fn name_objects(&self, from: u64, named: &mut HashSet<blake3::Hash>) -> anyhow::Result<u64> {
        let end = self.journal_end();
        self.revisions(from, end, |revision| {
            if let Some(hash) = revision.hash {
                named.insert(blake3::Hash::from_hex(hash)?);
            }
            Ok(())
        })
    }

    fn object_path(&self, hash: &blake3::Hash) -> PathBuf {
        let hex = hash.to_hex();
        self.root
            .join(OBJECTS_DIR)
            .join(&hex[..2])
            .join(hex.as_str())
    }

    /// Sync the journal now. Call it before relying on every revision so far surviving a
    /// power loss, such as before saving a checkpoint or on shutdown. Once the journal has
    /// failed, this always fails.
    pub fn sync(&self) -> io::Result<()> {
        self.journal.lock().expect("journal poisoned").sync()
    }

    /// Make the next journal sync fail, as a failing disk would, and make it due on the next
    /// append.
    #[cfg(test)]
    fn fail_next_sync(&self) {
        let mut journal = self.journal.lock().expect("journal poisoned");
        journal.fail_next_sync = true;
        journal.synced = Instant::now().checked_sub(SYNC_EVERY).expect("uptime past a second");
    }

    /// Append `revision` on the blocking pool, after `before` (an object write) succeeds,
    /// then update the tile's current revision. Both run under the prune lock, shared.
    async fn append(
        &self,
        revision: Revision,
        before: impl FnOnce() -> anyhow::Result<()> + Send + 'static,
    ) -> anyhow::Result<()> {
        let mut line = serde_json::to_vec(&revision)?;
        line.push(b'\n');
        let (journal, current, pruning) =
            (self.journal.clone(), self.current.clone(), self.pruning.clone());
        #[cfg(test)]
        let during = self.during_write.lock().expect("hook poisoned").take();
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let _shared = pruning.read().expect("prune lock poisoned");
            before()?;
            #[cfg(test)]
            if let Some(during) = during {
                during();
            }
            let mut journal = journal.lock().expect("journal poisoned");
            journal.append(&line)?;
            // The line is in the history now, so it is the tile's current revision whatever
            // the sync below does. A failed sync fails the journal for good, so nothing can
            // follow it with a duplicate, and `check` reports it.
            apply(&mut current.write().expect("store state poisoned"), revision)?;
            journal.sync_if_due();
            Ok(())
        })
        .await?
    }
}

impl TileStore for BlobStore {
    async fn etag_of(&self, tile: TileId) -> anyhow::Result<Option<ETag>> {
        let current = self.current.read().expect("store state poisoned");
        Ok(current.get(&tile).map(|current| current.etag.clone()))
    }

    async fn put(
        &self,
        tile: TileId,
        bytes: &[u8],
        etag: ETag,
        modified_ms: Option<u64>,
    ) -> anyhow::Result<bool> {
        let etag = etag.bounded();
        let hash = blake3::hash(bytes);
        {
            let mut current = self.current.write().expect("store state poisoned");
            if let Some(same) = current.get_mut(&tile).filter(|current| current.hash == hash) {
                // The same bytes again: not a revision, only a fresher validator.
                same.etag = etag;
                return Ok(false);
            }
        }
        let object = self.object_path(&hash);
        let write = self.writes.fetch_add(1, Ordering::Relaxed);
        let temp = object.with_extension(format!("{write}.{TEMP_EXTENSION}"));
        let (png, objects) = (bytes.to_vec(), self.objects.clone());
        let revision = Revision {
            tile: tile.index(),
            seen_ms: now_ms(),
            modified_ms,
            hash: Some(hash.to_hex().to_string()),
            etag: Some(etag.0),
        };
        self.append(revision, move || {
            if write_object(&object, &temp, &png)? {
                objects.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        })
        .await?;
        Ok(true)
    }

    async fn clear(&self, tile: TileId) -> anyhow::Result<bool> {
        if !self.current.read().expect("store state poisoned").contains_key(&tile) {
            return Ok(false);
        }
        let revision = Revision {
            tile: tile.index(),
            seen_ms: now_ms(),
            modified_ms: None,
            hash: None,
            etag: None,
        };
        self.append(revision, || Ok(())).await?;
        Ok(true)
    }

    fn check(&self) -> anyhow::Result<()> {
        match self.failure.get() {
            Some(failure) => Err(anyhow!("the revision journal failed: {failure}; reopen the store")),
            None => Ok(()),
        }
    }
}

impl Journal {
    /// The logical offset after the last whole line.
    fn end(&self) -> u64 {
        self.layout.logical(self.len)
    }

    /// The recorded failure, if any, as an error.
    fn failed(&self) -> io::Result<()> {
        match self.failure.get() {
            Some(failure) => Err(io::Error::other(failure.clone())),
            None => Ok(()),
        }
    }

    /// Record `error` as the journal's failure (the first one wins) and return it.
    fn fail(&self, what: &str, error: io::Error) -> io::Error {
        let _ = self.failure.set(format!("{what}: {error}"));
        error
    }

    /// Append one whole line. A write that fails partway is trimmed back off; if even that
    /// fails, the journal fails for good rather than let a later append complete the
    /// fragment into a malformed line.
    fn append(&mut self, line: &[u8]) -> io::Result<()> {
        self.failed()?;
        if let Err(error) = self.file.write_all(line) {
            if let Err(trim) = self.file.set_len(self.len) {
                self.fail("trimming a partial line", trim);
            }
            return Err(error);
        }
        self.len += line.len() as u64;
        Ok(())
    }

    /// Sync if the last sync is [`SYNC_EVERY`] old. A failure is recorded, not returned:
    /// the line before it was stored, and [`TileStore::check`] reports the failure.
    fn sync_if_due(&mut self) {
        if self.synced.elapsed() >= SYNC_EVERY {
            let _recorded = self.sync();
        }
    }

    /// Sync now, then note the end in [`SYNCED_FILE`]. A failure fails the journal for good:
    /// what reached the disk is unknown.
    fn sync(&mut self) -> io::Result<()> {
        self.failed()?;
        #[cfg(test)]
        if std::mem::take(&mut self.fail_next_sync) {
            return Err(self.fail("syncing the journal", io::Error::other("injected failure")));
        }
        if let Err(error) = self.file.sync_data() {
            return Err(self.fail("syncing the journal", error));
        }
        self.synced = Instant::now();
        self.note_synced()
    }

    /// Note the end in [`SYNCED_FILE`] for readers outside the store, through a synced temp
    /// file and a rename, so a reader finds it whole. Its directory goes unsynced: a crash may
    /// undo the rename, leaving an earlier end or none, and an earlier end is one readers
    /// already passed, while with none every line on disk after the crash is there to stay.
    fn note_synced(&self) -> io::Result<()> {
        let temp = self.root.join(SYNCED_TEMP_FILE);
        let note = || -> io::Result<()> {
            let mut file = File::create(&temp)?;
            file.write_all(format!("{}\n", self.end()).as_bytes())?;
            file.sync_data()?;
            fs::rename(&temp, self.root.join(SYNCED_FILE))
        };
        note().map_err(|error| self.fail("noting the synced journal end", error))
    }
}

impl Drop for Journal {
    /// A last-chance sync for a store dropped without [`BlobStore::sync`]; its error has
    /// nowhere to go, which is why shutdown calls `sync` first. With every line synced,
    /// readers need no end to stop at.
    fn drop(&mut self) {
        if self.failure.get().is_none() && self.file.sync_data().is_ok() {
            let _ = fs::remove_file(self.root.join(SYNCED_FILE));
        }
    }
}

/// Create `dir` and any missing ancestors, syncing each new one's parent so the whole path
/// survives a crash.
pub fn create_dir_durably(dir: &Path) -> anyhow::Result<()> {
    let missing: Vec<&Path> = dir.ancestors().take_while(|ancestor| !ancestor.exists()).collect();
    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    for created in missing.into_iter().rev() {
        let parent = created.parent().filter(|parent| !parent.as_os_str().is_empty());
        sync_dir(parent.unwrap_or(Path::new(".")))?;
    }
    Ok(())
}

/// Make a directory's entries durable.
fn sync_dir(dir: &Path) -> anyhow::Result<()> {
    File::open(dir)
        .and_then(|dir| dir.sync_all())
        .with_context(|| format!("syncing {}", dir.display()))
}

/// Make `revision` the tile's current one: an object and validator, or nothing for a 404.
fn apply(current: &mut HashMap<TileId, Current>, revision: Revision) -> anyhow::Result<()> {
    let tile = TileId::from_index(revision.tile);
    match (revision.hash, revision.etag) {
        (Some(hash), Some(etag)) => {
            let hash = blake3::Hash::from_hex(&hash)?;
            current.insert(tile, Current { hash, etag: ETag(etag).bounded() });
        }
        (None, None) => {
            current.remove(&tile);
        }
        _ => return Err(anyhow!("a revision needs both a hash and an etag, or neither")),
    }
    Ok(())
}

fn now_ms() -> u64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    u64::try_from(since_epoch.as_millis()).unwrap_or(u64::MAX)
}

/// Write `body` as `object` unless it already exists, staging and syncing it at `temp`, and
/// make sure its directory entry is durable either way. Returns whether this call created it.
fn write_object(object: &Path, temp: &Path, body: &[u8]) -> anyhow::Result<bool> {
    let created = !object.exists() && publish(object, temp, body)?;
    // Whoever published the object, its name must survive a crash before a journal line
    // names it: another writer may have linked it and not synced the shard yet.
    let shard = object.parent().expect("object paths sit inside a shard directory");
    File::open(shard)?.sync_all()?;
    Ok(created)
}

/// Stage `bytes` at `temp`, sync them, and link them in as `object`. Returns whether this
/// call published it, rather than a concurrent writer of the same bytes.
fn publish(object: &Path, temp: &Path, bytes: &[u8]) -> io::Result<bool> {
    let mut file = File::create(temp)?;
    file.write_all(bytes)?;
    // Synced before publishing: a crash must not leave a short object that `exists()` skips.
    file.sync_data()?;
    // Unlike a rename, a hard link refuses to replace an object another writer just published.
    let published = match fs::hard_link(temp, object) {
        Ok(()) => true,
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => false,
        Err(err) => {
            let _ = fs::remove_file(temp);
            return Err(err);
        }
    };
    fs::remove_file(temp)?;
    Ok(published)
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
    async fn oversized_validators_are_discarded_on_replay_and_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(1, 2);
        let bytes = png("kept");
        let oversized = format!("\"{}\"", "x".repeat(255));
        let old = serde_json::json!({
            "tile": tile.index(), "seen_ms": 1, "hash": blake3::hash(&bytes).to_hex().as_str(),
            "etag": oversized,
        });
        fs::write(dir.path().join(JOURNAL_FILE), format!("{old}\n")).unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("")));
        assert!(!store.put(tile, &bytes, etag(&oversized), None).await.unwrap());
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("")));
    }

    #[tokio::test]
    async fn put_then_etag_of_returns_the_latest_etag() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let tile = TileId::new(1100, 671);

        assert_eq!(store.etag_of(tile).await.unwrap(), None);
        store.put(tile, &png("first"), etag("\"a\""), None).await.unwrap();
        store.put(tile, &png("second"), etag("\"b\""), None).await.unwrap();

        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("\"b\"")));
    }

    #[tokio::test]
    async fn identical_bytes_share_one_object() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();

        store
            .put(TileId::new(0, 0), &png("same"), etag("1"), None)
            .await
            .unwrap();
        store
            .put(TileId::new(5, 9), &png("same"), etag("2"), None)
            .await
            .unwrap();
        assert_eq!(store.object_count(), 1);

        store
            .put(TileId::new(0, 0), &png("other"), etag("3"), None)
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
                tokio::spawn(async move { store.put(TileId::new(x, 0), &png("same"), etag("1"), None).await })
            })
            .collect();
        for put in puts {
            put.await.unwrap().unwrap();
        }

        assert_eq!(store.object_count(), 1);
        let shard = dir.path().join(OBJECTS_DIR).join(&blake3::hash(&png("same")).to_hex()[..2]);
        let files = fs::read_dir(shard).unwrap().count();
        assert_eq!(files, 1, "only the object itself, no temp files");
    }

    /// A tile as Wplace serves one: an indexed PNG whose transparent entry has a colour too.
    /// Its pixel at `(x, y)` is palette entry `x * y % 4`, but for the first row's first 8,
    /// which spell `seed` in entries 0 and 1.
    fn indexed_png(seed: u8) -> Vec<u8> {
        const SIDE: usize = 64;
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, SIDE as u32, SIDE as u32);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_palette(vec![10, 20, 30, 237, 28, 36, 0, 0, 0, 255, 255, 255]);
        encoder.set_trns(vec![0]);
        let mut writer = encoder.write_header().unwrap();
        let mut indices: Vec<u8> = (0..SIDE * SIDE).map(|i| (i % SIDE * (i / SIDE) % 4) as u8).collect();
        for (bit, index) in indices[..8].iter_mut().enumerate() {
            *index = seed >> bit & 1;
        }
        writer.write_image_data(&indices).unwrap();
        writer.finish().unwrap();
        png
    }

    /// A small distinct PNG for each `name`.
    fn png(name: &str) -> Vec<u8> {
        indexed_png(blake3::hash(name.as_bytes()).as_bytes()[0])
    }

    fn object_of(store: &BlobStore, png: &[u8]) -> PathBuf {
        store.object_path(&blake3::hash(png))
    }

    fn journal_len(store: &BlobStore) -> u64 {
        fs::metadata(store.journal_path()).unwrap().len()
    }

    /// A prune deletes the objects only lines before its offset name, and keeps those a line
    /// from the offset on names, whether new or reused.
    #[tokio::test]
    async fn a_prune_deletes_only_objects_no_later_line_names() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let (gone, reused, new) = (png("gone"), png("reused"), png("new"));
        store.put(TileId::new(0, 0), &gone, etag("1"), None).await.unwrap();
        store.put(TileId::new(1, 0), &reused, etag("2"), None).await.unwrap();
        assert_eq!(store.prune(0).unwrap(), 0, "every line still names its object");

        let encoded = journal_len(&store);
        store.put(TileId::new(2, 0), &reused, etag("3"), None).await.unwrap();
        store.put(TileId::new(0, 0), &new, etag("4"), None).await.unwrap();

        assert_eq!(store.prune(encoded).unwrap(), 1);
        assert!(!object_of(&store, &gone).exists());
        assert!(object_of(&store, &reused).exists());
        assert!(object_of(&store, &new).exists());
        assert_eq!(store.object_count(), 2);
        drop(store);
        assert_eq!(BlobStore::open(dir.path()).unwrap().object_count(), 2);
    }

    /// A write a crash cut short, between staging its object and removing the staged link,
    /// leaves a temp file holding the object's space; the next prune frees it.
    #[tokio::test]
    async fn a_prune_deletes_what_a_crashed_write_left() {
        let dir = tempfile::tempdir().unwrap();
        let tile = png("crashed");
        let object = object_of(&BlobStore::open(dir.path()).unwrap(), &tile);
        let staged = object.with_extension(format!("7.{TEMP_EXTENSION}"));
        fs::write(&staged, &tile).unwrap();
        fs::hard_link(&staged, &object).unwrap();

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.prune(0).unwrap(), 1);
        assert!(!staged.exists() && !object.exists());
        assert_eq!(store.object_count(), 0);
    }

    /// A capture that finds its object already stored, while a prune that would delete it
    /// runs, keeps it: the prune waits for its journal line.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_capture_reusing_an_object_during_a_prune_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(BlobStore::open(dir.path()).unwrap());
        let body = png("reused");
        store.put(TileId::new(0, 0), &body, etag("1"), None).await.unwrap();
        let encoded = journal_len(&store);

        let (pruner, (sent, pruned)) = (store.clone(), std::sync::mpsc::channel());
        *store.during_write.lock().unwrap() = Some(Box::new(move || {
            assert!(object_of(&pruner, &body).exists(), "the write found it stored");
            let prune = std::thread::spawn(move || pruner.prune(encoded).unwrap());
            std::thread::sleep(Duration::from_millis(200));
            sent.send(prune).unwrap();
        }));
        store.put(TileId::new(1, 0), &png("reused"), etag("2"), None).await.unwrap();

        assert_eq!(pruned.recv().unwrap().join().unwrap(), 0);
        assert!(object_of(&store, &png("reused")).exists());
    }

    /// A capture of a body whose object was pruned stores the object again.
    #[tokio::test]
    async fn a_capture_of_a_pruned_object_stores_it_again() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let body = png("pruned");
        store.put(TileId::new(0, 0), &body, etag("1"), None).await.unwrap();
        assert_eq!(store.prune(journal_len(&store)).unwrap(), 1);
        store.put(TileId::new(1, 0), &body, etag("2"), None).await.unwrap();

        assert_eq!(fs::read(object_of(&store, &body)).unwrap(), body);
    }

    /// A trim drops the lines before its offset once they outweigh what it keeps. Offsets stay
    /// logical: the lines after it read back at the offsets they had, and the dropped ones
    /// can't be read. A reopen still knows every tile's validator, including those whose lines
    /// were dropped, and still drops a torn final line.
    #[tokio::test]
    async fn a_trimmed_journal_keeps_its_offsets_and_every_tiles_validator() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let (old, kept) = (TileId::new(0, 0), TileId::new(1, 0));
        for n in 0..20 {
            store.put(old, &png(&format!("old {n}")), etag(&n.to_string()), None).await.unwrap();
        }
        let cut = store.journal_end();
        store.put(kept, &png("kept"), etag("k1"), None).await.unwrap();
        let end = store.journal_end();

        assert_eq!(store.trim_journal(cut).unwrap(), cut);
        assert!(journal_len(&store) < end - cut + cut / 4, "{} bytes left", journal_len(&store));
        let mut lines = Vec::new();
        let read = read_journal(dir.path(), cut, |revision, at| {
            lines.push((revision.tile, at));
            Ok(())
        });
        assert_eq!((read.unwrap(), lines), (end, vec![(kept.index(), cut)]));
        assert!(read_journal(dir.path(), 0, |_, _| Ok(())).is_err(), "the dropped lines are gone");
        assert_eq!(store.trim_journal(end).unwrap(), 0, "one line is less than the state it costs");

        store.put(kept, &png("again"), etag("k2"), None).await.unwrap();
        drop(store);
        let mut journal = OpenOptions::new().append(true).open(dir.path().join(JOURNAL_FILE)).unwrap();
        journal.write_all(br#"{"tile":5,"hash":"ab"#).unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(old).await.unwrap(), Some(etag("19")));
        assert_eq!(store.etag_of(kept).await.unwrap(), Some(etag("k2")));
        assert_eq!(store.history(kept).unwrap().len(), 2);
        assert_eq!(store.history(old).unwrap(), [], "its lines were dropped");
        assert_eq!(journal_span(dir.path()).unwrap(), Some(cut..store.journal_end()));
    }

    #[tokio::test]
    async fn reopen_keeps_etags_and_objects() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(7, 8);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, &png("old"), etag("old"), None).await.unwrap();
            store.put(tile, &png("new"), etag("new"), None).await.unwrap();
            store
                .put(TileId::new(9, 9), &png("new"), etag("twin"), None)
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
    /// revisions, in order and timestamped, across a reopen, while sharing two objects. The
    /// server's change time is kept when it gave one.
    #[tokio::test]
    async fn history_keeps_every_revision_across_a_reopen() {
        const CHANGED: u64 = 1_796_675_480_000;
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(7, 8);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, &png("A"), etag("1"), Some(CHANGED)).await.unwrap();
            store.put(tile, &png("B"), etag("2"), None).await.unwrap();
            store.put(TileId::new(9, 9), &png("B"), etag("other"), None).await.unwrap();
        }

        let store = BlobStore::open(dir.path()).unwrap();
        store.put(tile, &png("A"), etag("3"), None).await.unwrap();

        let history = store.history(tile).unwrap();
        let etags: Vec<_> = history.iter().map(|revision| revision.etag.as_deref()).collect();
        assert_eq!(etags, [Some("1"), Some("2"), Some("3")]);
        assert_eq!(history[0].hash, history[2].hash, "A's revisions share an object");
        assert!(history.windows(2).all(|pair| pair[0].seen_ms <= pair[1].seen_ms));
        assert!(history[0].seen_ms > 1_700_000_000_000, "stamped with wall-clock time");
        assert_eq!((history[0].modified_ms, history[1].modified_ms), (Some(CHANGED), None));
        assert_eq!(store.object_count(), 2);
    }

    /// The same bytes served again, even under a new validator, are not a new revision; the
    /// fresher validator is still the one sent next.
    #[tokio::test]
    async fn the_same_bytes_again_are_not_a_new_revision() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let tile = TileId::new(4, 4);

        assert!(store.put(tile, &png("A"), etag("1"), None).await.unwrap());
        assert!(!store.put(tile, &png("A"), etag("1"), None).await.unwrap());
        assert!(!store.put(tile, &png("A"), etag("2"), None).await.unwrap());

        assert_eq!(store.history(tile).unwrap().len(), 1);
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("2")));
    }

    /// A painted tile that goes back to 404 is a revision too, so A → gone → A reads back as
    /// three, and the gap forgets the validator.
    #[tokio::test]
    async fn a_tile_gone_to_404_is_a_revision() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(2, 3);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            assert!(!store.clear(tile).await.unwrap(), "nothing to clear yet");
            store.put(tile, &png("A"), etag("1"), None).await.unwrap();
            assert!(store.clear(tile).await.unwrap());
            assert_eq!(store.etag_of(tile).await.unwrap(), None);
        }

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), None, "the gap survives a reopen");
        assert!(store.put(tile, &png("A"), etag("1"), None).await.unwrap());
        let hashes: Vec<_> = store.history(tile).unwrap().into_iter().map(|r| r.hash).collect();
        assert_eq!(hashes.len(), 3);
        assert_eq!((hashes[0].is_some(), hashes[1].is_none()), (true, true));
        assert_eq!(hashes[0], hashes[2]);
    }

    /// A failed sync fails the store for good. The revision whose append hit it is stored and
    /// current; `check` reports the failure; and a later sync can't report success, as one
    /// could on Linux after the kernel dropped the unwritten pages.
    #[tokio::test]
    async fn a_failed_sync_fails_the_store_for_good() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let tile = TileId::new(6, 6);
        store.check().unwrap();

        store.fail_next_sync();
        assert!(store.put(tile, &png("A"), etag("1"), None).await.unwrap(), "stored despite the sync");
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("1")));

        assert!(store.check().is_err());
        assert!(store.sync().is_err(), "a later sync still fails");
        assert!(store.put(tile, &png("B"), etag("2"), None).await.is_err());
        assert_eq!(store.history(tile).unwrap().len(), 1, "no duplicate, nothing after");
    }

    /// Only one process may write a store: a second open fails until the first is dropped.
    #[test]
    fn a_second_open_of_the_same_store_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let first = BlobStore::open(dir.path()).unwrap();

        let second = BlobStore::open(dir.path()).err().expect("a second open must fail");
        assert!(format!("{second:#}").contains("in use"), "{second:#}");

        drop(first);
        BlobStore::open(dir.path()).unwrap();
    }

    #[tokio::test]
    async fn reopen_drops_a_torn_final_journal_line() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId::new(1, 2);
        {
            let store = BlobStore::open(dir.path()).unwrap();
            store.put(tile, &png("kept"), etag("kept"), None).await.unwrap();
        }
        let journal = dir.path().join(JOURNAL_FILE);
        let mut text = fs::read(&journal).unwrap();
        text.extend_from_slice(br#"{"tile":5,"hash":"ab"#);
        fs::write(&journal, text).unwrap();

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("kept")));
        store.put(tile, &png("after"), etag("after"), None).await.unwrap();
        drop(store);

        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.etag_of(tile).await.unwrap(), Some(etag("after")));
    }

    /// A reader outside the store, such as the encoder, sees a line only once it is synced:
    /// a node crash could still take back one that isn't, and the reader's offset with it.
    #[tokio::test]
    async fn readers_see_only_synced_lines() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let lines = || {
            let mut tiles = Vec::<u32>::new();
            read_journal(dir.path(), 0, |revision, _| {
                tiles.push(revision.tile);
                Ok(())
            })
            .unwrap();
            tiles
        };

        store.put(TileId::new(1, 0), &png("a"), etag("a"), None).await.unwrap();
        assert_eq!(lines(), [0; 0], "appended, not yet synced");
        store.sync().unwrap();
        assert_eq!(lines(), [1]);
    }

    /// A synced end a crash left behind a reader's offset, or an empty one, reads nothing
    /// new, without failing.
    #[tokio::test]
    async fn a_synced_end_behind_the_reader_reads_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        store.put(TileId::new(1, 0), &png("a"), etag("a"), None).await.unwrap();
        store.sync().unwrap();
        let end = read_journal(dir.path(), 0, |_, _| Ok(())).unwrap();

        for lagging in ["", "1\n"] {
            fs::write(dir.path().join(SYNCED_FILE), lagging).unwrap();
            assert_eq!(read_journal(dir.path(), end, |_, _| Ok(())).unwrap(), end);
        }
    }
}
