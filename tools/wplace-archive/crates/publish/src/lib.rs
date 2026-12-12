//! Publish the timelapse in two steps. [`Publisher::encode`] encodes the archive's journal
//! since the last encode, at most [`Publisher::encoding_at_most`] revisions of it, into a local
//! timelapse directory and rolls the archive's activity counts up into its trend dataset
//! ([`wpa_activity::roll_up_trends`]); [`Publisher::upload`] uploads what changed to an
//! S3-compatible bucket such as R2. `wpa-encoder` encodes often and uploads rarely, reading
//! each store without its lock while the archiver captures into it; the archiver deletes the
//! captures the timelapse's manifest says are encoded. One shard of a sharded archive publishes
//! its own part ([`Publisher::for_shard`]). [`Uploader`] is the upload step alone, for a
//! directory written some other way.
//!
//! Uploads go segments and trend blocks first, then page and trend indexes, then the
//! manifest, so a viewer never reads a file that names one the bucket lacks. Each phase keeps
//! an upload record in the directory, `.publish-uploaded-<destination>.<phase>.jsonl`: a line
//! per file it uploaded that is still there, with the file's size, modification time and
//! checksum, sorted in the order [`Uploader::upload`] walks the directory. An upload walks the
//! files and the record side by side, so neither is ever held in memory whole, and writes the
//! next record as it goes, which drops the files deleted since. A file whose size and time
//! match isn't read; one whose checksum matches isn't sent again. An upload that fails
//! part-way keeps what it sent in the record, so the next resumes where it stopped.
//!
//! The S3 client is `object_store`'s: maintained by Apache Arrow, it signs requests, retries
//! transient failures, and takes a custom endpoint, which is all R2 needs.
//!
//! A publisher [`freeing`](Publisher::freeing) its timelapse directory deletes, after each
//! upload, each segment the upload record shows uploaded as it is now, except every page's
//! last, which the next encode resumes. A step that fails fails its encode or upload, and the
//! next one runs it again.

use std::cell::Cell;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fmt;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use anyhow::Context;
use futures::{StreamExt, future, stream};
use object_store::aws::AmazonS3Builder;
use object_store::local::LocalFileSystem;
use object_store::path::Path as Key;
use object_store::{Attribute, Attributes, ObjectStore, PutOptions, PutPayload};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use wpa_codec::manifest::PageIndex;
use wpa_pyramid::{SHARD_LEVEL, TOP};

/// The environment variables holding the bucket's access key, never the config file.
pub const ACCESS_KEY_ID: &str = "R2_ACCESS_KEY_ID";
pub const SECRET_ACCESS_KEY: &str = "R2_SECRET_ACCESS_KEY";
/// An endpoint with this prefix is a local directory standing in for a bucket.
pub const FILE_SCHEME: &str = "file://";
/// The share of its interval a publish may take, leaving the rest as headroom.
pub const SAFETY_SHARE: f64 = 0.5;

const MANIFEST: &str = "manifest.json";
const PAGES: &str = "pages";
const TRENDS: &str = "trends";
/// Where each shard's manifest and trends go in the bucket: `shards/<index>/`.
const SHARDS: &str = "shards";
/// The upload record's name, before the destination it records.
const UPLOADED: &str = ".publish-uploaded";
/// Files read and uploaded at once.
const PARALLEL: usize = 64;
/// Files the walk runs ahead of the oldest unfinished one. Most files a walk passes are
/// unchanged and finish at once, so only a window of many files keeps [`PARALLEL`] uploads
/// busy: with a window of 16, a walk where one file in twelve changed had one upload in flight.
const WINDOW: usize = 4096;

/// An S3-compatible bucket and the keys to it, or with a `file://` endpoint a local directory
/// standing in for one: `<endpoint path>/<name>`, needing no keys. No `Debug`, so the secret
/// never prints.
#[derive(Clone)]
pub struct Bucket {
    pub endpoint: String,
    pub name: String,
    pub access_key_id: String,
    pub secret_access_key: String,
}

impl Bucket {
    /// The configured bucket, with its keys from [`ACCESS_KEY_ID`] and [`SECRET_ACCESS_KEY`]
    /// unless it is a directory.
    pub fn from_env(publish: &wpa_config::Publish) -> anyhow::Result<Self> {
        Self::with_env_keys(&publish.endpoint, &publish.bucket)
    }

