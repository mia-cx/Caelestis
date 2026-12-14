//! The longitude-band prior, spread over the tiles a process actually watches.

use std::sync::{Arc, Mutex};

use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_schedule::ActivityModel;
use wpa_temporal::{REGIONS, TemporalModel, region_of};

/// How many tiles a process watches in each longitude band of `wpa-temporal`. A run limited to
/// a region, or a shard, watches part of a band, and all the changes it sees there happened
/// on those tiles, so the band's rate is spread over them rather than the whole band.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BandTiles([u32; REGIONS]);

impl BandTiles {
    /// The bands of the watched `tiles`.
    pub fn of(tiles: impl IntoIterator<Item = TileId>) -> Self {
        let mut watched = [0; REGIONS];
        for tile in tiles {
            watched[region_of(tile)] += 1;
        }
        Self(watched)
    }

    /// Every tile on the canvas.
    pub fn canvas() -> Self {
        let columns = u32::from(CANVAS_TILES) / REGIONS as u32;
        Self([columns * u32::from(CANVAS_TILES); REGIONS])
    }

    /// `model`'s rate for `tile` around `now_unix`, spread over the tiles watched in its band.
    /// A band with none watched is spread over all of its tiles.
    pub fn prior(&self, model: &TemporalModel, tile: TileId, now_unix: u64) -> f64 {
        match self.0[region_of(tile)] {
            0 => model.expected_rate(tile, now_unix),
            watched => model.expected_rate_watching(tile, now_unix, watched),
        }
    }
}

/// Serves a shared [`TemporalModel`] through the scheduler's [`ActivityModel`] seam, spread
/// over the tiles `bands` says are watched. The orchestrator keeps recording into the model.
pub struct BandPrior {
    pub model: Arc<Mutex<TemporalModel>>,
    pub bands: BandTiles,
}

impl ActivityModel for BandPrior {
    fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64 {
        let model = self.model.lock().expect("temporal model poisoned");
        self.bands.prior(&model, tile, now_unix)
    }
}
