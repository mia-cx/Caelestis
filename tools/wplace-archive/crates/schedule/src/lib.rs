//! **wpa-schedule** — adaptive per-tile polling cadence.
//!
//! Learns each tile's change rate from its poll outcomes, blends it with an
//! [`ActivityModel`] prior, and hands out the tiles most worth polling now.
//! Tiles are kept ordered by due time, so a call costs about its budget, not the
//! size of the working set. Implements [`Scheduler`].
//!
//! [`AdaptiveScheduler::export`] snapshots what the scheduler has learned as a serde
//! [`SchedulerState`], with times in wall-clock Unix milliseconds, and
//! [`AdaptiveScheduler::restore`] rebuilds a scheduler from it after a restart.

use std::collections::{BTreeSet, HashMap};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use wpa_contracts::{Outcome, Scheduler, TileId};

/// The seam a learned activity model plugs into, as a prior for tiles with little history.
pub trait ActivityModel: Send + Sync {
    /// Expected change events per second for `tile` around `now_unix` (seconds since the epoch).
    fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64;
}

/// Cadence bounds and the explore/exploit split.
#[derive(Clone, Debug)]
pub struct SchedulerConfig {
    /// Hard floor: a tile is never polled faster than this.
    pub min_interval: Duration,
    /// Ceiling: even the coldest tile is polled at least this often.
    pub max_interval: Duration,
    /// Cadence for tiles last seen `Empty` (the 404 frontier probe).
    pub refetch_404: Duration,
    /// Share of each budget, `0..=1`, spent on the least-recently-polled due tiles.
    pub explore_fraction: f64,
    /// Wall-clock seconds at the `Instant` the scheduler was created; localizes `now` for the model.
    pub epoch_unix: u64,
}

/// Smoothing factor for the per-poll change EWMA.
const EWMA_ALPHA: f64 = 0.3;
/// Caps the change probability so the Poisson inversion stays finite.
const MAX_CHANGE_PROBABILITY: f64 = 0.99;
/// How many polls of its own history a tile needs before it outweighs the model.
const MODEL_PRIOR_POLLS: f64 = 2.0;
/// How many earliest-due tiles per unit of budget compete in one ranking.
const RANKING_WINDOW: usize = 4;
const MILLIS_PER_SEC: u64 = 1_000;

/// What a tile looked like the last time it answered.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
enum Seen {
    Empty,
    Unchanged,
    Painted,
}

struct TileState {
    /// Last successful observation; `None` until the tile first answers.
    last_polled: Option<Instant>,
    next_due: Instant,
    /// The cadence last set for this tile; errors back off from it.
    interval: Duration,
    /// EWMA of "this poll saw a change", i.e. the per-poll change probability.
    ewma_change: f64,
    /// Changes per second implied by `ewma_change` over the last poll gap.
    own_rate: f64,
    /// Polls that contributed to `ewma_change`.
    samples: u32,
    last_outcome: Option<Seen>,
    /// Handed out by `next_due` and not yet reported to `record`.
    leased: bool,
}

/// Everything an [`AdaptiveScheduler`] has learned, from [`AdaptiveScheduler::export`].
/// Serialize it with serde to keep it across restarts.
#[derive(Serialize, Deserialize)]
pub struct SchedulerState {
    tiles: Vec<SavedTile>,
}

/// A [`TileState`] with its times as wall-clock Unix milliseconds.
#[derive(Serialize, Deserialize)]
struct SavedTile {
    index: u32,
    last_polled_ms: Option<u64>,
    next_due_ms: u64,
    interval_ms: u64,
    ewma_change: f64,
    own_rate: f64,
    samples: u32,
    last_outcome: Option<Seen>,
}

/// Polls each tile about as often as it is expected to change.
///
/// Every tile [`next_due`](Scheduler::next_due) returns is leased: it is not offered again
/// until [`record`](Scheduler::record) reports it (`Outcome::Err` included), or
/// `max_interval` passes without a report. A tile reported `Outcome::Throttled` is due again
/// at once, since the limit was on the lane.
///
/// `tiles` holds each tile's state; `queue` orders the same tiles by `(next_due, index)`.
/// [`next_due`](Scheduler::next_due) ranks only the `RANKING_WINDOW × budget` earliest-due
/// tiles, so it costs O(budget · log n) and a tile deep in a large backlog waits its turn
/// even if it is hot. [`record`](Scheduler::record) is O(log n).
pub struct AdaptiveScheduler<A: ActivityModel> {
    model: A,
    config: SchedulerConfig,
    created: Instant,
    tiles: HashMap<TileId, TileState>,
    /// `(next_due, tile index)` for every tile in `tiles`; kept in step by `take` and `put`.
    queue: BTreeSet<(Instant, u32)>,
}

