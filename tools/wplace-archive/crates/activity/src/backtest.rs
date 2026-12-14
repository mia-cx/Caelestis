//! Replays held-out windows of the counts through each predictor and scores the capture delay
//! a √λ split of a fixed fetch budget would have given the real changes.
//!
//! Each held-out hour, every tile seen before the window gets fetch rate `fᵢ = R·sᵢ / S`, with
//! `sᵢ = √λᵢ` and `S = Σ sⱼ`: the split that minimises the mean wait of a change (Cho and
//! Garcia-Molina, 2003). A change then waits `1 / 2fᵢ` on average. Unclamped, except that
//! no wait is scored above half a day: the real allocator polls every tile at least daily.
//!
//! Per tile, a predictor is scored by its *priced delay*: the delay of the tile's changes
//! plus the fetches it spends, priced at the budget's shadow price `μ = T·S*² / 2R²` from the
//! overall winner's split (T the watched seconds). That is the Lagrangian of the global
//! problem split by tile, so it is lowest when the predicted rate is the tile's true rate.
//! Delay alone would reward any predictor that overstates a tile, since more fetches always
//! shorten its waits.

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

use wpa_contracts::TileId;

use crate::{BandTiles, Counts, DAY_HOURS, History, Hour, Predictor, WEEK_HOURS, Watched};

/// Held-out changes a tile needs before its own best predictor replaces the overall winner.
///
/// Comparing two predictors on one tile is a comparison of sums over its changes, whose
/// relative Poisson noise is about `1/√n`. Gains worth switching for are around 20% (what a
/// daily rhythm buys over a flat rate), and telling 20% apart at two standard errors takes
/// `2/√n ≤ 0.2`, so `n ≥ 100`.
pub const MIN_TILE_CHANGES: u64 = 100;
/// The slowest fetch rate scored: once a day, the real allocator's floor.
const MIN_FETCH_RATE: f64 = 1.0 / 86_400.0;
pub(crate) const MAX_FOLDS: u32 = 4;

/// How [`backtest`] holds out data.
#[derive(Clone, Debug)]
pub struct BacktestConfig {
    /// Length of each held-out window.
    pub holdout_hours: u32,
    /// Held-out windows, back to back from the end of the watched time.
    pub folds: u32,
    /// The fetch budget R split among the tiles each hour.
    pub fetches_per_sec: f64,
}

impl BacktestConfig {
    /// Hold out weeks once two weeks are watched, else days once two days are, else the latter
    /// half of what was watched; as many windows as leave at least one more for training, up
    /// to 4. Weekly predictors only engage on weekly windows.
    pub fn for_history(watched: &Watched, fetches_per_sec: f64) -> Self {
        let span = watched.hours().len() as u32;
        let holdout_hours = match span {
            _ if span >= 2 * WEEK_HOURS => WEEK_HOURS,
            _ if span >= 2 * DAY_HOURS => DAY_HOURS,
            _ => (span / 2).max(1),
        };
        let folds = (span / holdout_hours).saturating_sub(1).min(MAX_FOLDS);
        Self { holdout_hours, folds, fetches_per_sec }
    }
}

/// What [`backtest`] found. Predictors are referred to by their index in the list it was given.
#[derive(Clone, Debug)]
pub struct Backtest {
    /// The held-out windows, latest first.
    pub folds: Vec<Range<Hour>>,
    /// Held-out changes scored, on tiles seen before their window.
    pub changes: u64,
    /// Mean capture delay of those changes, in seconds, per predictor.
    pub mean_delay: Vec<f64>,
    /// Every tile scored, in row-major order.
    pub tiles: Vec<TileScore>,
}

/// One tile's backtest.
#[derive(Clone, Debug)]
pub struct TileScore {
    pub tile: TileId,
    /// Held-out changes.
    pub changes: u64,
    /// Priced delay per predictor (see the module docs), in seconds summed over the held-out
    /// windows.
    pub cost: Vec<f64>,
}

impl TileScore {
    /// The predictor with the lowest priced delay; the first on a tie.
    pub fn best(&self) -> usize {
        argmin(&self.cost)
    }
}

impl Backtest {
    /// Predictor indices, lowest mean delay first; ties keep the given order.
    pub fn ranking(&self) -> Vec<usize> {
        let mut ranking: Vec<_> = (0..self.mean_delay.len()).collect();
        ranking.sort_by(|&a, &b| self.mean_delay[a].total_cmp(&self.mean_delay[b]));
        ranking
    }

    /// The predictor with the lowest mean delay, or `None` without held-out changes.
    pub fn winner(&self) -> Option<usize> {
        (self.changes > 0).then(|| argmin(&self.mean_delay))
    }

    /// The predictor `tile` should use: its own best once it has [`MIN_TILE_CHANGES`]
    /// held-out changes, else the overall winner.
    pub fn choice(&self, tile: &TileScore) -> Option<usize> {
        match tile.changes >= MIN_TILE_CHANGES {
            true => Some(tile.best()),
            false => self.winner(),
        }
    }
}

