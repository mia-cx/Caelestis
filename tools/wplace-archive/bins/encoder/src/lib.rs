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

use std::time::{Duration, Instant};

use wpa_publish::{Bucket, Publisher, Rebuilt, Report, Shard};

/// Encodes an archive's shards and publishes them.
pub struct Encoder {
    publisher: Publisher,
    encode_every: Duration,
    every: Duration,
    /// When the next publish is due.
    upload_at: Instant,
    /// Publishes failed since the last that succeeded.
    failures: u32,
    /// What the encodes and upload since the last upload did.
    report: Report,
}

impl Encoder {
    /// Publish the archive `config` names to its bucket, the first upload at the first round.
    /// The bucket's keys come from the environment, as [`Bucket::with_env_keys`] reads them.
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
        Ok(Self {
            publisher,
            encode_every: config.encode_every,
            every: config.every,
            upload_at: Instant::now(),
            failures: 0,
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
