//! **wpa-encoder** — encode an archive's shards and publish them as one timelapse, so the
//! archivers only capture.
//!
//! Every `encode_every` it encodes every shard's new captures at once, each into its own
//! directory ([`Publisher::encode`]); every `every` it publishes the archive: the levels above
//! the shards, one manifest with one end (the earliest of the shards'), and one upload of the
//! whole destination ([`Publisher::upload`]), deleting each segment once uploaded but every
//! page's last. It reads each store without its lock while the archiver captures into it:
//! only whole journal lines, and the captures they name, which the archiver deletes only once
//! its shard's manifest has moved past them. An encode reads at most `max_revisions` lines of
//! each journal, so a backlog encodes in batches, each installed before the next, and a shard
//! with more to encode goes again at once instead of waiting. A shard that fails is reported
//! and tried again next round; the others go on, and the archive's end waits for it. A
//! publish that fails is tried again after a wait that doubles with each failure, up to
//! `every`, while encoding goes on.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use wpa_publish::{Bucket, Publisher, Rebuilt, Report, Shard};

/// In the publisher's directory, when the last publish succeeded, in Unix milliseconds.
const PUBLISHED: &str = ".published";

/// Encodes an archive's shards and publishes them.
pub struct Encoder {
    publisher: Publisher,
    encode_every: Duration,
    every: Duration,
    /// When the next publish is due.
    upload_at: Instant,
    /// Publishes failed since the last that succeeded.
    failures: u32,
    /// Where the last successful publish's time is kept.
    published: PathBuf,
    /// What the encodes and upload since the last upload did.
    report: Report,
}

impl Encoder {
    /// Publish the archive `config` names to its bucket, `every` after the last publish that
    /// succeeded, as its directory records it, or at the first round if none has. A restart
    /// keeps the publish schedule. The bucket's keys come from the environment, as
    /// [`Bucket::with_env_keys`] reads them.
    pub fn new(config: &wpa_config::Encoder) -> anyhow::Result<Self> {
        let bucket = Bucket::with_env_keys(&config.endpoint, &config.bucket)?;
        let shards = config
            .shards
            .iter()
            .map(|shard| Shard {
                store: shard.store.clone(),
                dir: shard.timelapse.clone(),
            })
            .collect();
        let publisher = Publisher::new(config.timelapse.clone(), shards, bucket)?
            .freeing()
            .encoding_at_most(config.max_revisions);
        let published = config.timelapse.join(PUBLISHED);
        let since = last_published(&published)?
            .map(|at| SystemTime::now().duration_since(at).unwrap_or_default());
        let wait = since.map_or(Duration::ZERO, |since| config.every.saturating_sub(since));
        Ok(Self {
            publisher,
            encode_every: config.encode_every,
            every: config.every,
            upload_at: Instant::now() + wait,
            failures: 0,
            published,
            report: Report::default(),
        })
    }

    /// Build the archive once from the layout before it ([`Publisher::rebuild`]); `None` if it
    /// was built already.
    pub fn rebuild(&self) -> anyhow::Result<Option<Rebuilt>> {
        self.publisher.rebuild()
    }

    /// Encode every shard once, then publish if the upload is due at `now`, printing each
    /// upload's report and every failure. A failed upload is tried again after `encode_every`,
    /// then twice as long after each further failure, never longer than `every`; encoding
    /// goes on every round meanwhile. A retry sends every pack again, so retrying each round
    /// would resend the archive's new bytes every few minutes while a bucket is down. Returns
    /// whether any encode stopped at its cap, so a shard has more to encode now.
    pub fn round(&mut self, now: Instant) -> bool {
        let more = match self.publisher.encode(&mut self.report) {
            Ok(capped) => capped,
            Err(error) => {
                eprintln!("encode failed: {error:#}");
                false
            }
        };
        if now < self.upload_at {
            return more;
        }
        match self.publisher.upload(&mut self.report) {
            // Until every shard has encoded, the upload stays due.
            Ok(()) if self.report.end_ms.is_none() => println!("{}", self.report),
            Ok(()) => {
                println!("{}", self.report);
                self.report = Report::default();
                self.upload_at = now + self.every;
                self.failures = 0;
                if let Err(error) = record_published(&self.published, SystemTime::now()) {
                    eprintln!("recording the publish's time failed: {error:#}");
                }
            }
            Err(error) => {
                let wait = self.retry_after();
                self.failures += 1;
                self.upload_at = now + wait;
                eprintln!("upload failed, trying again in {wait:?}: {error:#}");
            }
        }
        more
    }

    /// How long to wait before publishing again after one more failure: `encode_every`,
    /// doubled for each failure since the last success, at most `every`.
    fn retry_after(&self) -> Duration {
        let doublings = 1u32.checked_shl(self.failures).unwrap_or(u32::MAX);
        self.encode_every
            .saturating_mul(doublings)
            .min(self.every)
    }

    /// Run [`round`](Self::round)s for good: the next at once while a shard has more to
    /// encode, otherwise `encode_every` after the last began.
    pub fn run(mut self) -> ! {
        loop {
            let started = Instant::now();
            if !self.round(started) {
                std::thread::sleep(self.encode_every.saturating_sub(started.elapsed()));
            }
        }
    }
}

/// When the last publish succeeded, as recorded at `path`; `None` if none has.
fn last_published(path: &Path) -> anyhow::Result<Option<SystemTime>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    let ms: u64 = text
        .trim()
        .parse()
        .with_context(|| format!("reading {}", path.display()))?;
    Ok(Some(UNIX_EPOCH + Duration::from_millis(ms)))
}

/// Record at `path` that a publish succeeded at `at`.
fn record_published(path: &Path, at: SystemTime) -> anyhow::Result<()> {
    let ms = at.duration_since(UNIX_EPOCH)?.as_millis();
    let temp = path.with_extension("tmp");
    fs::write(&temp, ms.to_string()).with_context(|| format!("writing {}", temp.display()))?;
    fs::rename(&temp, path).with_context(|| format!("writing {}", path.display()))
}