impl<A: ActivityModel> AdaptiveScheduler<A> {
    /// `tiles` seeds the working set (e.g. the known-active bounding region); every seed is
    /// due immediately. Tiles recorded later join the set.
    pub fn new(model: A, config: SchedulerConfig, tiles: impl IntoIterator<Item = TileId>) -> Self {
        let created = Instant::now();
        let tiles: HashMap<_, _> = tiles
            .into_iter()
            .map(|tile| (tile, TileState::seed(created, config.min_interval)))
            .collect();
        let queue = tiles.keys().map(|tile| (created, tile.index())).collect();
        Self {
            model,
            config,
            created,
            tiles,
            queue,
        }
    }

    /// When `tile` is next due, if it is in the working set.
    pub fn due_at(&self, tile: TileId) -> Option<Instant> {
        self.tiles.get(&tile).map(|state| state.next_due)
    }

    /// Snapshots every tile's learned cadence and due time. A tile leased by
    /// [`next_due`](Scheduler::next_due) but not yet recorded is saved as due at `now`, since
    /// its lease ends with the process.
    pub fn export(&self, now: Instant) -> SchedulerState {
        let tiles = self
            .tiles
            .iter()
            .map(|(tile, state)| SavedTile {
                index: tile.index(),
                last_polled_ms: state.last_polled.map(|at| self.unix_ms(at)),
                next_due_ms: self.unix_ms(if state.leased { now } else { state.next_due }),
                interval_ms: millis(state.interval),
                ewma_change: state.ewma_change,
                own_rate: state.own_rate,
                samples: state.samples,
                last_outcome: state.last_outcome,
            })
            .collect();
        SchedulerState { tiles }
    }

    /// Rebuilds a scheduler from an [`export`](Self::export), keeping each tile's wall-clock
    /// due time under the new `config.epoch_unix`; a time already past is due now. Tiles in
    /// `seeds` but not in `state` join due now, as in [`new`](Self::new).
    pub fn restore(
        model: A,
        config: SchedulerConfig,
        state: SchedulerState,
        seeds: impl IntoIterator<Item = TileId>,
    ) -> Self {
        let mut scheduler = Self::new(model, config, []);
        let created = scheduler.created;
        let min_interval = scheduler.config.min_interval;
        let mut tiles: HashMap<_, _> = state
            .tiles
            .into_iter()
            .map(|saved| {
                let state = TileState {
                    last_polled: saved.last_polled_ms.map(|ms| scheduler.instant(ms)),
                    next_due: scheduler.instant(saved.next_due_ms),
                    interval: Duration::from_millis(saved.interval_ms),
                    ewma_change: saved.ewma_change,
                    own_rate: saved.own_rate,
                    samples: saved.samples,
                    last_outcome: saved.last_outcome,
                    leased: false,
                };
                (TileId::from_index(saved.index), state)
            })
            .collect();
        for seed in seeds {
            tiles
                .entry(seed)
                .or_insert_with(|| TileState::seed(created, min_interval));
        }
        scheduler.queue = tiles
            .iter()
            .map(|(tile, state)| (state.next_due, tile.index()))
            .collect();
        scheduler.tiles = tiles;
        scheduler
    }

    /// Removes `tile` from the working set, for a change to its state that `put` writes back.
    fn take(&mut self, tile: TileId) -> Option<TileState> {
        let state = self.tiles.remove(&tile)?;
        self.queue.remove(&(state.next_due, tile.index()));
        Some(state)
    }

    fn put(&mut self, tile: TileId, state: TileState) {
        self.queue.insert((state.next_due, tile.index()));
        self.tiles.insert(tile, state);
    }

    fn unix(&self, at: Instant) -> u64 {
        self.config.epoch_unix + at.saturating_duration_since(self.created).as_secs()
    }

    /// Wall-clock Unix milliseconds of `at`, which may precede `created` after a restore.
    fn unix_ms(&self, at: Instant) -> u64 {
        let epoch_ms = self.config.epoch_unix * MILLIS_PER_SEC;
        match at.checked_duration_since(self.created) {
            Some(since) => epoch_ms + millis(since),
            None => epoch_ms.saturating_sub(millis(self.created - at)),
        }
    }

