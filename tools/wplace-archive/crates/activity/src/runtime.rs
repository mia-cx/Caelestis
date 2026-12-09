//! The archiver's side: a week-long forecast on disk, refitted daily, and only the rows around
//! the current hour in memory.
//!
//! `forecast.bin` holds little-endian `start hour u32, hours u32, tiles u32`, then the tiles'
//! row-major indices (`u32`, ascending), then one row per hour from `start`, each one `f32`
//! rate (changes per second) per tile in that order. Rewritten whole at each refit.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use anyhow::Context;
use wpa_contracts::TileId;
use wpa_schedule::ActivityModel;

use crate::counts::write_atomically;
use crate::{
    ACTIVITY_DIR, BacktestConfig, BandTiles, CANDIDATES, CountStore, Counts, DAY_HOURS, HOUR_OF_DAY,
    HOUR_SECS, History, Hour, TILE_COUNT, WEEK_HOURS, backtest,
};

/// Hours each refit forecasts: a week, so a stalled refit degrades slowly.
pub const FORECAST_HOURS: u32 = WEEK_HOURS;
/// How often the forecast is refitted from the counts.
const REFIT_EVERY_HOURS: u32 = DAY_HOURS;
const FORECAST_FILE: &str = "forecast.bin";
const HEADER_BYTES: u64 = 12;
const WORD: usize = 4;

/// Expected rates around one hour: the forecast's rows for the hour before, the hour itself and
/// the hour after, each a dense `f32` per canvas tile (16 MiB), `NaN` for tiles the forecast
/// doesn't know. A row is an hour's average, so [`rate`](Self::rate) places it at the hour's
/// midpoint and follows a straight line between midpoints: activity that recurs from half past
/// lifts the rate through the half hour before it, instead of stepping up on the hour.
pub struct HourlyRates {
    hour: Hour,
    /// `hour - 1`, `hour` and `hour + 1`; a neighbour outside the forecast is empty.
    rows: [Box<[f32]>; 3],
}

impl HourlyRates {
    /// No rates: every tile falls back.
    pub fn empty() -> Self {
        Self { hour: 0, rows: [Box::new([]), Box::new([]), Box::new([])] }
    }

    /// `tile`'s expected changes per second at `now_unix`, if the forecast knows it.
    pub fn rate(&self, tile: TileId, now_unix: u64) -> Option<f64> {
        let at = |row: &[f32]| {
            let rate = *row.get(tile.index() as usize)?;
            (!rate.is_nan()).then_some(f64::from(rate))
        };
        let current = at(&self.rows[1])?;
        // Hours from this hour's midpoint: within ±0.5 inside the hour, held to ±1 if a reload
        // runs late.
        let offset = (now_unix as f64 / HOUR_SECS as f64 - f64::from(self.hour) - 0.5).clamp(-1.0, 1.0);
        let neighbour = if offset < 0.0 { &self.rows[0] } else { &self.rows[2] };
        let other = at(neighbour).unwrap_or(current);
        Some(current + (other - current) * offset.abs())
    }

    /// Bytes held on the heap.
    pub fn heap_bytes(&self) -> usize {
        self.rows.iter().map(|row| size_of_val(&**row)).sum()
    }

    /// The forecast's rows around `hour` at `path`, or `None` if it has no row for `hour`.
    fn load(path: &Path, hour: Hour) -> anyhow::Result<Option<Self>> {
        let Some((mut file, header)) = open_forecast(path)? else {
            return Ok(None);
        };
        if !header.covers(hour) {
            return Ok(None);
        }
        let tiles = header.tiles as usize;
        let mut bytes = vec![0; tiles * WORD];
        file.read_exact(&mut bytes)?;
        let indices: Vec<_> = words(&bytes).collect();
        let mut row = |hour: Hour| -> anyhow::Result<Box<[f32]>> {
            if !header.covers(hour) {
                return Ok(Box::new([]));
            }
            let offset = HEADER_BYTES + ((1 + u64::from(hour - header.start)) * tiles as u64 * WORD as u64);
            file.seek(SeekFrom::Start(offset))?;
            file.read_exact(&mut bytes)?;
            let mut rates = vec![f32::NAN; TILE_COUNT].into_boxed_slice();
            for (&index, rate) in indices.iter().zip(words(&bytes)) {
                rates[index as usize] = f32::from_bits(rate);
            }
            Ok(rates)
        };
        let rows = [row(hour.wrapping_sub(1))?, row(hour)?, row(hour + 1)?];
        Ok(Some(Self { hour, rows }))
    }
}

/// Serves [`HourlyRates`] through the scheduler's [`ActivityModel`] seam, and `fallback` for
/// tiles they don't cover. The rates are shared, so a reload can swap them under a running
/// scheduler.
pub struct ActivityPrior<F> {
    pub rates: Arc<RwLock<HourlyRates>>,
    pub fallback: F,
}

impl<F: ActivityModel> ActivityModel for ActivityPrior<F> {
    fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64 {
        let learned = self.rates.read().expect("activity rates poisoned").rate(tile, now_unix);
        learned.unwrap_or_else(|| self.fallback.expected_rate(tile, now_unix))
    }
}