    /// The bucket `name` at `endpoint`, with its keys from [`ACCESS_KEY_ID`] and
    /// [`SECRET_ACCESS_KEY`] unless it is a directory.
    pub fn with_env_keys(endpoint: &str, name: &str) -> anyhow::Result<Self> {
        let local = endpoint.starts_with(FILE_SCHEME);
        let var = |name| match local {
            true => Ok(String::new()),
            false => std::env::var(name).with_context(|| format!("{name} must be set to publish")),
        };
        Ok(Self {
            endpoint: endpoint.to_owned(),
            name: name.to_owned(),
            access_key_id: var(ACCESS_KEY_ID)?,
            secret_access_key: var(SECRET_ACCESS_KEY)?,
        })
    }

    /// The directory standing in for the bucket, if the endpoint is a `file://` path.
    pub fn directory(&self) -> Option<PathBuf> {
        let root = self.endpoint.strip_prefix(FILE_SCHEME)?;
        Some(Path::new(root).join(&self.name))
    }

    /// A client for the bucket. It holds a connection pool, so keep it within the async
    /// runtime that first uses it.
    pub fn client(&self) -> anyhow::Result<Arc<dyn ObjectStore>> {
        if let Some(directory) = self.directory() {
            fs::create_dir_all(&directory)
                .with_context(|| format!("creating {}", directory.display()))?;
            let local = LocalFileSystem::new_with_prefix(&directory)
                .with_context(|| format!("opening {}", directory.display()))?;
            return Ok(Arc::new(local));
        }
        let s3 = AmazonS3Builder::new()
            .with_endpoint(&self.endpoint)
            .with_bucket_name(&self.name)
            .with_access_key_id(&self.access_key_id)
            .with_secret_access_key(&self.secret_access_key)
            // R2 takes any region; "auto" is its own.
            .with_region("auto")
            .with_allow_http(self.endpoint.starts_with("http://"))
            .build()
            .context("configuring the publish bucket")?;
        Ok(Arc::new(s3))
    }
}

/// What the encodes and upload of one publish cycle did and cost: [`Publisher::encode`] and
/// [`Publisher::upload`] add to it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Report {
    /// Captured changes (journal revisions) encoded.
    pub changes: usize,
    /// Encoding the timelapse and rolling up the trends.
    pub encode: Duration,
    /// Uploading, and deleting the segments uploaded.
    pub upload: Duration,
    pub files: usize,
    pub bytes: u64,
    /// Segments deleted from the timelapse directory once uploaded.
    pub segments: usize,
}

impl Report {
    /// Captured changes per second the pipeline sustains at this cycle's cost per change,
    /// while publishing takes at most [`SAFETY_SHARE`] of the time. The interval cancels out:
    /// twice the interval brings twice the changes to publish in twice the time. `None` when
    /// nothing was encoded, which says nothing about the cost.
    pub fn sustainable_rate(&self) -> Option<f64> {
        let seconds = (self.encode + self.upload).as_secs_f64();
        (self.changes > 0).then(|| SAFETY_SHARE * self.changes as f64 / seconds.max(f64::EPSILON))
    }
}

impl fmt::Display for Report {
    /// One line, e.g. `published 1200 changes: encoded in 2.1s, uploaded 40 files (3.2 MB)
    /// in 4.0s; freed 30 segments; sustains 76 changes/s`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "published {} changes: encoded in {:.1}s, uploaded {} files ({:.1} MB) in {:.1}s",
            self.changes,
            self.encode.as_secs_f64(),
            self.files,
            self.bytes as f64 / 1e6,
            self.upload.as_secs_f64(),
        )?;
        if self.segments > 0 {
            write!(f, "; freed {} segments", self.segments)?;
        }
        match self.sustainable_rate() {
            Some(rate) => write!(f, "; sustains {rate:.0} changes/s"),
            None => Ok(()),
        }
    }
}

/// Encodes an archive store into a timelapse directory and uploads it to a bucket.
pub struct Publisher {
    store: PathBuf,
    uploader: Uploader,
    /// Journal revisions one encode reads at most.
    max_revisions: usize,
    /// Delete the segments each upload sent, as the crate docs describe.
    freeing: bool,
}