    /// The inverse of `unix_ms`. A time the platform's `Instant` cannot reach before
    /// `created` clamps to `created`.
    fn instant(&self, unix_ms: u64) -> Instant {
        let epoch_ms = self.config.epoch_unix * MILLIS_PER_SEC;
        match unix_ms.checked_sub(epoch_ms) {
            Some(since) => self.created + Duration::from_millis(since),
            None => self
                .created
                .checked_sub(Duration::from_millis(epoch_ms - unix_ms))
                .unwrap_or(self.created),
        }
    }

    /// Expected changes per second: the model prior, giving way to the tile's own history.
    fn rate(&self, tile: TileId, state: &TileState, now_unix: u64) -> f64 {
        let samples = f64::from(state.samples);
        let own_weight = samples / (samples + MODEL_PRIOR_POLLS);
        own_weight * state.own_rate + (1.0 - own_weight) * self.model.expected_rate(tile, now_unix)
    }

    /// Expected time until the next change, clamped to the cadence bounds.
    fn interval(&self, tile: TileId, state: &TileState, now_unix: u64) -> Duration {
        if state.last_outcome == Some(Seen::Empty) {
            return self.config.refetch_404;
        }
        let rate = self.rate(tile, state, now_unix);
        if rate <= 0.0 || rate.is_nan() {
            return self.config.max_interval;
        }
        let (min, max) = (self.config.min_interval, self.config.max_interval);
        Duration::from_secs_f64((1.0 / rate).clamp(min.as_secs_f64(), max.as_secs_f64()))
    }
}

impl TileState {
    fn seed(now: Instant, interval: Duration) -> Self {
        Self {
            last_polled: None,
            next_due: now,
            interval,
            ewma_change: 0.0,
            own_rate: 0.0,
            samples: 0,
            last_outcome: None,
            leased: false,
        }
    }

