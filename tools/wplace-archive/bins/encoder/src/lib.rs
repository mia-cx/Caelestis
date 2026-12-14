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
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use wpa_publish::{Bucket, EncodeFailed, Publisher, Report, Shard};

/// In the publisher's directory, when the next publish is due, in Unix milliseconds, and how
/// many publishes have failed since the last that succeeded.
const SCHEDULE: &str = ".publish-due";

/// Encodes an archive's shards and publishes them.
pub struct Encoder {
    publisher: Publisher,
    encode_every: Duration,
    every: Duration,
    /// When the next publish is due.
    upload_at: Instant,
    /// Publishes failed since the last that succeeded.
    failures: u32,
    /// Where `upload_at` and `failures` are kept.
    schedule: PathBuf,
    /// What the encodes and upload since the last upload did.
    report: Report,
}

impl Encoder {
    /// Publish the archive `config` names to its bucket when its directory records the next
    /// publish is due, or at the first round if it records none. A restart keeps the publish
    /// schedule, a failed publish's wait included. The bucket's keys come from the
    /// environment, as [`Bucket::with_env_keys`] reads them.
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
        let schedule = config.timelapse.join(SCHEDULE);
        let (due, failures) = read_schedule(&schedule)?.unwrap_or((SystemTime::now(), 0));
        let wait = due.duration_since(SystemTime::now()).unwrap_or_default();
        Ok(Self {
            publisher,
            encode_every: config.encode_every,
            every: config.every,
            upload_at: Instant::now() + wait,
            failures,
            schedule,
            report: Report::default(),
        })
    }

    /// Encode every shard once, then publish if the upload is due at `now`, printing each
    /// upload's report and every failure. The next upload is due `every` after this one ends;
    /// after a failure, `encode_every` after it, then twice as long after each further
    /// failure, never longer than `every`. Encoding goes on every round meanwhile. A retry
    /// sends every pack again, so retrying each round would resend the archive's new bytes
    /// every few minutes while a bucket is down. Returns whether any encode stopped at its
    /// cap, so a shard has more to encode now.
    pub fn round(&mut self, now: Instant) -> bool {
        let began = Instant::now();
        let more = match self.publisher.encode(&mut self.report) {
            Ok(capped) => capped,
            Err(error) => {
                eprintln!("encode failed: {error:#}");
                // A shard that failed leaves the others' backlogs draining at once.
                error
                    .downcast_ref::<EncodeFailed>()
                    .is_some_and(|failed| failed.capped)
            }
        };
        if now < self.upload_at {
            return more;
        }
        let result = self.publisher.upload(&mut self.report);
        // Waits count from the upload's end: one can take longer than the wait.
        let ended = now + began.elapsed();
        match result {
            // Until every shard has encoded, the upload stays due.
            Ok(()) if self.report.end_ms.is_none() => println!("{}", self.report),
            Ok(()) => {
                println!("{}", self.report);
                self.report = Report::default();
                self.failures = 0;
                self.reschedule(ended + self.every);
            }
            Err(error) => {
                let wait = self.retry_after();
                self.failures += 1;
                self.reschedule(ended + wait);
                eprintln!("upload failed, trying again in {wait:?}: {error:#}");
            }
        }
        more
    }

    /// How long to wait before publishing again after one more failure: `encode_every`,
    /// doubled for each failure since the last success, at most `every`.
    fn retry_after(&self) -> Duration {
        let doublings = 1u32.checked_shl(self.failures).unwrap_or(u32::MAX);
        self.encode_every.saturating_mul(doublings).min(self.every)
    }

    /// Make the next publish due at `at`, and record it with the failures so far, so a
    /// restart keeps both.
    fn reschedule(&mut self, at: Instant) {
        self.upload_at = at;
        let due = SystemTime::now() + at.saturating_duration_since(Instant::now());
        if let Err(error) = write_schedule(&self.schedule, due, self.failures) {
            eprintln!("recording the next publish's time failed: {error:#}");
        }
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

/// When the next publish is due and the failures since the last success, as recorded at
/// `path`, `<due ms> <failures>`; `None` if nothing is, or what is there doesn't parse, so a
/// damaged record publishes at once rather than stopping the encoder.
fn read_schedule(path: &Path) -> anyhow::Result<Option<(SystemTime, u32)>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    let parse = || -> Option<(u64, u32)> {
        let (due_ms, failures) = text.trim().split_once(' ')?;
        Some((due_ms.parse().ok()?, failures.parse().ok()?))
    };
    let Some((due_ms, failures)) = parse() else {
        eprintln!("{} holds {text:?}, publishing at once", path.display());
        return Ok(None);
    };
    Ok(Some((UNIX_EPOCH + Duration::from_millis(due_ms), failures)))
}

/// Record at `path`, durably, that the next publish is due at `due`, after `failures` since
/// the last success.
fn write_schedule(path: &Path, due: SystemTime, failures: u32) -> anyhow::Result<()> {
    let due_ms = due.duration_since(UNIX_EPOCH)?.as_millis();
    let temp = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(format!("{due_ms} {failures}").as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        fs::File::open(path.parent().expect("a file in a directory"))?.sync_all()
    };
    write().with_context(|| format!("writing {}", path.display()))
}