impl Publisher {
    /// Publish `store`'s journal through the timelapse directory `dir` to `bucket`. Checks
    /// the bucket's settings now, rather than at the first publish.
    pub fn new(store: PathBuf, dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        let uploader = Uploader::new(dir, bucket)?;
        Ok(Self { store, uploader, max_revisions: usize::MAX, freeing: false })
    }

    /// Delete each segment once uploaded, but every page's last, as the crate docs describe.
    pub fn freeing(self) -> Self {
        Self { freeing: true, ..self }
    }

    /// Read at most `max_revisions` journal lines an encode, so a backlog encodes in batches.
    pub fn encoding_at_most(self, max_revisions: usize) -> Self {
        Self { max_revisions, ..self }
    }

    /// Publish as shard `index` of a sharded archive: pages at levels 0 to
    /// [`SHARD_LEVEL`] go to their usual keys, which no other shard writes, while the
    /// manifest and trends go under `shards/<index>/`, for `wpa-merge` to combine. Pages
    /// above [`SHARD_LEVEL`] straddle shards, so a shard never encodes them.
    pub fn for_shard(self, index: u32) -> Self {
        let uploader = Uploader { shard: Some(index), ..self.uploader };
        Self { uploader, ..self }
    }

    /// Encode what the journal gained since the last encode, up to the cap, and roll up the
    /// activity counts the archiver has synced since. Adds what it did to `report`, and returns
    /// whether it stopped at the cap, so the journal may hold more to encode now. Blocks. After
    /// a failure, the next call finishes the job.
    pub fn encode(&self, report: &mut Report) -> anyhow::Result<bool> {
        let started = Instant::now();
        let dir = &self.uploader.dir;
        let top = if self.uploader.shard.is_some() { SHARD_LEVEL } else { TOP };
        let summary = wpa_encode::encode_up_to(&self.store, dir, top, self.max_revisions)
            .context("encoding the timelapse")?;
        report.changes += summary.revisions;
        wpa_activity::roll_up_trends(&self.store, dir)
            .context("rolling up the activity trends")?;
        report.encode += started.elapsed();
        Ok(summary.capped)
    }

    /// Upload every file that changed since the last successful upload, manifest last, then,
    /// if [`freeing`](Publisher::freeing), delete the segments uploaded that the next encode
    /// doesn't resume. Adds what it did to `report`. Blocks until all are done, so call it
    /// outside any async runtime: the upload runs on its own. After a failure, the next call
    /// finishes the job.
    pub fn upload(&self, report: &mut Report) -> anyhow::Result<()> {
        let started = Instant::now();
        let Sent { files, bytes } = self.uploader.upload()?;
        (report.files, report.bytes) = (report.files + files, report.bytes + bytes);
        if self.freeing {
            report.segments += self.uploader.prune_segments().context("pruning uploaded segments")?;
        }
        report.upload += started.elapsed();
        Ok(())
    }

    /// [`encode`](Self::encode), then [`upload`](Self::upload).
    pub fn publish(&self) -> anyhow::Result<Report> {
        let mut report = Report::default();
        self.encode(&mut report)?;
        self.upload(&mut report)?;
        Ok(report)
    }
}

/// What one [`Uploader::upload`] sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sent {
    pub files: usize,
    pub bytes: u64,
}

/// Uploads what changed in a timelapse directory to a bucket, manifest last: the publisher's
/// last step, and `wpa-merge`'s.
pub struct Uploader {
    dir: PathBuf,
    bucket: Bucket,
    /// The shard this directory is, if it is one of several.
    shard: Option<u32>,
    /// Prepended to every bucket key: empty, or a folder ending in `/`.
    prefix: String,
}

impl Uploader {
    /// Upload the timelapse directory `dir` to `bucket`. Checks the bucket's settings now,
    /// rather than at the first upload.
    pub fn new(dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        bucket.client()?;
        Ok(Self { dir, bucket, shard: None, prefix: String::new() })
    }

    /// Upload into the bucket's folder `prefix` (e.g. `eralyon`) rather than its root, for a
    /// timelapse published beside another.
    pub fn under(self, prefix: &str) -> Self {
        let prefix = prefix.trim_matches('/');
        let prefix = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
        Self { prefix, ..self }
    }