    /// Folds one observation into the change estimate. The first observation has no
    /// earlier poll to attribute a change to, so it only sets the baseline.
    fn observe(&mut self, seen: Seen, at: Instant, min_gap: Duration) {
        if let Some(last) = self.last_polled {
            let changed = if seen == Seen::Painted { 1.0 } else { 0.0 };
            self.ewma_change = if self.samples == 0 {
                changed
            } else {
                self.ewma_change + EWMA_ALPHA * (changed - self.ewma_change)
            };
            self.samples = self.samples.saturating_add(1);
            // Invert P(change in gap) = 1 - e^(-rate * gap) for a Poisson change process.
            let gap = at
                .saturating_duration_since(last)
                .max(min_gap)
                .as_secs_f64();
            let probability = self.ewma_change.min(MAX_CHANGE_PROBABILITY);
            self.own_rate = -(1.0 - probability).ln() / gap;
        }
        self.last_polled = Some(at);
        self.last_outcome = Some(seen);
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// Moves the `k` smallest items under `cmp` to the front of `items`, sorted.
fn take_smallest<T>(items: &mut [T], k: usize, cmp: impl Fn(&T, &T) -> std::cmp::Ordering) {
    let k = k.min(items.len());
    if k == 0 {
        return;
    }
    if k < items.len() {
        items.select_nth_unstable_by(k - 1, &cmp);
    }
    items[..k].sort_unstable_by(&cmp);
}

struct Candidate {
    tile: TileId,
    rate: f64,
    last_polled: Option<Instant>,
}

impl<A: ActivityModel> Scheduler for AdaptiveScheduler<A> {
    fn next_due(&mut self, now: Instant, budget: usize) -> Vec<TileId> {
        let now_unix = self.unix(now);
        let mut due: Vec<Candidate> = self
            .queue
            .iter()
            .take_while(|&&(next_due, _)| next_due <= now)
            .take(budget.saturating_mul(RANKING_WINDOW))
            .map(|&(_, index)| {
                let tile = TileId::from_index(index);
                let state = &self.tiles[&tile];
                Candidate {
                    tile,
                    rate: self.rate(tile, state, now_unix),
                    last_polled: state.last_polled,
                }
            })
            .collect();

        let explore = (budget as f64 * self.config.explore_fraction.clamp(0.0, 1.0)).round();
        let exploit = (budget - (explore as usize).min(budget)).min(due.len());

        // Hottest first, then the stalest of the rest; tile index breaks ties deterministically.
        take_smallest(&mut due, exploit, |a, b| {
            b.rate
                .total_cmp(&a.rate)
                .then(a.tile.index().cmp(&b.tile.index()))
        });
        take_smallest(&mut due[exploit..], budget - exploit, |a, b| {
            (a.last_polled, a.tile.index()).cmp(&(b.last_polled, b.tile.index()))
        });
        due.truncate(budget);

        let lease = now + self.config.max_interval;
        due.into_iter()
            .map(|Candidate { tile, .. }| {
                if let Some(mut state) = self.take(tile) {
                    state.next_due = lease;
                    state.leased = true;
                    self.put(tile, state);
                }
                tile
            })
            .collect()
    }

    fn record(&mut self, tile: TileId, outcome: &Outcome, at: Instant) {
        let mut state = self
            .take(tile)
            .unwrap_or_else(|| TileState::seed(at, self.config.min_interval));
        state.leased = false;
        let config = &self.config;

        let seen = match outcome {
            Outcome::Empty => Seen::Empty,
            Outcome::Unchanged => Seen::Unchanged,
            Outcome::Painted { .. } => Seen::Painted,
            Outcome::Err(_) => {
                // Learn nothing; back off so a failing tile is not hammered.
                state.interval =
                    (state.interval * 2).clamp(config.min_interval, config.max_interval);
                state.next_due = at + state.interval;
                self.put(tile, state);
                return;
            }
            Outcome::Throttled { .. } => {
                // The lane was limited, not the tile: learn nothing and keep it due, so it
                // goes out again on another lane.
                state.next_due = at;
                self.put(tile, state);
                return;
            }
        };
        state.observe(seen, at, config.min_interval);
        state.interval = self.interval(tile, &state, self.unix(at));
        state.next_due = at + state.interval;
        self.put(tile, state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_contracts::ETag;

    struct Constant(f64);

    impl ActivityModel for Constant {
        fn expected_rate(&self, _: TileId, _: u64) -> f64 {
            self.0
        }
    }

    const MIN: Duration = Duration::from_secs(5);
    const MAX: Duration = Duration::from_secs(24 * 60 * 60);
    const REFETCH_404: Duration = Duration::from_secs(10 * 60);
    /// One change an hour.
    const HOURLY: f64 = 1.0 / 3600.0;

    fn config(explore_fraction: f64) -> SchedulerConfig {
        SchedulerConfig {
            min_interval: MIN,
            max_interval: MAX,
            refetch_404: REFETCH_404,
            explore_fraction,
            epoch_unix: 1_700_000_000,
        }
    }

    fn painted() -> Outcome {
        Outcome::Painted {
            bytes: vec![1],
            etag: ETag("v".into()),
        }
    }

    fn tiles(n: u16) -> Vec<TileId> {
        (0..n).map(|x| TileId::new(x, 0)).collect()
    }

    /// Polls `tile` exactly when due, `polls` times, returning the final interval.
    fn poll_when_due(
        scheduler: &mut AdaptiveScheduler<Constant>,
        tile: TileId,
        outcome: &Outcome,
        polls: usize,
    ) -> Duration {
        let mut at = Instant::now();
        let mut interval = Duration::ZERO;
        for _ in 0..polls {
            scheduler.record(tile, outcome, at);
            let due = scheduler.due_at(tile).unwrap();
            interval = due - at;
            at = due;
        }
        interval
    }

    #[test]
    fn constantly_painted_tile_converges_to_min_interval() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        assert_eq!(poll_when_due(&mut scheduler, tile, &painted(), 20), MIN);
    }

    #[test]
    fn unchanged_tile_lengthens_to_max_interval() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let early = poll_when_due(&mut scheduler, tile, &Outcome::Unchanged, 3);
        assert!(
            early > Duration::from_secs(3600) && early < MAX,
            "{early:?}"
        );
        assert_eq!(
            poll_when_due(&mut scheduler, tile, &Outcome::Unchanged, 100),
            MAX
        );
    }

    #[test]
    fn empty_tile_waits_exactly_refetch_404() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(1.0), config(0.0), [tile]);
        let at = Instant::now();
        scheduler.record(tile, &Outcome::Empty, at);

        let just_before = at + REFETCH_404 - Duration::from_millis(1);
        assert!(scheduler.next_due(just_before, 10).is_empty());
        assert_eq!(scheduler.next_due(at + REFETCH_404, 10), [tile]);
    }

