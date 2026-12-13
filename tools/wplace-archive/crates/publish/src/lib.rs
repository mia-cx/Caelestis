//! Publish an archive's timelapse: one archive, one destination, one clock, whatever number of
//! shards capture it.
//!
//! An archive is split into shards ([`wpa_pyramid::shard_of`]) only to spread the
//! downloading: each shard's archiver captures its tiles into its own store. Publishing goes in
//! two steps:
//!
//! - **Encode** ([`Publisher::encode`]): each shard encodes its journal since its last encode,
//!   at most [`Publisher::encoding_at_most`] revisions of it, into its own timelapse directory,
//!   pages at levels 0 to [`SHARD_LEVEL`], and rolls its activity counts up into its trend
//!   dataset ([`wpa_activity::roll_up_trends`]). The shards share nothing, so they encode at
//!   once, each on its own clock; running them in separate processes would only change who
//!   calls [`Shard::encode`]. Each shard's directory is complete up to its manifest's end, and
//!   a later encode never changes the levels above 0 at or before it.
//! - **Publish** ([`Publisher::upload`]): one step sets the archive's end, the earliest of the
//!   shards' ends, then builds in its own directory the pages above [`SHARD_LEVEL`] from the
//!   shards' level-6 pages up to that end (never from what was uploaded), the archive's
//!   manifest (one start, one end, every shard's unwatched spans) and its trends, then uploads
//!   the one destination: its own directory and every shard's pages, nothing after the end.
//!   Whatever order the shards encoded in, the destination at a given end is the same.
//!
//! `wpa-encoder` encodes often and publishes rarely, reading each store without its lock while
//! the archiver captures into it; the archiver deletes the captures its shard's manifest says
//! are encoded. [`Uploader`] is the upload step alone, for a directory written some other way.
//!
//! The bucket holds the timelapse in format 4 ([`wpa_codec::pack`], `docs/format-4.md`):
//! each destination is immutable packs of at most [`MAX_PACK`] bytes and a manifest naming
//! where everything is in them. An upload writes what changed since the last upload (a new
//! segment whole, and of a segment uploaded before only the events added since, as a frame
//! that follows its copy) and the new version of every index chunk naming a change into new
//! packs, one PUT each, then the manifest. It never lists the bucket: the directory keeps a
//! copy of the destination's index, with each file's size, modification time and checksum as
//! uploaded, and what each segment's copy holds (see `state`). A file whose size and time
//! match isn't read; a trend file whose checksum matches isn't sent again.
//! Each upload may merge earlier packs into the ones it writes, to keep the small packs few
//! and the garbage of superseded copies small (see `compact`), and deletes the packs no
//! manifest of the last two uploads names. An upload
//! that fails part-way sends nothing the manifest names, and the next starts again.
//!
//! The S3 client is `object_store`'s: maintained by Apache Arrow, it signs requests, retries
//! transient failures, and takes a custom endpoint, which is all R2 needs.
//!
//! A publisher [`freeing`](Publisher::freeing) its directories deletes, after each upload, each
//! segment uploaded with every event as it is now, except every page's last, which the next
//! encode resumes. A step that fails fails its encode or upload, and the next one runs it again.

mod compact;
#[cfg(feature = "mock")]
pub mod mock;
mod remote;
mod sink;
mod state;
mod top;
mod upload;

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, ensure};
use object_store::ObjectStore;
use object_store::aws::AmazonS3Builder;
use object_store::local::LocalFileSystem;
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{MANIFEST, Manifest};
use wpa_encode::{Batch, Pyramid, read_json};
use wpa_pyramid::{SHARD_LEVEL, TOP, UNITS};

pub use remote::{Remote, unpack};
pub use sink::MAX_PACK;
pub use upload::{Sent, Uploader};

