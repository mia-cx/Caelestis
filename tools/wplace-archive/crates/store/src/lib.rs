//! **wpa-store** — content-addressed, deduplicating tile blobs with a revision history.
//!
//! Each distinct tile body is stored once at `root/objects/<aa>/<hash>`, where `<hash>` is
//! the blake3 hex digest of the PNG the server sent and `<aa>` that digest's first byte. The
//! object holds the same image as lossless WebP ([`to_webp`]); naming it by the PNG lets an
//! unchanged body be recognised without converting it. Tiles with identical bytes, and a
//! tile that returns to an earlier body, share one object. An object's bytes and its
//! directory entry are synced before any journal line names it, so a crash never leaves a
//! short or missing object behind a revision. Stores written before WebP hold PNG objects;
//! [`BlobStore::webp_object`] reads either as WebP.
//!
//! The revision journal, `root/revisions.jsonl`, is the archive's history: one line per
//! revision, naming the tile, its object and `ETag` (or neither, when the tile went back to
//! 404), and when it was stored. Lines are never rewritten. The same bytes served again are
//! not a new revision. `open` streams the journal to find each tile's current revision (the
//! last line per tile wins) and trims a torn final line left by a crash; a failed append is
//! trimmed the same way, so the journal only ever holds whole lines. Appends are synced at
//! least every [`SYNC_EVERY`] while writing and on [`BlobStore::sync`]; a failed sync stops
//! further appends until the store is reopened.
//!
//! Packing moves history to long-term storage: once a pack holds the journal up to some
//! offset ([`BlobStore::set_packed`]), [`BlobStore::prune`] deletes the objects no later line
//! names. A write holds the prune lock shared from the moment it finds its object present
//! until its line is appended, and the prune holds it exclusively, so a capture never names
//! an object the prune deletes.
//!
//! One process at a time: `open` takes an exclusive lock on `root/lock` for the store's life.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, anyhow, ensure};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use wpa_contracts::{ETag, TileId, TileStore};

const OBJECTS_DIR: &str = "objects";
const JOURNAL_FILE: &str = "revisions.jsonl";
const LOCK_FILE: &str = "lock";
/// The journal offset packed up to, as decimal text.
const PACKED_FILE: &str = "packed";
const TEMP_EXTENSION: &str = "tmp";
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
/// libwebp's effort setting for captures: measured 11–58 ms per 1000×1000 tile.
const WEBP_METHOD: i32 = 2;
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

/// The journal file, its length up to the last whole line, and when it was last synced.
struct Journal {
    file: File,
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
/// WebP conversions run on the blocking pool, at most one per core at once, so a pass over
/// many new tiles waits on the CPU instead of piling up. Object writes run concurrently on
/// the blocking pool too. Journal appends are serialized behind their own lock, also on the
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
    /// One permit per core, for WebP conversions.
    converting: Semaphore,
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
        let mut current = HashMap::new();
        let whole = for_each_revision(BufReader::new(&file), |revision| {
            apply(&mut current, revision)
        })
        .with_context(|| format!("replaying {}", journal_path.display()))?;
        // Drop a torn final line, so the next append starts on a line boundary.
        file.set_len(whole)
            .with_context(|| format!("trimming {}", journal_path.display()))?;