    /// Upload every file that changed since the last successful upload, manifest last.
    /// Blocks until all are done, so call it outside any async runtime: it runs its own.
    /// After a failure, the next call finishes the job.
    pub fn upload(&self) -> anyhow::Result<Sent> {
        // A client and runtime per upload: hourly at most, and a connection pool never
        // outlives the runtime that drives it.
        let client = self.bucket.client()?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let (files, bytes) = runtime
            .block_on(self.upload_with(&*client))
            .context("uploading the timelapse")?;
        Ok(Sent { files, bytes })
    }

    /// The bucket key of the timelapse directory's file `key`.
    fn bucket_key(&self, key: &str) -> String {
        let prefix = &self.prefix;
        match self.shard {
            Some(index) if !key.starts_with(PAGES) => format!("{prefix}{SHARDS}/{index}/{key}"),
            _ => format!("{prefix}{key}"),
        }
    }

    async fn upload_with(&self, client: &dyn ObjectStore) -> anyhow::Result<(usize, u64)> {
        let records = Records::open(&self.dir, &self.bucket)?;
        let (mut files, mut bytes) = (0, 0);
        for phase in Phase::ALL {
            let sent = self.upload_phase(client, &records, phase).await?;
            (files, bytes) = (files + sent.files, bytes + sent.bytes);
        }
        Ok((files, bytes))
    }

    /// Upload the files of `phase` that changed since their record, walking the files and the
    /// phase's record side by side, in order, and writing its next record as each upload
    /// completes. After a failure, start nothing new but record the uploads still in flight,
    /// and keep the records of the files not reached, so the next upload resumes here.
    async fn upload_phase(
        &self,
        client: &dyn ObjectStore,
        records: &Records,
        phase: Phase,
    ) -> anyhow::Result<Sent> {
        let mut previous = records.read(phase)?;
        let mut next = records.write(phase)?;
        let keys: Box<dyn Iterator<Item = io::Result<String>>> = match phase {
            // A merge before any shard has published has no manifest yet.
            Phase::Manifest => {
                Box::new(self.dir.join(MANIFEST).exists().then(|| Ok(MANIFEST.to_owned())).into_iter())
            }
            _ => Box::new(
                published_files(&self.dir)
                    .filter(move |key| key.as_ref().map_or(true, |key| Phase::of(key) == phase)),
            ),
        };
        let stopped = Cell::new(false);
        let permits = Semaphore::new(PARALLEL);
        let (mut sent, mut failure) = (Sent { files: 0, bytes: 0 }, None);
        {
            let jobs = keys.map(|key| {
                let found = key.map_err(anyhow::Error::from).and_then(|key| Ok((previous.take(&key)?, key)));
                let permits = &permits;
                async move {
                    let (previous, key) = match found {
                        Ok(found) => found,
                        Err(error) => return (None, Err(error)),
                    };
                    match self.put_if_changed(client, permits, key, previous.clone()).await {
                        Ok((record, sent)) => (Some(record), Ok(sent)),
                        // The bucket still holds what the record says.
                        Err(error) => (previous, Err(error)),
                    }
                }
            });
            // In order, so the next record comes out sorted as it is written.
            let mut puts =
                stream::iter(jobs).take_while(|_| future::ready(!stopped.get())).buffered(WINDOW);
            while let Some((record, outcome)) = puts.next().await {
                if let Some(record) = &record {
                    next.write(record)?;
                }
                match outcome {
                    Ok(true) => {
                        sent.files += 1;
                        sent.bytes += record.map_or(0, |record| record.len);
                    }
                    Ok(false) => {}
                    Err(error) => {
                        stopped.set(true);
                        failure.get_or_insert(error);
                    }
                }
            }
        }
        if failure.is_some() {
            next.copy(&mut previous)?;
        }
        next.finish()?;
        match failure {
            Some(error) => Err(error),
            None => Ok(sent),
        }
    }