/// The environment variables holding the bucket's access key, never the config file.
pub const ACCESS_KEY_ID: &str = "R2_ACCESS_KEY_ID";
pub const SECRET_ACCESS_KEY: &str = "R2_SECRET_ACCESS_KEY";
/// An endpoint with this prefix is a local directory standing in for a bucket.
pub const FILE_SCHEME: &str = "file://";
/// The share of its interval a publish may take, leaving the rest as headroom.
pub const SAFETY_SHARE: f64 = 0.5;
/// In the publisher's directory, how far it has read each shard's pages and trends.
const STATE: &str = ".publish-top.json";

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
    /// Segments deleted from the timelapse directories once uploaded.
    pub segments: usize,
    /// The archive's end as published; `None` while a shard has yet to encode.
    pub end_ms: Option<u64>,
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
        match self.end_ms {
            Some(end_ms) => write!(f, " up to {end_ms}")?,
            None => write!(f, "; waiting for every shard's first encode")?,
        }
        if self.segments > 0 {
            write!(f, "; freed {} segments", self.segments)?;
        }
        match self.sustainable_rate() {
            Some(rate) => write!(f, "; sustains {rate:.0} changes/s"),
            None => Ok(()),
        }
    }
}

/// Some shards' encodes failed ([`Publisher::encode`]): each, as `shard <k>: <error>`, and
/// whether any of the others stopped at its cap, so it has more to encode now.
#[derive(Debug)]
pub struct EncodeFailed {
    pub failed: Vec<String>,
    pub capped: bool,
}

impl fmt::Display for EncodeFailed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.failed.join("; "))
    }
}

impl std::error::Error for EncodeFailed {}

/// One shard of an archive: the store its archiver captures into, and the timelapse
/// directory its pages up to [`SHARD_LEVEL`] are encoded into.
#[derive(Clone, Debug)]
pub struct Shard {
    pub store: PathBuf,
    pub dir: PathBuf,
}

impl Shard {
    /// Encode what the journal gained since the last encode, at most `max_revisions` lines of
    /// it, into pages up to [`SHARD_LEVEL`], and roll up the activity counts the archiver has
    /// synced since. Blocks. After a failure, the next call finishes the job.
    pub fn encode(&self, max_revisions: usize) -> anyhow::Result<wpa_encode::Summary> {
        let summary = wpa_encode::encode_up_to(&self.store, &self.dir, SHARD_LEVEL, max_revisions)
            .context("encoding the timelapse")?;
        wpa_activity::roll_up_trends(&self.store, &self.dir)
            .context("rolling up the activity trends")?;
        Ok(summary)
    }
}

/// What the publisher has read of its shards, in its directory.
#[derive(Default, Serialize, Deserialize)]
struct TopState {
    pages: top::Positions,
    #[serde(default)]
    trends: top::TrendStamps,
}

/// Encodes an archive's shards and publishes them as one timelapse to a bucket; see the crate
/// docs.
pub struct Publisher {
    shards: Vec<Shard>,
    /// Uploads the publisher's directory and the shards'.
    uploader: Uploader,
    /// Journal revisions one encode reads at most.
    max_revisions: usize,
    /// Delete the segments each upload sent, as the crate docs describe.
    freeing: bool,
}

