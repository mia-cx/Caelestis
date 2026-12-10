//! Publish the timelapse: encode the archive's journal since the last publish into a local
//! timelapse directory, roll the archive's activity counts up into its trend dataset
//! ([`wpa_activity::roll_up_trends`]), then upload what changed to an S3-compatible bucket
//! such as R2. One shard of a sharded archive publishes its own part ([`Publisher::for_shard`]).
//! [`Uploader`] is the upload step alone, for a directory written some other way.
//!
//! Uploads go segments and trend blocks first, then page and trend indexes, then the
//! manifest, so a viewer never reads a file that names one the bucket lacks. Each upload is recorded in the directory's
//! `.publish-uploaded.jsonl` as it completes, with the file's checksum, so a publish that
//! fails part-way resumes at the next one and a file whose checksum matches isn't sent again.
//!
//! The S3 client is `object_store`'s: maintained by Apache Arrow, it signs requests, retries
//! transient failures, and takes a custom endpoint, which is all R2 needs.
//!
//! A publisher [`packing`](Publisher::packing) into a long-term directory then frees the hot
//! volume. After a successful upload it [`pack`]s the journal lines the encode consumed, with
//! their objects, into `<pack>/<shard index or "all">/`; prunes the store's packed objects
//! ([`BlobStore::prune`]); and deletes each timelapse segment the upload record shows
//! uploaded as it is now, except every page's last, which the next encode resumes. A step
//! that fails fails the publish, and the next publish runs it again.

mod pack;

use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fmt;
use std::fs::{self, File, OpenOptions};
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
use wpa_codec::manifest::{Manifest, PageIndex};
use wpa_pyramid::{SHARD_LEVEL, TOP};
use wpa_store::BlobStore;