    /// Upload `key` unless its checksum matches the last upload, which isn't read when its
    /// size and modification time match too. Reading and sending take one of `permits`.
    /// Returns the record to keep, and whether it was sent.
    async fn put_if_changed(
        &self,
        client: &dyn ObjectStore,
        permits: &Semaphore,
        key: String,
        previous: Option<Record>,
    ) -> anyhow::Result<(Record, bool)> {
        let path = self.dir.join(&key);
        let (len, modified_ns) = stat(&path)?;
        if let Some(previous) = previous.as_ref().filter(|previous| previous.stat() == (len, modified_ns)) {
            return Ok((previous.clone(), false));
        }
        let _permit = permits.acquire().await?;
        let bytes = fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
        let record = Record {
            hash: blake3::hash(&bytes).to_hex().to_string(),
            len: bytes.len() as u64,
            modified_ns,
            key,
        };
        if previous.is_some_and(|previous| previous.hash == record.hash) {
            return Ok((record, false));
        }
        let content_type = if record.key.ends_with(".json") {
            "application/json"
        } else {
            "application/octet-stream"
        };
        // A directory has no content types to set.
        let attributes = match self.bucket.directory() {
            Some(_) => Attributes::new(),
            None => Attributes::from_iter([(Attribute::ContentType, content_type)]),
        };
        let options = PutOptions { attributes, ..PutOptions::default() };
        let location = Key::parse(self.bucket_key(&record.key))?;
        client
            .put_opts(&location, PutPayload::from(bytes), options)
            .await
            .with_context(|| format!("uploading {}", record.key))?;
        Ok((record, true))
    }

    /// Delete each segment the upload record shows uploaded as it is now, but every page's
    /// last, which the next encode resumes, and forget its record. Returns how many it
    /// deleted.
    pub fn prune_segments(&self) -> anyhow::Result<usize> {
        let records = Records::open(&self.dir, &self.bucket)?;
        let (mut uploaded, mut kept) = (records.read(Phase::Blocks)?, records.write(Phase::Blocks)?);
        // The page last looked up and its segment count: a page's records come together.
        let mut page: Option<(String, usize)> = None;
        let mut deleted = 0;
        while let Some(record) = uploaded.pop()? {
            if self.uploaded_and_closed(&record, &mut page)? {
                let path = self.dir.join(&record.key);
                fs::remove_file(&path).with_context(|| format!("deleting {}", path.display()))?;
                deleted += 1;
            } else {
                kept.write(&record)?;
            }
        }
        kept.finish()?;
        Ok(deleted)
    }

    /// Whether `record` is of a segment that is still there as it was uploaded and isn't its
    /// page's last. `page` caches the last page's segment count.
    fn uploaded_and_closed(&self, record: &Record, page: &mut Option<(String, usize)>) -> anyhow::Result<bool> {
        let Some((dir, name)) = record.key.rsplit_once('/').filter(|_| record.key.starts_with(PAGES)) else {
            return Ok(false);
        };
        let Some(n) = name.strip_suffix(".seg").and_then(|n| n.parse::<usize>().ok()) else {
            return Ok(false);
        };
        if page.as_ref().is_none_or(|(cached, _)| cached != dir) {
            let segments = wpa_encode::read_json::<PageIndex>(&self.dir.join(dir).join("index.json"))?
                .map_or(0, |index| index.segments.len());
            *page = Some((dir.to_owned(), segments));
        }
        let segments = page.as_ref().map_or(0, |(_, segments)| *segments);
        let path = self.dir.join(&record.key);
        if n + 1 >= segments || !path.exists() {
            return Ok(false);
        }
        Ok(record.stat() == stat(&path)? || blake3::hash(&fs::read(&path)?).to_hex().as_str() == record.hash)
    }
}

/// A file's size and modification time in Unix nanoseconds.
fn stat(path: &Path) -> anyhow::Result<(u64, u64)> {
    let metadata = fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
    let modified_ns = u64::try_from(metadata.modified()?.duration_since(UNIX_EPOCH)?.as_nanos())?;
    Ok((metadata.len(), modified_ns))
}

/// The order keys are walked and recorded in: by path component, so a directory's files come
/// together, as a depth-first walk with each directory's entries sorted visits them.
fn walk_order(a: &str, b: &str) -> Ordering {
    a.split('/').cmp(b.split('/'))
}