impl Publisher {
    /// Publish `shards`, shard `k` at `k`, through the directory `dir` to `bucket`. Their count
    /// must be a power of two, as `wpa_pyramid::shard_of` splits the canvas. Checks the
    /// bucket's settings now, rather than at the first publish.
    pub fn new(dir: PathBuf, shards: Vec<Shard>, bucket: Bucket) -> anyhow::Result<Self> {
        let count = shards.len() as u32;
        ensure!(
            count.is_power_of_two() && count <= UNITS,
            "an archive has a power of two shards from 1 to {UNITS}, not {count}"
        );
        let dirs = shards.iter().map(|shard| shard.dir.clone()).collect();
        let uploader = Uploader::new(dir, bucket)?.with_shards(dirs);
        Ok(Self {
            shards,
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

    /// The shards' directories, shard `k`'s at `k`.
    fn shard_dirs(&self) -> Vec<PathBuf> {
        self.shards.iter().map(|shard| shard.dir.clone()).collect()
    }

    /// Encode every shard at once ([`Shard::encode`]), sharing the thread pool. Adds what they
    /// did to `report`, and returns whether any stopped at the cap, so a journal may hold more
    /// to encode now. A shard that fails holds up none of the others: once all are done, the
    /// error is an [`EncodeFailed`] naming each that failed and saying whether any other
    /// stopped at the cap. Blocks.
    pub fn encode(&self, report: &mut Report) -> anyhow::Result<bool> {
        let started = Instant::now();
        let results: Vec<_> = std::thread::scope(|scope| {
            let encodes: Vec<_> = self
                .shards
                .iter()
                .map(|shard| scope.spawn(|| shard.encode(self.max_revisions)))
                .collect();
            encodes
                .into_iter()
                .map(|encode| encode.join().expect("a shard's encode panicked"))
                .collect()
        });
        report.encode += started.elapsed();
        let (mut capped, mut failed) = (false, Vec::new());
        for (k, result) in results.into_iter().enumerate() {
            match result {
                Ok(summary) => {
                    report.changes += summary.revisions;
                    capped |= summary.capped;
                }
                Err(error) => failed.push(format!("shard {k}: {error:#}")),
            }
        }
        match failed.is_empty() {
            true => Ok(capped),
            false => Err(EncodeFailed { failed, capped }.into()),
        }
    }

    /// Bring the archive up to the earliest of the shards' ends, in the publisher's directory:
    /// the pages above [`SHARD_LEVEL`], the trends and the manifest, installed together. Returns
    /// that end; `None` while a shard has yet to encode, or until every shard's start.
    fn assemble(&self) -> anyhow::Result<Option<u64>> {
        let mut manifests = Vec::with_capacity(self.shards.len());
        for shard in &self.shards {
            match read_json::<Manifest>(&shard.dir.join(MANIFEST))? {
                Some(manifest) if manifest.journal_offset > 0 => manifests.push(manifest),
                _ => return Ok(None),
            }
        }
        let until_ms = manifests.iter().map(|m| m.end_ms).min().expect("a shard");
        if manifests.iter().any(|m| m.start_ms > until_ms) {
            return Ok(None);
        }
        let dir = &self.uploader.dir;
        let batch = Batch::open(dir)?;
        let previous = read_json::<TopState>(&dir.join(STATE))?;
        let append = previous.is_some();
        let mut state = previous.unwrap_or_default();
        let pyramid = Pyramid::new(batch, SHARD_LEVEL + 1..=TOP, append);
        let dirs = self.shard_dirs();
        top::build(&pyramid, &dirs, until_ms, &mut state.pages)?;
        let (batch, _) = pyramid.close()?;
        top::sum_trends(&batch, &dirs, &mut state.trends)?;
        let manifest = top::manifest(&manifests, until_ms)?;
        batch.stage(STATE.into(), &serde_json::to_vec(&state)?)?;
        batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
        batch.publish()?;
        Ok(Some(until_ms))
    }

    /// Hold every shard directory's encode lock, so no shard encodes into one while the
    /// publisher reads and frees it, and finish installing any encode a failure left
    /// part-way, and any trend rollup too, so the publisher reads one generation of each. A
    /// shard encode in another process meanwhile fails to lock, and runs again at its next
    /// turn.
    fn lock_shards(&self) -> anyhow::Result<Vec<Batch<'_>>> {
        self.shards
            .iter()
            .map(|shard| {
                let lock = Batch::open(&shard.dir)?;
                wpa_activity::finish_trends(&shard.dir).with_context(|| {
                    format!("finishing the trend rollup in {}", shard.dir.display())
                })?;
                Ok(lock)
            })
            .collect()
    }

    /// Bring the archive up to the shards' common end ([`Publisher::assemble`]) and upload
    /// what changed since the last successful upload, then, if
    /// [`freeing`](Publisher::freeing), delete the segments uploaded with every event that the next
    /// encode doesn't resume. Adds what it did to `report`; uploads nothing while a shard has
    /// yet to encode. Blocks until all are done, so call it outside any async runtime: the
    /// upload runs on its own. After a failure, the next call finishes the job.
    pub fn upload(&self, report: &mut Report) -> anyhow::Result<()> {
        let started = Instant::now();
        let _locks = self.lock_shards()?;
        report.end_ms = self.assemble().context("assembling the archive")?;
        if report.end_ms.is_none() {
            return Ok(());
        }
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
            end_ms: Some(1_797_000_000_000),
            ..Report::default()
        };
        // 5 ms a change, and half of every second to spend on it.
        assert_eq!(report.sustainable_rate(), Some(100.0));
        assert_eq!(
            report.to_string(),
            "published 1000 changes: encoded in 2.0s, uploaded 40 files (3.2 MB) in 3.0s up to \
             1797000000000; sustains 100 changes/s"
        );
    }
}