pub use crate::pack::{Packed, pack};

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
/// Files uploaded at once.
const PARALLEL: usize = 16;
/// Superseded lines the upload record may hold before it is rewritten.
const COMPACT_SLACK: usize = 1024;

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
        let local = publish.endpoint.starts_with(FILE_SCHEME);
        let var = |name| match local {
            true => Ok(String::new()),
            false => std::env::var(name).with_context(|| format!("{name} must be set to publish")),
        };
        Ok(Self {
            endpoint: publish.endpoint.clone(),
            name: publish.bucket.clone(),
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

/// What one publish did and cost.
#[derive(Clone, Copy, Debug)]
pub struct Report {
    /// Captured changes (journal revisions) encoded.
    pub changes: usize,
    /// Encoding the timelapse and rolling up the trends.
    pub encode: Duration,
    pub upload: Duration,
    pub files: usize,
    pub bytes: u64,
    /// What packing did, when the publisher packs.
    pub freed: Option<Freed>,
}

/// What packing and freeing the hot volume did in one publish.
#[derive(Clone, Copy, Debug)]
pub struct Freed {
    /// The pack written, if any line was left to pack.
    pub packed: Option<Packed>,
    /// Objects and segments deleted from the hot volume.
    pub objects: usize,
    pub segments: usize,
    pub took: Duration,
}

impl Report {
    /// Captured changes per second the pipeline sustains at this publish's cost per change,
    /// while each publish takes at most [`SAFETY_SHARE`] of its interval. The interval cancels
    /// out: twice the interval brings twice the changes to publish in twice the time. `None`
    /// when nothing was encoded, which says nothing about the cost.
    pub fn sustainable_rate(&self) -> Option<f64> {
        let freeing = self.freed.map_or(Duration::ZERO, |freed| freed.took);
        let seconds = (self.encode + self.upload + freeing).as_secs_f64();
        (self.changes > 0).then(|| SAFETY_SHARE * self.changes as f64 / seconds.max(f64::EPSILON))
    }
}

impl fmt::Display for Report {
    /// One line, e.g. `published 1200 changes: encoded in 2.1s, uploaded 40 files (3.2 MB)
    /// in 4.0s; packed 1200 revisions and 800 objects (41.0 MB), freed 790 objects and 30
    /// segments in 1.2s; sustains 76 changes/s`.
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
        if let Some(Freed { packed, objects, segments, took }) = self.freed {
            if let Some(Packed { revisions, objects, bytes }) = packed {
                let mb = bytes as f64 / 1e6;
                write!(f, "; packed {revisions} revisions and {objects} objects ({mb:.1} MB)")?;
            }
            let took = took.as_secs_f64();
            write!(f, "; freed {objects} objects and {segments} segments in {took:.1}s")?;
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
    packing: Option<Packing>,
}

/// The open store a publisher packs and prunes, and the directory it packs into.
struct Packing {
    store: Arc<BlobStore>,
    dir: PathBuf,
}

impl Publisher {
    /// Publish `store`'s journal through the timelapse directory `dir` to `bucket`. Checks
    /// the bucket's settings now, rather than at the first publish.
    pub fn new(store: PathBuf, dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        Ok(Self { store, uploader: Uploader::new(dir, bucket)?, packing: None })
    }

    /// After each successful upload, pack what the encode consumed into `<dir>/<shard index
    /// or "all">/` and free the hot volume (see the crate docs). `store` is the store this
    /// publisher encodes, open: it is the only writer of its journal.
    pub fn packing(self, store: Arc<BlobStore>, dir: &Path) -> Self {
        let part = self.uploader.shard.map_or("all".to_owned(), |index| index.to_string());
        Self { packing: Some(Packing { store, dir: dir.join(part) }), ..self }
    }

    /// Publish as shard `index` of a sharded archive: pages at levels 0 to
    /// [`SHARD_LEVEL`] go to their usual keys, which no other shard writes, while the
    /// manifest and trends go under `shards/<index>/`, for `wpa-merge` to combine. Pages
    /// above [`SHARD_LEVEL`] straddle shards, so a shard never encodes them.
    pub fn for_shard(self, index: u32) -> Self {
        let uploader = Uploader { shard: Some(index), ..self.uploader };
        Self { uploader, ..self }
    }

    /// Encode what the journal gained since the last publish and roll up the activity
    /// counts the archiver has synced since, then upload every file that changed since the
    /// last successful upload, manifest last, then pack and free the hot volume if
    /// [`packing`](Publisher::packing). Blocks until all are done, so call it off the
    /// capture loop, and outside any async runtime: the upload runs on its own. After a
    /// failure, the next call finishes the job.
    pub fn publish(&self) -> anyhow::Result<Report> {
        let started = Instant::now();
        let dir = &self.uploader.dir;
        let top = if self.uploader.shard.is_some() { SHARD_LEVEL } else { TOP };
        let summary =
            wpa_encode::encode_up_to(&self.store, dir, top).context("encoding the timelapse")?;
        wpa_activity::roll_up_trends(&self.store, dir)
            .context("rolling up the activity trends")?;
        let encode = started.elapsed();
        let started = Instant::now();
        let Sent { files, bytes } = self.uploader.upload()?;
        let upload = started.elapsed();
        let freed = self.packing.as_ref().map(|packing| self.free(packing)).transpose()?;
        Ok(Report { changes: summary.revisions, encode, upload, files, bytes, freed })
    }

    /// Pack the journal up to where the encode reached, then delete the packed objects and
    /// the uploaded segments the next encode doesn't resume.
    fn free(&self, Packing { store, dir }: &Packing) -> anyhow::Result<Freed> {
        let started = Instant::now();
        let manifest = wpa_encode::read_json::<Manifest>(&self.uploader.dir.join(MANIFEST))?
            .context("the encode wrote no manifest")?;
        let packed = pack(store, dir, manifest.journal_offset).context("packing the captures")?;
        let objects = store.prune().context("pruning packed objects")?;
        let segments = self.uploader.prune_segments().context("pruning uploaded segments")?;
        Ok(Freed { packed, objects, segments, took: started.elapsed() })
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
}

impl Uploader {
    /// Upload the timelapse directory `dir` to `bucket`. Checks the bucket's settings now,
    /// rather than at the first upload.
    pub fn new(dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        bucket.client()?;
        Ok(Self { dir, bucket, shard: None })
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
        match self.shard {
            Some(index) if !key.starts_with(PAGES) => format!("{SHARDS}/{index}/{key}"),
            _ => key.to_owned(),
        }
    }

    async fn upload_with(&self, client: &dyn ObjectStore) -> anyhow::Result<(usize, u64)> {
        let mut uploaded = Uploaded::open(&self.dir, &self.bucket)?;
        let (indexes, blocks) = published_files(&self.dir)?
            .into_iter()
            .partition(|key| key.ends_with(".json"));
        let (mut files, mut bytes) = (0, 0);
        for phase in [blocks, indexes, vec![MANIFEST.to_owned()]] {
            let jobs: Vec<_> = phase
                .into_iter()
                .map(|key| {
                    let previous = uploaded.records.get(&key).cloned();
                    self.put_if_changed(client, key, previous)
                })
                .collect();
            // After a failure, start nothing new but record the uploads still in flight that
            // succeed, so the next publish doesn't send them again.
            let stopped = Cell::new(false);
            let mut failure = None;
            let mut puts = stream::iter(jobs)
                .take_while(|_| future::ready(!stopped.get()))
                .buffer_unordered(PARALLEL);
            while let Some(put) = puts.next().await {
                match put {
                    Ok(None) => {}
                    Ok(Some((record, sent))) => {
                        if sent {
                            files += 1;
                            bytes += record.len;
                        }
                        uploaded.record(record)?;
                    }
                    Err(error) => {
                        stopped.set(true);
                        failure.get_or_insert(error);
                    }
                }
            }
            if let Some(error) = failure {
                return Err(error);
            }
        }
        Ok((files, bytes))
    }

    /// Upload `key` unless its checksum matches the last upload. `None` when its size and
    /// modification time do too, so it wasn't read; otherwise the record to keep, and whether
    /// it was sent.
    async fn put_if_changed(
        &self,
        client: &dyn ObjectStore,
        key: String,
        previous: Option<Record>,
    ) -> anyhow::Result<Option<(Record, bool)>> {
        let path = self.dir.join(&key);
        let (len, modified_ns) = stat(&path)?;
        if previous.as_ref().is_some_and(|previous| previous.stat() == (len, modified_ns)) {
            return Ok(None);
        }
        let bytes = fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
        let record = Record {
            hash: blake3::hash(&bytes).to_hex().to_string(),
            len: bytes.len() as u64,
            modified_ns,
            key,
        };
        if previous.is_some_and(|previous| previous.hash == record.hash) {
            return Ok(Some((record, false)));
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
        Ok(Some((record, true)))
    }

    /// Delete each segment the upload record shows uploaded as it is now, but every page's
    /// last, which the next encode resumes. Returns how many it deleted.
    fn prune_segments(&self) -> anyhow::Result<usize> {
        let records = Uploaded::open(&self.dir, &self.bucket)?.records;
        let mut deleted = 0;
        for index in published_files(&self.dir)? {
            let Some(page) = index.strip_suffix("/index.json").filter(|_| index.starts_with(PAGES))
            else {
                continue;
            };
            let segments = wpa_encode::read_json::<PageIndex>(&self.dir.join(&index))?
                .map_or(0, |index| index.segments.len());
            for n in 0..segments.saturating_sub(1) {
                let key = format!("{page}/{n}.seg");
                let path = self.dir.join(&key);
                let Some(record) = records.get(&key).filter(|_| path.exists()) else { continue };
                let uploaded = record.stat() == stat(&path)?
                    || blake3::hash(&fs::read(&path)?).to_hex().as_str() == record.hash;
                if uploaded {
                    fs::remove_file(&path).with_context(|| format!("deleting {}", path.display()))?;
                    deleted += 1;
                }
            }
        }
        Ok(deleted)
    }
}

/// A file's size and modification time in Unix nanoseconds.
fn stat(path: &Path) -> anyhow::Result<(u64, u64)> {
    let metadata = fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
    let modified_ns = u64::try_from(metadata.modified()?.duration_since(UNIX_EPOCH)?.as_nanos())?;
    Ok((metadata.len(), modified_ns))
}

/// Every file under `pages/` and `trends/` but the manifest, as bucket keys, leaving out
/// staged and bookkeeping files.
fn published_files(dir: &Path) -> io::Result<Vec<String>> {
    let mut keys = Vec::new();
    let mut dirs = vec![dir.join(PAGES), dir.join(TRENDS)];
    while let Some(next) = dirs.pop() {
        let entries = match fs::read_dir(&next) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        for entry in entries {
            let entry = entry?;
            let path = entry.path();
            if entry.file_type()?.is_dir() {
                dirs.push(path);
            } else if path
                .extension()
                .is_some_and(|extension| ["seg", "bin", "json"].map(OsStr::new).contains(&extension))
            {
                let relative = path.strip_prefix(dir).expect("walked from dir");
                let parts: Vec<_> = relative.iter().map(|part| part.to_string_lossy()).collect();
                keys.push(parts.join("/"));
            }
        }
    }
    keys.sort();
    Ok(keys)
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

/// The upload record: one line per upload, appended as each completes; the last line for a
/// key wins. Each destination keeps its own, so moving to another bucket uploads everything.
struct Uploaded {
    file: File,
    records: HashMap<String, Record>,
}

impl Uploaded {
    fn open(dir: &Path, bucket: &Bucket) -> anyhow::Result<Self> {
        let destination = blake3::hash(format!("{}\n{}", bucket.endpoint, bucket.name).as_bytes());
        let path = dir.join(format!("{UPLOADED}-{}.jsonl", &destination.to_hex()[..12]));
        let mut records = HashMap::new();
        let (mut lines, mut torn) = (0, false);
        match File::open(&path) {
            Ok(file) => {
                let mut reader = BufReader::new(file);
                let mut line = Vec::new();
                while reader.read_until(b'\n', &mut line)? != 0 {
                    // A line cut short by a crash: that upload is simply checked again.
                    if line.last() != Some(&b'\n') {
                        torn = true;
                        break;
                    }
                    let record: Record = serde_json::from_slice(&line)
                        .with_context(|| format!("reading {}", path.display()))?;
                    records.insert(record.key.clone(), record);
                    lines += 1;
                    line.clear();
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
        }
        if torn || lines > 2 * records.len() + COMPACT_SLACK {
            let temp = path.with_extension("tmp");
            let mut out = BufWriter::new(File::create(&temp)?);
            for record in records.values() {
                serde_json::to_writer(&mut out, record)?;
                out.write_all(b"\n")?;
            }
            out.into_inner()?.sync_all()?;
            fs::rename(&temp, &path).with_context(|| format!("rewriting {}", path.display()))?;
        }
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        Ok(Self { file, records })
    }

    fn record(&mut self, record: Record) -> anyhow::Result<()> {
        let mut line = serde_json::to_vec(&record)?;
        line.push(b'\n');
        self.file.write_all(&line).context("recording an upload")?;
        self.records.insert(record.key.clone(), record);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Once uploaded, a page's segments are deleted but its last, which the next encode
    /// resumes, and any changed since its upload.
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
        let left = published_files(dir.path()).unwrap();
        let segments: Vec<_> = left.iter().filter(|key| key.ends_with(".seg")).collect();
        assert_eq!(segments, ["pages/0/0/0/1.seg", "pages/0/0/0/2.seg", "pages/1/0/0/0.seg"]);
        assert_eq!(uploader.prune_segments().unwrap(), 0);
    }

    /// The capacity governor caps capture at this rate, so it must be the share of the
    /// interval a publish may take, over the cost of one change.
    #[test]
    fn the_sustainable_rate_keeps_a_publish_within_its_share_of_the_interval() {
        let report = Report {
            changes: 1000,
            encode: Duration::from_secs(2),
            upload: Duration::from_secs(3),
            files: 40,
            bytes: 3_200_000,
            freed: None,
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
