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
//! The bucket holds the timelapse in format 4 ([`wpa_codec::pack`], `docs/format-4.md`):
//! each destination is a few immutable packs and a manifest naming where everything is in
//! them. An upload writes one new pack, holding every file that changed since the last upload
//! and the new version of every index chunk naming one, then the manifest: two writes, plus a
//! multipart upload's parts for a pack past one part. It never lists the bucket: the
//! directory keeps a copy of the destination's index, with each file's size, modification time
//! and checksum as uploaded (see `state`). A file whose size and time match isn't read; one
//! whose checksum matches isn't sent again. Each upload may merge the newest packs into the one
//! it writes, to keep the pack count and the garbage of superseded copies small (see
//! `compact`), and deletes the packs no manifest of the last two uploads names. An upload
//! that fails part-way sends nothing the manifest names, and the next starts again.
//!
//! The S3 client is `object_store`'s: maintained by Apache Arrow, it signs requests, retries
//! transient failures, and takes a custom endpoint, which is all R2 needs.
//!
//! A publisher [`freeing`](Publisher::freeing) its timelapse directory deletes, after each
//! upload, each segment uploaded as it is now, except every page's last, which the next
//! encode resumes. A step that fails fails its encode or upload, and the next one runs it
//! again.

mod compact;
mod migrate;
#[cfg(feature = "mock")]
pub mod mock;
mod remote;
mod sink;
mod state;
mod upload;

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context;
use object_store::ObjectStore;
use object_store::aws::AmazonS3Builder;
use object_store::local::LocalFileSystem;
use wpa_pyramid::{SHARD_LEVEL, TOP};

pub use migrate::{Migrated, Migration};
pub use remote::{Remote, unpack};
pub use upload::{Sent, Uploader};

/// The environment variables holding the bucket's access key, never the config file.
pub const ACCESS_KEY_ID: &str = "R2_ACCESS_KEY_ID";
pub const SECRET_ACCESS_KEY: &str = "R2_SECRET_ACCESS_KEY";
/// An endpoint with this prefix is a local directory standing in for a bucket.
pub const FILE_SCHEME: &str = "file://";
/// The share of its interval a publish may take, leaving the rest as headroom.
pub const SAFETY_SHARE: f64 = 0.5;
/// Where each shard's destination is in the bucket: `shards/<index>/`.
pub const SHARDS: &str = "shards";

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
    /// Files that changed and went up, and the bytes of the packs written.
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
        Ok(Self {
            store,
            uploader,
            max_revisions: usize::MAX,
            freeing: false,
        })
    }

    /// Delete each segment once uploaded, but every page's last, as the crate docs describe.
    pub fn freeing(self) -> Self {
        Self {
            freeing: true,
            ..self
        }
    }

    /// Read at most `max_revisions` journal lines an encode, so a backlog encodes in batches.
    pub fn encoding_at_most(self, max_revisions: usize) -> Self {
        Self {
            max_revisions,
            ..self
        }
    }

    /// Publish as shard `index` of a sharded archive, into its own destination
    /// `shards/<index>/`: pages at levels 0 to [`SHARD_LEVEL`], its manifest and its trends,
    /// for `wpa-merge` to combine. Pages above [`SHARD_LEVEL`] straddle shards, so a shard
    /// never encodes them.
    pub fn for_shard(self, index: u32) -> Self {
        Self {
            uploader: self.uploader.for_shard(index),
            ..self
        }
    }

    /// Cut packs into parts of `bytes`; see [`Uploader::part_size`].
    pub fn part_size(self, bytes: usize) -> Self {
        Self {
            uploader: self.uploader.part_size(bytes),
            ..self
        }
    }

    /// Encode what the journal gained since the last encode, up to the cap, and roll up the
    /// activity counts the archiver has synced since. Adds what it did to `report`, and returns
    /// whether it stopped at the cap, so the journal may hold more to encode now. Blocks. After
    /// a failure, the next call finishes the job.
    pub fn encode(&self, report: &mut Report) -> anyhow::Result<bool> {
        let started = Instant::now();
        let dir = &self.uploader.dir;
        let top = if self.uploader.shard.is_some() {
            SHARD_LEVEL
        } else {
            TOP
        };
        let summary = wpa_encode::encode_up_to(&self.store, dir, top, self.max_revisions)
            .context("encoding the timelapse")?;
        report.changes += summary.revisions;
        wpa_activity::roll_up_trends(&self.store, dir).context("rolling up the activity trends")?;
        report.encode += started.elapsed();
        Ok(summary.capped)
    }

    /// Upload what changed since the last successful upload, then, if
    /// [`freeing`](Publisher::freeing), delete the segments uploaded that the next encode
    /// doesn't resume. Adds what it did to `report`. Blocks until all are done, so call it
    /// outside any async runtime: the upload runs on its own. After a failure, the next call
    /// finishes the job.
    pub fn upload(&self, report: &mut Report) -> anyhow::Result<()> {
        let started = Instant::now();
        let sent = self.uploader.upload()?;
        (report.files, report.bytes) = (report.files + sent.files, report.bytes + sent.bytes);
        if self.freeing {
            report.segments += self
                .uploader
                .prune_segments()
                .context("pruning uploaded segments")?;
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

#[cfg(test)]
mod tests {
    use super::*;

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