/// Fit on everything before each held-out window, predict every hour in it, and score each
/// predictor's √λ split against the window's real changes. Only watched hours count; `bands`
/// are the tiles watched, as in [`History::fit`].
pub fn backtest(
    counts: &Counts,
    bands: &BandTiles,
    predictors: &[&dyn Predictor],
    config: &BacktestConfig,
) -> Backtest {
    let end = counts.watched.hours().end;
    let folds: Vec<_> = (0..config.folds)
        .map(|k| end - (k + 1) * config.holdout_hours..end - k * config.holdout_hours)
        .collect();
    let mut delay = vec![0.0; predictors.len()];
    let mut changes = 0;
    let mut tiles = BTreeMap::<u32, TileScore>::new();
    for fold in &folds {
        let history = History::fit(counts, fold.start, bands);
        let replay = Replay::new(counts, history, fold.clone(), predictors, config.fetches_per_sec);
        let fold_delay = replay.delays();
        changes += replay.changes();
        let reference = argmin(&fold_delay);
        for (index, cost) in replay.costs(reference).into_iter().enumerate() {
            let tile = replay.tiles[index];
            let score = tiles.entry(tile.index()).or_insert_with(|| TileScore {
                tile,
                changes: 0,
                cost: vec![0.0; predictors.len()],
            });
            score.changes += replay.tile_changes[index];
            score.cost.iter_mut().zip(cost).for_each(|(sum, cost)| *sum += cost);
        }
        delay.iter_mut().zip(fold_delay).for_each(|(sum, fold)| *sum += fold);
    }
    let mean_delay = delay.into_iter().map(|sum| sum / changes as f64).collect();
    Backtest { folds, changes, mean_delay, tiles: tiles.into_values().collect() }
}

/// One held-out window.
struct Replay<'a> {
    history: History,
    tiles: Vec<TileId>,
    predictors: &'a [&'a dyn Predictor],
    budget: f64,
    /// The window's watched hours.
    hours: Vec<HeldHour>,
    /// The window's changes per tile index.
    tile_changes: Vec<u64>,
}

struct HeldHour {
    hour: Hour,
    watched_secs: f64,
    /// `(tile index, changes)`, a tile possibly more than once.
    changes: Vec<(usize, u32)>,
}

impl<'a> Replay<'a> {
    /// `history` is fitted before `fold`.
    fn new(
        counts: &Counts,
        history: History,
        fold: Range<Hour>,
        predictors: &'a [&'a dyn Predictor],
        budget: f64,
    ) -> Self {
        let tiles = history.tiles();
        let index: HashMap<_, _> = tiles.iter().enumerate().map(|(i, &tile)| (tile, i)).collect();
        let mut held = BTreeMap::<Hour, Vec<(usize, u32)>>::new();
        for count in &counts.records {
            if fold.contains(&count.hour) && count.changes > 0 && let Some(&i) = index.get(&count.tile) {
                held.entry(count.hour).or_default().push((i, count.changes));
            }
        }
        let hours: Vec<_> = fold
            .filter_map(|hour| {
                let secs = counts.watched.secs(hour);
                (secs > 0).then(|| HeldHour {
                    hour,
                    watched_secs: f64::from(secs),
                    changes: held.remove(&hour).unwrap_or_default(),
                })
            })
            .collect();
        let mut tile_changes = vec![0; tiles.len()];
        for &(i, changes) in hours.iter().flat_map(|held| &held.changes) {
            tile_changes[i] += u64::from(changes);
        }
        Self { history, tiles, predictors, budget, hours, tile_changes }
    }

    fn changes(&self) -> u64 {
        self.tile_changes.iter().sum()
    }

    /// `√λ` for every predictor (outer) and tile (inner) during `hour`, with their sums.
    fn roots(&self, hour: Hour) -> (Vec<Vec<f64>>, Vec<f64>) {
        let estimates: Vec<_> = self.tiles.iter().map(|&tile| self.history.estimates(tile, hour)).collect();
        let roots: Vec<Vec<f64>> = self
            .predictors
            .iter()
            .map(|predictor| estimates.iter().map(|e| predictor.rate(e).sqrt()).collect())
            .collect();
        let sums = roots.iter().map(|roots| roots.iter().sum()).collect();
        (roots, sums)
    }

    /// Mean wait of a change on a tile fetched `rate` times a second.
    fn wait(rate: f64) -> f64 {
        1.0 / (2.0 * rate.max(MIN_FETCH_RATE))
    }

    /// Summed capture delay of the window's changes, per predictor.
    fn delays(&self) -> Vec<f64> {
        let mut delay = vec![0.0; self.predictors.len()];
        for held in &self.hours {
            let (roots, sums) = self.roots(held.hour);
            for (p, sum) in delay.iter_mut().enumerate() {
                for &(i, changes) in &held.changes {
                    *sum += f64::from(changes) * Self::wait(self.budget * roots[p][i] / sums[p]);
                }
            }
        }
        delay
    }

    /// Summed priced delay per tile index (outer) and predictor (inner), at the shadow price of
    /// `reference`'s split.
    fn costs(&self, reference: usize) -> Vec<Vec<f64>> {
        let mut cost = vec![vec![0.0; self.predictors.len()]; self.tiles.len()];
        for held in &self.hours {
            let (roots, sums) = self.roots(held.hour);
            let total = sums[reference];
            // μ·f = (T·S²/2R²)·(R·s/S) = T·S·s / 2R
            let price = held.watched_secs * total / (2.0 * self.budget);
            for (i, tile) in cost.iter_mut().enumerate() {
                for (p, cost) in tile.iter_mut().enumerate() {
                    *cost += price * roots[p][i];
                }
            }
            for &(i, changes) in &held.changes {
                for (p, cost) in cost[i].iter_mut().enumerate() {
                    *cost += f64::from(changes) * Self::wait(self.budget * roots[p][i] / total);
                }
            }
        }
        cost
    }
}

fn argmin(values: &[f64]) -> usize {
    (0..values.len()).min_by(|&a, &b| values[a].total_cmp(&values[b])).unwrap_or(0)
}