/// The files of an upload, in the order they go up. Each phase's files go up only once the
/// files they name are up, and each keeps its own upload record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// Segments and trend blocks.
    Blocks,
    /// Page and trend indexes.
    Indexes,
    Manifest,
}

impl Phase {
    const ALL: [Self; 3] = [Self::Blocks, Self::Indexes, Self::Manifest];

    fn of(key: &str) -> Self {
        match key {
            MANIFEST => Self::Manifest,
            key if key.ends_with(".json") => Self::Indexes,
            _ => Self::Blocks,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Blocks => "blocks",
            Self::Indexes => "indexes",
            Self::Manifest => "manifest",
        }
    }
}

/// Every file under `pages/` and `trends/` with a published extension, as bucket keys in
/// [`walk_order`], leaving out staged and bookkeeping files. It lists one directory at a time,
/// so it holds a listing per level of the tree, never the whole tree.
fn published_files(dir: &Path) -> PublishedFiles {
    let top = vec![(PAGES.to_owned(), true), (TRENDS.to_owned(), true)];
    PublishedFiles { root: dir.to_owned(), stack: vec![top.into_iter()] }
}

struct PublishedFiles {
    root: PathBuf,
    /// The entries left to visit in each directory from the root down: a key and whether it
    /// is a directory.
    stack: Vec<std::vec::IntoIter<(String, bool)>>,
}

impl Iterator for PublishedFiles {
    type Item = io::Result<String>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let Some((key, is_dir)) = self.stack.last_mut()?.next() else {
                self.stack.pop();
                continue;
            };
            if !is_dir {
                let published = Path::new(&key)
                    .extension()
                    .is_some_and(|extension| ["seg", "bin", "json"].map(OsStr::new).contains(&extension));
                if published {
                    return Some(Ok(key));
                }
                continue;
            }
            match list(&self.root, &key) {
                Ok(entries) => self.stack.push(entries.into_iter()),
                Err(error) => return Some(Err(error)),
            }
        }
    }
}

/// The entries of directory `key` under `root`, as keys sorted by name, each with whether it
/// is a directory. A missing directory has none.
fn list(root: &Path, key: &str) -> io::Result<Vec<(String, bool)>> {
    let entries = match fs::read_dir(root.join(key)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut listed = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        listed.push((name, entry.file_type()?.is_dir()));
    }
    listed.sort_unstable();
    Ok(listed.into_iter().map(|(name, is_dir)| (format!("{key}/{name}"), is_dir)).collect())
}

/// One uploaded file: its key, checksum, and the size and modification time it had then.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Record {
    key: String,
    hash: String,
    len: u64,
    modified_ns: u64,
}

impl Record {
    /// The size and modification time the file had when uploaded.
    fn stat(&self) -> (u64, u64) {
        (self.len, self.modified_ns)
    }
}

/// The upload records of one destination, one per [`Phase`], as the crate docs describe. Each
/// destination keeps its own, so moving to another bucket uploads everything.
struct Records {
    /// Every record's path but its phase: `<dir>/.publish-uploaded-<destination>`.
    stem: PathBuf,
}

impl Records {
    /// The records of `dir`'s uploads to `bucket`, folding in any a crash left pending.
    fn open(dir: &Path, bucket: &Bucket) -> anyhow::Result<Self> {
        let destination = blake3::hash(format!("{}\n{}", bucket.endpoint, bucket.name).as_bytes());
        let records = Self { stem: dir.join(format!("{UPLOADED}-{}", &destination.to_hex()[..12])) };
        records.migrate()?;
        for phase in Phase::ALL {
            records.recover(phase)?;
        }
        Ok(records)
    }

    fn path(&self, phase: Phase) -> PathBuf {
        with_suffix(&self.stem, &format!(".{}.jsonl", phase.name()))
    }

    fn pending(&self, phase: Phase) -> PathBuf {
        with_suffix(&self.path(phase), ".pending")
    }

    fn read(&self, phase: Phase) -> anyhow::Result<RecordReader> {
        RecordReader::open(&self.path(phase))
    }

    /// Start `phase`'s next record, which replaces the current one once
    /// [`finished`](RecordWriter::finish). Until then it is pending, and if a crash leaves it
    /// so, the next [`open`](Self::open) folds the uploads it holds into the record.
    fn write(&self, phase: Phase) -> anyhow::Result<RecordWriter> {
        RecordWriter::create(self.pending(phase), self.path(phase))
    }