/// What a refit chose.
#[derive(Clone, Debug)]
pub struct Refit {
    /// The first hour forecast.
    pub hour: Hour,
    /// The predictor tiles use unless they have enough history to choose their own.
    pub winner: String,
    /// Held-out changes the backtest scored.
    pub held_out_changes: u64,
    /// Tiles forecast.
    pub tiles: usize,
    /// Tiles using a predictor other than `winner`.
    pub own_choice: usize,
}

/// A store's activity model on disk: its counts and forecast.
pub struct Activity {
    counts: CountStore,
    forecast: PathBuf,
    bands: BandTiles,
    fetches_per_sec: f64,
}

impl Activity {
    /// Open `store`'s activity files (see [`CountStore::open`]) for an archive watching
    /// `bands`. `fetches_per_sec` is the budget the backtest splits when choosing predictors.
    pub fn open(store: &Path, bands: BandTiles, fetches_per_sec: f64) -> anyhow::Result<Self> {
        Ok(Self {
            counts: CountStore::open(store)?,
            forecast: store.join(ACTIVITY_DIR).join(FORECAST_FILE),
            bands,
            fetches_per_sec,
        })
    }

    /// Call at each wall-clock hour boundary: sync the counts from the journal, refit the
    /// forecast if it is missing or a day old, and load the rows around `now_unix`'s hour.
    /// Returns what the refit chose, if one ran.
    pub fn hourly(&mut self, now_unix: u64) -> anyhow::Result<(HourlyRates, Option<Refit>)> {
        self.counts.sync()?;
        let hour = Hour::try_from(now_unix / HOUR_SECS).expect("hours since the epoch fit in u32");
        let fresh = open_forecast(&self.forecast)?
            .is_some_and(|(_, header)| (header.start..header.start + REFIT_EVERY_HOURS).contains(&hour));
        let refit = match fresh {
            true => None,
            false => {
                let counts = self.counts.load()?;
                let (bytes, refit) = forecast(&counts, &self.bands, hour, self.fetches_per_sec);
                write_atomically(&self.forecast, &bytes)?;
                Some(refit)
            }
        };
        let rates = HourlyRates::load(&self.forecast, hour)?.context("the forecast lost its hour")?;
        Ok((rates, refit))
    }
}

/// Choose each tile's predictor by backtest, fit on everything before `start`, and lay out
/// `FORECAST_HOURS` rows from `start`. Without held-out changes, every tile uses hour of day.
fn forecast(counts: &Counts, bands: &BandTiles, start: Hour, fetches_per_sec: f64) -> (Vec<u8>, Refit) {
    let config = BacktestConfig::for_history(&counts.watched, fetches_per_sec);
    let scored = backtest(counts, bands, &CANDIDATES, &config);
    let hour_of_day = CANDIDATES.iter().position(|p| p.name() == HOUR_OF_DAY.name);
    let winner = scored.winner().or(hour_of_day).expect("hour of day is a candidate");
    let own: HashMap<TileId, usize> = scored
        .tiles
        .iter()
        .filter_map(|tile| scored.choice(tile).filter(|&choice| choice != winner).map(|c| (tile.tile, c)))
        .collect();

    let history = History::fit(counts, start, bands);
    let tiles = history.tiles();
    let mut bytes = Vec::with_capacity(
        HEADER_BYTES as usize + (1 + FORECAST_HOURS as usize) * tiles.len() * WORD,
    );
    for word in [start, FORECAST_HOURS, tiles.len() as u32] {
        bytes.extend(word.to_le_bytes());
    }
    bytes.extend(tiles.iter().flat_map(|tile| tile.index().to_le_bytes()));
    for hour in start..start + FORECAST_HOURS {
        for tile in &tiles {
            let predictor = CANDIDATES[own.get(tile).copied().unwrap_or(winner)];
            let rate = predictor.rate(&history.estimates(*tile, hour)) as f32;
            bytes.extend(rate.to_le_bytes());
        }
    }
    let refit = Refit {
        hour: start,
        winner: CANDIDATES[winner].name().to_owned(),
        held_out_changes: scored.changes,
        tiles: tiles.len(),
        own_choice: own.len(),
    };
    (bytes, refit)
}

struct Header {
    start: Hour,
    hours: u32,
    tiles: u32,
}

impl Header {
    fn covers(&self, hour: Hour) -> bool {
        (self.start..self.start + self.hours).contains(&hour)
    }
}

/// The forecast and its header, positioned after it; `None` before the first refit.
fn open_forecast(path: &Path) -> anyhow::Result<Option<(BufReader<File>, Header)>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
    };
    let mut file = BufReader::new(file);
    let mut bytes = [0; HEADER_BYTES as usize];
    file.read_exact(&mut bytes).with_context(|| format!("reading {}", path.display()))?;
    let [start, hours, tiles] = [0, 1, 2].map(|i| u32::from_le_bytes(bytes[i * WORD..][..WORD].try_into().unwrap()));
    Ok(Some((file, Header { start, hours, tiles })))
}

fn words(bytes: &[u8]) -> impl Iterator<Item = u32> + '_ {
    bytes.chunks_exact(WORD).map(|word| u32::from_le_bytes(word.try_into().unwrap()))
}
