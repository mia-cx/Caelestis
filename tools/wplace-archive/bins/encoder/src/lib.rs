//! **wpa-encoder** — encode and upload the timelapse of every store of an archive, so the
//! archivers only capture.
//!
//! For each store its config names, it encodes every `encode_every` and uploads every `every`
//! ([`Publisher`]), deleting each segment once uploaded but every page's last. It reads each
//! store without its lock while the archiver captures into it: only whole journal lines, and
//! the captures they name, which the archiver deletes only once this encoder's manifest has
//! moved past them. An encode reads at most `max_revisions` lines, so a backlog encodes in
//! batches, each installed before the next, and a store with more to encode goes again at
//! once instead of waiting. Stores take turns, one encode or upload at a time, so memory peaks
//! at one encode's. A store that fails is reported and tried again next round; the others go
//! on.

use std::time::{Duration, Instant};

use wpa_publish::{Bucket, Publisher, Report};

/// Encodes and uploads the timelapse of each store of an archive.
pub struct Encoder {
    stores: Vec<Store>,
    encode_every: Duration,
    every: Duration,
}

/// One store's publisher and the upload cycle it is in.
struct Store {
    /// How log lines name it: `shard <k>`, or its path.
    name: String,
    publisher: Publisher,
    upload_at: Instant,
    /// What the encodes and upload since the last upload did.
    report: Report,
}

impl Encoder {
    /// Publish each store in `config` to its bucket, the first upload at the first round.
    /// The bucket's keys come from the environment, as [`Bucket::with_env_keys`] reads them.
    pub fn new(config: &wpa_config::Encoder) -> anyhow::Result<Self> {
        let bucket = Bucket::with_env_keys(&config.endpoint, &config.bucket)?;
        let now = Instant::now();
        let stores = config
            .shards
            .iter()
            .map(|shard| {
                let publisher = Publisher::new(shard.store.clone(), shard.timelapse.clone(), bucket.clone())?
                    .freeing()
                    .encoding_at_most(config.max_revisions);
                let (name, publisher) = match shard.index {
                    Some(index) => (format!("shard {index}"), publisher.for_shard(index)),
                    None => (shard.store.display().to_string(), publisher),
                };
                Ok(Store {
                    name,
                    publisher,
                    upload_at: now,
                    report: Report::default(),
                })
            })
            .collect::<anyhow::Result<_>>()?;
        Ok(Self {
            stores,
            encode_every: config.encode_every,
            every: config.every,
        })
    }

    /// Encode each store once, then upload it if its upload is due at `now`, printing each
    /// upload's report and every failure. A failed upload is tried again next round. Returns
    /// whether any encode stopped at its cap, so a store has more to encode now.
    pub fn round(&mut self, now: Instant) -> bool {
        let mut more = false;
        for store in &mut self.stores {
            match store.publisher.encode(&mut store.report) {
                Ok(capped) => more |= capped,
                Err(error) => eprintln!("{}: encode failed: {error:#}", store.name),
            }
            if now < store.upload_at {
                continue;
            }
            match store.publisher.upload(&mut store.report) {
                Ok(()) => {
                    println!("{}: {}", store.name, store.report);
                    store.report = Report::default();
                    store.upload_at = now + self.every;
                }
                Err(error) => eprintln!("{}: upload failed: {error:#}", store.name),
            }
        }
        more
    }

    /// Run [`round`](Self::round)s for good: the next at once while a store has more to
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
