//! Which regions were painted today, from the tile archiver's own stores.
//!
//! The archiver's journal names every tile it saw change within a second or so, and its
//! hourly counts (`wpa-activity`) keep the hours the journal has dropped. Both are read-only
//! here. The published trend dataset holds the same counts, but only up to the last full hour
//! and after a publish, so the closing sweep would miss the day's last one to two hours.
//!
//! The archiver asks a quiet tile again after up to 6 hours, so paint there can be learned
//! after the reset. On December 11 to 23, 2026 that was 4 to 6% of a day's regions.

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::Context;
use wpa_activity::CountStore;
use wpa_contracts::TileId;

use crate::board::RegionId;
use crate::clock::{HOUR, day_start};

/// The regions painted during one UTC day, kept current from the archiver's stores.
pub struct Painted {
    stores: Vec<Store>,
    day: u64,
    learned: HashMap<RegionId, u64>,
}

struct Store {
    path: PathBuf,
    /// Where in the journal the next read starts; `None` to start over from the hourly counts.
    offset: Option<u64>,
}

impl Painted {
    pub fn new(stores: Vec<PathBuf>) -> Self {
        let stores = stores.into_iter().map(|path| Store { path, offset: None }).collect();
        Self { stores, day: 0, learned: HashMap::new() }
    }

    /// Read what the stores learned since the last call. A failed read is tried once more from
    /// the hourly counts, since the archiver may have dropped the journal lines it was to carry
    /// on from. A store that still can't be read keeps what it said before, and the errors come
    /// back.
    pub fn refresh(&mut self, now: u64) -> Vec<anyhow::Error> {
        let day = day_start(now);
        if self.day != day {
            self.day = day;
            self.learned.clear();
        }
        let learned = &mut self.learned;
        let mut paint = |tile: u32, painted: u64, seen: u64| {
            if painted >= day {
                let latest = learned.entry(RegionId::of(TileId::from_index(tile))).or_default();
                *latest = seen.max(*latest);
            }
        };
        let read = |store: &mut Store| {
            let read = store.read(now, &mut paint).or_else(|_| store.read(now, &mut paint));
            read.with_context(|| store.path.display().to_string())
        };
        self.stores.iter_mut().map(read).filter_map(Result::err).collect()
    }

    /// Each region painted today, with when the archiver last learned of paint there.
    pub fn today(&self) -> &HashMap<RegionId, u64> {
        &self.learned
    }
}

impl Store {
    /// Pass each change since the last read to `paint`: its tile, when it was painted, and
    /// when the archiver learned of it.
    fn read(&mut self, now: u64, paint: &mut impl FnMut(u32, u64, u64)) -> anyhow::Result<()> {
        // Until this read succeeds, the next one starts over.
        let from = match self.offset.take() {
            Some(offset) => offset,
            None => {
                // Before the counts, so the journal lines after it overlap them, never skip.
                let counted = CountStore::synced(&self.path)?;
                CountStore::read_blocks(&self.path, 0, |counts, _| {
                    for count in counts {
                        // Hours are all the counts keep, so take the paint as late as it can be.
                        // A tile's first sighting counts in the hour it was seen, so a region
                        // whose paint was older may be asked for too, never missed.
                        let end = ((u64::from(count.hour) + 1) * HOUR - 1).min(now);
                        paint(count.tile.index(), end, end);
                    }
                    Ok(())
                })?;
                let journal = wpa_store::journal_span(&self.path)?.context("no journal yet")?;
                counted.unwrap_or(0).max(journal.start)
            }
        };
        let end = wpa_store::read_journal(&self.path, from, |revision, _| {
            let painted = revision.modified_ms.unwrap_or(revision.seen_ms);
            paint(revision.tile, painted, revision.seen_ms);
            Ok(())
        })?;
        self.offset = Some(end);
        Ok(())
    }
}