    /// Fold `phase`'s pending record into its record: both are sorted, and the pending one's
    /// line for a key is the later upload.
    fn recover(&self, phase: Phase) -> anyhow::Result<()> {
        let pending_path = self.pending(phase);
        if !pending_path.exists() {
            return Ok(());
        }
        let (mut pending, mut current) = (RecordReader::open(&pending_path)?, self.read(phase)?);
        let mut merged = RecordWriter::create(with_suffix(&self.path(phase), ".tmp"), self.path(phase))?;
        loop {
            let order = match (pending.peek(), current.peek()) {
                (None, None) => break,
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (Some(pending), Some(current)) => walk_order(&pending.key, &current.key),
            };
            if order != Ordering::Less {
                let current = current.pop()?.expect("peeked");
                if order == Ordering::Greater {
                    merged.write(&current)?;
                    continue;
                }
            }
            merged.write(&pending.pop()?.expect("peeked"))?;
        }
        merged.finish()?;
        fs::remove_file(&pending_path).with_context(|| format!("deleting {}", pending_path.display()))
    }

    /// Replace a record from before the phases, one unsorted file whose last line per key
    /// counts, with a sorted one per phase. It is read whole, once.
    fn migrate(&self) -> anyhow::Result<()> {
        let legacy = with_suffix(&self.stem, ".jsonl");
        let file = match File::open(&legacy) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error).with_context(|| format!("opening {}", legacy.display())),
        };
        let mut latest = HashMap::new();
        let mut lines = RecordReader { path: legacy.clone(), lines: Some(BufReader::new(file)), next: None };
        lines.advance()?;
        while let Some(record) = lines.pop()? {
            latest.insert(record.key.clone(), record);
        }
        let mut records: Vec<_> = latest.into_values().collect();
        records.sort_unstable_by(|a, b| walk_order(&a.key, &b.key));
        for phase in Phase::ALL {
            let mut out = RecordWriter::create(with_suffix(&self.path(phase), ".tmp"), self.path(phase))?;
            for record in records.iter().filter(|record| Phase::of(&record.key) == phase) {
                out.write(record)?;
            }
            out.finish()?;
        }
        fs::remove_file(&legacy).with_context(|| format!("deleting {}", legacy.display()))
    }
}

/// `path` with `suffix` appended to its file name.
fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut path = path.as_os_str().to_owned();
    path.push(suffix);
    path.into()
}

/// Reads an upload record a line at a time, in order. A final line without its newline was
/// cut short by a crash; its upload is simply checked again.
struct RecordReader {
    path: PathBuf,
    /// `None` once read to the end, or for a record not yet written.
    lines: Option<BufReader<File>>,
    next: Option<Record>,
}

impl RecordReader {
    fn open(path: &Path) -> anyhow::Result<Self> {
        let lines = match File::open(path) {
            Ok(file) => Some(BufReader::new(file)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
        };
        let mut reader = Self { path: path.to_owned(), lines, next: None };
        reader.advance()?;
        Ok(reader)
    }

    fn advance(&mut self) -> anyhow::Result<()> {
        self.next = None;
        let Some(lines) = &mut self.lines else { return Ok(()) };
        let mut line = Vec::new();
        if lines.read_until(b'\n', &mut line)? == 0 || line.last() != Some(&b'\n') {
            self.lines = None;
            return Ok(());
        }
        let record = serde_json::from_slice(&line).with_context(|| format!("reading {}", self.path.display()))?;
        self.next = Some(record);
        Ok(())
    }

    fn peek(&self) -> Option<&Record> {
        self.next.as_ref()
    }

    fn pop(&mut self) -> anyhow::Result<Option<Record>> {
        let next = self.next.take();
        if next.is_some() {
            self.advance()?;
        }
        Ok(next)
    }

    /// The record of `key`, if any, skipping the records before it: files gone since.
    fn take(&mut self, key: &str) -> anyhow::Result<Option<Record>> {
        while let Some(next) = &self.next {
            match walk_order(&next.key, key) {
                Ordering::Less => self.advance()?,
                Ordering::Equal => return self.pop(),
                Ordering::Greater => break,
            }
        }
        Ok(None)
    }
}

/// Writes an upload record into `temp`, in order, and installs it at `path` on
/// [`finish`](Self::finish).
struct RecordWriter {
    temp: PathBuf,
    path: PathBuf,
    out: BufWriter<File>,
}

impl RecordWriter {
    fn create(temp: PathBuf, path: PathBuf) -> anyhow::Result<Self> {
        let file = File::create(&temp).with_context(|| format!("creating {}", temp.display()))?;
        Ok(Self { temp, path, out: BufWriter::new(file) })
    }