        let failure = Arc::new(OnceLock::new());
        Ok(Self {
            root: root.to_owned(),
            journal_path,
            current: Arc::new(RwLock::new(current)),
            journal: Arc::new(Mutex::new(Journal {
                file,
                len: whole,
                synced: Instant::now(),
                failure: failure.clone(),
                #[cfg(test)]
                fail_next_sync: false,
            })),
            pruning: Arc::default(),
            converting: Semaphore::new(std::thread::available_parallelism().map_or(1, usize::from)),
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

    /// Every stored revision of `tile`, oldest first.
    pub fn history(&self, tile: TileId) -> anyhow::Result<Vec<Revision>> {
        let mut revisions = Vec::new();
        for_each_revision(BufReader::new(File::open(&self.journal_path)?), |revision| {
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

    /// Stream the whole journal lines between byte offsets `from` and `to` into `each`,
    /// returning the offset after the last one. `from` must start a line.
    pub fn revisions(
        &self,
        from: u64,
        to: u64,
        each: impl FnMut(Revision) -> anyhow::Result<()>,
    ) -> anyhow::Result<u64> {
        let mut file = File::open(&self.journal_path)
            .with_context(|| format!("opening {}", self.journal_path.display()))?;
        file.seek(SeekFrom::Start(from))?;
        let read = for_each_revision(BufReader::new(file.take(to.saturating_sub(from))), each)
            .with_context(|| format!("reading {} from byte {from}", self.journal_path.display()))?;
        Ok(from + read)
    }

    /// The journal offset a pack holds every line up to; 0 before the first pack.
    pub fn packed(&self) -> anyhow::Result<u64> {
        let path = self.root.join(PACKED_FILE);
        match fs::read_to_string(&path) {
            Ok(text) => text.trim().parse().with_context(|| format!("reading {}", path.display())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
            Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
        }
    }

    /// Record durably that a pack on long-term storage holds every journal line up to
    /// `offset`, which must end a line. Call it only once that pack is durable: from then
    /// on, [`BlobStore::prune`] may delete the objects those lines name.
    pub fn set_packed(&self, offset: u64) -> anyhow::Result<()> {
        let len = self.journal.lock().expect("journal poisoned").len;
        ensure!(offset <= len, "packed offset {offset} is past the journal's end ({len})");
        let path = self.root.join(PACKED_FILE);
        let temp = path.with_extension(TEMP_EXTENSION);
        let mut file = File::create(&temp)?;
        writeln!(file, "{offset}")?;
        file.sync_all()?;
        fs::rename(&temp, &path).with_context(|| format!("writing {}", path.display()))?;
        sync_dir(&self.root)
    }

    /// The object `hash` (a blake3 hex digest) as WebP, converting an object stored as PNG
    /// before captures were WebP.
    pub fn webp_object(&self, hash: &str) -> anyhow::Result<Vec<u8>> {
        let hash = blake3::Hash::from_hex(hash)?;
        let path = self.object_path(&hash);
        let bytes = fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
        match bytes.starts_with(PNG_MAGIC) {
            true => to_webp(&bytes).with_context(|| format!("converting {}", path.display())),
            false => Ok(bytes),
        }
    }

    /// Delete every object no journal line after the packed offset ([`BlobStore::packed`])
    /// names: those a pack holds, and any a crash left unnamed. Returns how many it deleted.
    ///
    /// It reads most of the journal without the prune lock, then one shard at a time takes
    /// the lock exclusively, catches up on the lines appended meanwhile, and deletes, so
    /// captures wait on at most one shard's deletions.
    pub fn prune(&self) -> anyhow::Result<usize> {
        let mut named = HashSet::new();
        let mut read = self.name_objects(self.packed()?, &mut named)?;
        let objects_dir = self.root.join(OBJECTS_DIR);
        let mut deleted = 0;
        for shard in 0..=u8::MAX {
            let _exclusive = self.pruning.write().expect("prune lock poisoned");
            read = self.name_objects(read, &mut named)?;
            let shard = objects_dir.join(format!("{shard:02x}"));
            for entry in fs::read_dir(&shard).with_context(|| format!("listing {}", shard.display()))? {
                let path = entry?.path();
                let hash = path.file_name().and_then(|name| name.to_str()).map(blake3::Hash::from_hex);
                // Temp files belong to writers, which the lock keeps out, or to a crash.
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
        let len = self.journal.lock().expect("journal poisoned").len;
        self.revisions(from, len, |revision| {
            if let Some(hash) = revision.hash {
                named.insert(blake3::Hash::from_hex(hash)?);
            }
            Ok(())
        })
    }

    /// `png` as lossless WebP, on the blocking pool once a conversion permit is free.
    async fn convert(&self, png: Vec<u8>) -> anyhow::Result<Vec<u8>> {
        let _permit = self.converting.acquire().await?;
        tokio::task::spawn_blocking(move || to_webp(&png)).await?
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
        // Convert ahead of the prune lock; under it, an object pruned meanwhile is
        // converted after all.
        let webp = match object.exists() {
            true => None,
            false => Some(self.convert(bytes.to_vec()).await?),
        };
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
            if write_object(&object, &temp, || webp.map_or_else(|| to_webp(&png), Ok))? {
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

    /// Sync now. A failure fails the journal for good: what reached the disk is unknown.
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
        Ok(())
    }
}

impl Drop for Journal {
    /// A last-chance sync for a store dropped without [`BlobStore::sync`]; its error has
    /// nowhere to go, which is why shutdown calls `sync` first.
    fn drop(&mut self) {
        if self.failure.get().is_none() {
            let _ = self.file.sync_data();
        }
    }
}

/// Create `dir` and any missing ancestors, syncing each new one's parent so the whole path
/// survives a crash.
fn create_dir_durably(dir: &Path) -> anyhow::Result<()> {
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
            current.insert(tile, Current { hash, etag: ETag(etag) });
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

/// Convert a PNG to lossless WebP: libwebp at [`WEBP_METHOD`], keeping the colour of
/// transparent pixels too, so decoding gives back the PNG's pixels exactly, as 8-bit RGBA.
pub fn to_webp(png: &[u8]) -> anyhow::Result<Vec<u8>> {
    let mut decoder = png::Decoder::new(io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info()?;
    let mut pixels = vec![0; reader.output_buffer_size().context("PNG too large")?];
    let frame = reader.next_frame(&mut pixels)?;
    pixels.truncate(frame.buffer_size());
    let rgba = match frame.color_type {
        png::ColorType::Rgba => pixels,
        png::ColorType::Rgb => pixels.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => pixels.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Grayscale => pixels.iter().flat_map(|&v| [v, v, v, 255]).collect(),
        png::ColorType::Indexed => unreachable!("EXPAND expands palettes"),
    };
    let mut config = webp::WebPConfig::new().map_err(|()| anyhow!("initialising libwebp"))?;
    config.lossless = 1;
    config.method = WEBP_METHOD;
    config.exact = 1;
    let encoded = webp::Encoder::from_rgba(&rgba, frame.width, frame.height)
        .encode_advanced(&config)
        .map_err(|error| anyhow!("encoding WebP: {error:?}"))?;
    Ok(encoded.to_vec())
}

/// Write `body()` as `object` unless it already exists, staging and syncing it at `temp`,
/// and make sure its directory entry is durable either way. Returns whether this call
/// created it.
fn write_object(
    object: &Path,
    temp: &Path,
    body: impl FnOnce() -> anyhow::Result<Vec<u8>>,
) -> anyhow::Result<bool> {
    let created = !object.exists() && publish(object, temp, &body()?)?;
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

/// Stream the journal's whole lines into `each`, returning their total length in bytes. A
/// final line without its newline is a write torn by a crash and is skipped; any other
/// unreadable line is an error.
fn for_each_revision(
    mut reader: impl BufRead,
    mut each: impl FnMut(Revision) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let (mut line, mut whole, mut number) = (Vec::new(), 0, 0_u64);
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 || line.last() != Some(&b'\n') {
            return Ok(whole);
        }
        number += 1;
        let revision = serde_json::from_slice(&line).with_context(|| format!("line {number}"))?;
        each(revision).with_context(|| format!("line {number}"))?;
        whole += read as u64;
    }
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

    /// A PNG's pixels as 8-bit RGBA.
    fn png_rgba(png: &[u8]) -> Vec<u8> {
        let mut decoder = png::Decoder::new(io::Cursor::new(png));
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut reader = decoder.read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!(frame.color_type, png::ColorType::Rgba);
        pixels
    }

    fn webp_rgba(webp: &[u8]) -> Vec<u8> {
        let mut decoder = image_webp::WebPDecoder::new(io::Cursor::new(webp)).unwrap();
        assert!(decoder.has_alpha());
        let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
        decoder.read_image(&mut pixels).unwrap();
        pixels
    }

    fn object_of(store: &BlobStore, png: &[u8]) -> PathBuf {
        store.object_path(&blake3::hash(png))
    }

    /// The object under the fetched PNG's hash is lossless WebP: it decodes to the PNG's
    /// pixels exactly, the colour under transparent pixels included.
    #[tokio::test]
    async fn an_object_is_the_fetched_png_as_lossless_webp() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let fetched = indexed_png(0);

        store.put(TileId::new(3, 4), &fetched, etag("x"), None).await.unwrap();

        let object = fs::read(object_of(&store, &fetched)).unwrap();
        assert!(object.starts_with(b"RIFF") && &object[8..12] == b"WEBP");
        let pixels = png_rgba(&fetched);
        assert!(pixels.chunks(4).any(|p| p == [10, 20, 30, 0]), "transparent with a colour");
        assert_eq!(webp_rgba(&object), pixels);
    }

    /// An object stored as PNG before captures were WebP reads back as WebP all the same.
    #[test]
    fn a_png_object_reads_as_webp() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let fetched = indexed_png(1);
        fs::write(object_of(&store, &fetched), &fetched).unwrap();

        let hash = blake3::hash(&fetched).to_hex();
        assert_eq!(webp_rgba(&store.webp_object(&hash).unwrap()), png_rgba(&fetched));
    }

    fn journal_len(store: &BlobStore) -> u64 {
        fs::metadata(store.journal_path()).unwrap().len()
    }

    /// A prune deletes the objects only packed lines name, and keeps those a line after the
    /// packed offset names, whether new or reused.
    #[tokio::test]
    async fn a_prune_deletes_only_packed_objects_no_later_line_names() {
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let (gone, reused, new) = (png("gone"), png("reused"), png("new"));
        store.put(TileId::new(0, 0), &gone, etag("1"), None).await.unwrap();
        store.put(TileId::new(1, 0), &reused, etag("2"), None).await.unwrap();
        assert_eq!(store.prune().unwrap(), 0, "nothing is packed yet");

        store.set_packed(journal_len(&store)).unwrap();
        store.put(TileId::new(2, 0), &reused, etag("3"), None).await.unwrap();
        store.put(TileId::new(0, 0), &new, etag("4"), None).await.unwrap();

        assert_eq!(store.prune().unwrap(), 1);
        assert!(!object_of(&store, &gone).exists());
        assert!(object_of(&store, &reused).exists());
        assert!(object_of(&store, &new).exists());
        assert_eq!(store.object_count(), 2);
        drop(store);
        assert_eq!(BlobStore::open(dir.path()).unwrap().object_count(), 2);
    }

    /// A capture that finds its object already stored, while a prune that would delete it
    /// runs, keeps it: the prune waits for its journal line.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_capture_reusing_an_object_during_a_prune_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(BlobStore::open(dir.path()).unwrap());
        let body = png("reused");
        store.put(TileId::new(0, 0), &body, etag("1"), None).await.unwrap();
        store.set_packed(journal_len(&store)).unwrap();

        let (pruner, (sent, pruned)) = (store.clone(), std::sync::mpsc::channel());
        *store.during_write.lock().unwrap() = Some(Box::new(move || {
            assert!(object_of(&pruner, &body).exists(), "the write found it stored");
            let prune = std::thread::spawn(move || pruner.prune().unwrap());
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
        store.set_packed(journal_len(&store)).unwrap();
        assert_eq!(store.prune().unwrap(), 1);
        store.put(TileId::new(1, 0), &body, etag("2"), None).await.unwrap();

        assert_eq!(webp_rgba(&fs::read(object_of(&store, &body)).unwrap()), png_rgba(&body));
    }

    /// The packed offset survives a reopen, and can't run past the journal.
    #[tokio::test]
    async fn the_packed_offset_is_durable() {
        let dir = tempfile::tempdir().unwrap();
        {
            let store = BlobStore::open(dir.path()).unwrap();
            assert_eq!(store.packed().unwrap(), 0);
            store.put(TileId::new(0, 0), &png("a"), etag("1"), None).await.unwrap();
            let len = journal_len(&store);
            assert!(store.set_packed(len + 1).is_err());
            store.set_packed(len).unwrap();
        }
        let store = BlobStore::open(dir.path()).unwrap();
        assert_eq!(store.packed().unwrap(), journal_len(&store));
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
}