    #[test]
    fn next_due_respects_budget_and_never_repeats_an_unrecorded_tile() {
        let seeds = tiles(10);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.2), seeds.clone());
        let now = Instant::now();

        let first = scheduler.next_due(now, 3);
        let rest = scheduler.next_due(now, 100);
        assert_eq!(first.len(), 3);
        assert_eq!(rest.len(), 7);
        assert!(rest.iter().all(|tile| !first.contains(tile)));
        assert!(scheduler.next_due(now + MIN, 100).is_empty());
    }

    /// Three due tiles: `hot` (changes every poll), `warm` (recently polled, hotter than
    /// the prior), and `cold` (never polled). Budget is two.
    fn explore_scenario(explore_fraction: f64) -> Vec<TileId> {
        let [hot, warm, cold] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        let mut scheduler = AdaptiveScheduler::new(
            Constant(1.0 / 600.0),
            config(explore_fraction),
            [hot, warm, cold],
        );
        let t0 = Instant::now();
        scheduler.record(hot, &painted(), t0);
        scheduler.record(hot, &painted(), t0 + MIN);
        scheduler.record(warm, &Outcome::Unchanged, t0);
        scheduler.record(warm, &painted(), t0 + Duration::from_secs(60));

        let now = t0 + Duration::from_secs(200);
        scheduler.next_due(now, 2)
    }

    #[test]
    fn explore_reserve_surfaces_a_stale_cold_tile() {
        let [hot, warm, cold] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        assert_eq!(explore_scenario(0.0), [hot, warm]);
        assert_eq!(explore_scenario(0.5), [hot, cold]);
    }

    #[test]
    fn errors_back_off_from_the_current_cadence() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let at = Instant::now();
        scheduler.record(tile, &Outcome::Err("timeout".into()), at);
        assert_eq!(scheduler.due_at(tile), Some(at + MIN * 2));

        scheduler.record(tile, &Outcome::Empty, at);
        scheduler.record(tile, &Outcome::Err("timeout".into()), at);
        assert_eq!(scheduler.due_at(tile), Some(at + REFETCH_404 * 2));
    }

    /// A 429 limits the lane, not the tile: the tile stays due and its cadence is untouched.
    #[test]
    fn a_throttled_tile_stays_due_without_backing_off() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let at = Instant::now();
        let throttled = Outcome::Throttled {
            retry_after: Duration::from_secs(1),
        };
        assert_eq!(scheduler.next_due(at, 1), [tile]);

        scheduler.record(tile, &throttled, at);
        assert_eq!(scheduler.next_due(at, 1), [tile], "offered again right away");

        scheduler.record(tile, &throttled, at);
        scheduler.record(tile, &Outcome::Err("timeout".into()), at);
        assert_eq!(scheduler.due_at(tile), Some(at + MIN * 2), "backs off from the seed cadence");
    }

    fn through_bincode(state: SchedulerState) -> SchedulerState {
        bincode::deserialize(&bincode::serialize(&state).unwrap()).unwrap()
    }

    #[test]
    fn learned_cadence_and_time_left_survive_a_restart() {
        let tile = TileId::new(1, 1);
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let t0 = old.created;
        old.record(tile, &Outcome::Unchanged, t0);
        old.record(tile, &painted(), t0 + Duration::from_secs(1800));
        let export_at = t0 + Duration::from_secs(2000);
        let left = old.due_at(tile).unwrap() - export_at;
        assert!(left > Duration::from_secs(5 * 60), "{left:?}");

        // Restarted four minutes of wall clock after the export.
        let downtime = Duration::from_secs(4 * 60);
        let mut restarted = config(0.0);
        restarted.epoch_unix += (export_at - t0 + downtime).as_secs();
        let new = AdaptiveScheduler::restore(
            Constant(HOURLY),
            restarted,
            through_bincode(old.export(export_at)),
            [tile],
        );

        let new_left = new.due_at(tile).unwrap() - new.created;
        assert!(new_left.abs_diff(left - downtime) <= Duration::from_millis(1));
        let (before, after) = (&old.tiles[&tile], &new.tiles[&tile]);
        assert_eq!(new.rate(tile, after, 0), old.rate(tile, before, 0));
        assert!(after.interval.abs_diff(before.interval) <= Duration::from_millis(1));
    }

    #[test]
    fn leased_tiles_are_due_at_once_after_restore() {
        let [leased, idle, fresh] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [leased, idle]);
        let now = old.created;
        assert_eq!(old.next_due(now, 1), [leased]);

        let mut new = AdaptiveScheduler::restore(
            Constant(HOURLY),
            config(0.0),
            through_bincode(old.export(now)),
            [fresh],
        );
        let created = new.created;
        assert_eq!(new.next_due(created, 10), [leased, idle, fresh]);
    }
}