    fn write(&mut self, record: &Record) -> anyhow::Result<()> {
        serde_json::to_writer(&mut self.out, record)?;
        self.out.write_all(b"\n").context("recording an upload")
    }

    /// Write every record `reader` has left.
    fn copy(&mut self, reader: &mut RecordReader) -> anyhow::Result<()> {
        while let Some(record) = reader.pop()? {
            self.write(&record)?;
        }
        Ok(())
    }

    /// Replace the record with what was written, through a synced rename.
    fn finish(self) -> anyhow::Result<()> {
        self.out.into_inner().map_err(io::IntoInnerError::into_error)?.sync_all()?;
        fs::rename(&self.temp, &self.path).with_context(|| format!("replacing {}", self.path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Once uploaded, a page's segments are deleted but its last, which the next encode
    /// resumes, and any changed since its upload. The upload record forgets what was deleted.
    #[test]
    fn a_segment_prune_keeps_each_pages_last_and_any_changed_since_its_upload() {
        let (dir, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let write = |key: &str, bytes: &[u8]| {
            let path = dir.path().join(key);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        };
        let index = |segments: usize| serde_json::to_vec(&PageIndex { segments: vec![[0, 0]; segments] }).unwrap();
        write(MANIFEST, b"{}");
        write("pages/0/0/0/index.json", &index(3));
        write("pages/1/0/0/index.json", &index(1));
        for key in ["pages/0/0/0/0.seg", "pages/0/0/0/1.seg", "pages/0/0/0/2.seg", "pages/1/0/0/0.seg"] {
            write(key, key.as_bytes());
        }
        let destination = Bucket {
            endpoint: format!("{FILE_SCHEME}{}", bucket.path().display()),
            name: "timelapse".to_owned(),
            access_key_id: String::new(),
            secret_access_key: String::new(),
        };
        let uploader = Uploader::new(dir.path().to_owned(), destination).unwrap();
        uploader.upload().unwrap();
        write("pages/0/0/0/1.seg", b"changed since its upload");

        assert_eq!(uploader.prune_segments().unwrap(), 1);
        let left: Vec<_> = published_files(dir.path()).collect::<io::Result<_>>().unwrap();
        let segments: Vec<_> = left.iter().filter(|key| key.ends_with(".seg")).collect();
        assert_eq!(segments, ["pages/0/0/0/1.seg", "pages/0/0/0/2.seg", "pages/1/0/0/0.seg"]);
        assert_eq!(uploader.prune_segments().unwrap(), 0);
        let records = Records::open(dir.path(), &uploader.bucket).unwrap();
        let mut blocks = records.read(Phase::Blocks).unwrap();
        assert!(blocks.take("pages/0/0/0/0.seg").unwrap().is_none());
        assert!(blocks.take("pages/0/0/0/1.seg").unwrap().is_some());
    }

    /// The rate the report line prints is the share of the interval a publish may take, over
    /// the cost of one change.
    #[test]
    fn the_sustainable_rate_keeps_a_publish_within_its_share_of_the_interval() {
        let report = Report {
            changes: 1000,
            encode: Duration::from_secs(2),
            upload: Duration::from_secs(3),
            files: 40,
            bytes: 3_200_000,
            ..Report::default()
        };
        // 5 ms a change, and half of every second to spend on it.
        assert_eq!(report.sustainable_rate(), Some(100.0));
        assert_eq!(
            report.to_string(),
            "published 1000 changes: encoded in 2.0s, uploaded 40 files (3.2 MB) in 3.0s; \
             sustains 100 changes/s"
        );
    }
}
