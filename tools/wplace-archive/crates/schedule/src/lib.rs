//! **wpa-schedule** — adaptive per-tile polling cadence.
//!
//! Learns each tile's change rate from its poll outcomes, falls back to an
//! [`ActivityModel`] prior for tiles it knows nothing about, and hands out the tiles most
//! worth polling now.
//!
//! A tile changing at its expected rate λ is due again `1 / λ` after its poll, its expected
//! gap between changes, held to the cadence bounds. Tiles last seen empty are re-probed every
//! `refetch_404`. Only due tiles are fetched, so the request rate follows how fast the canvas
//! changes, not the rate the lanes allow.
//!
//! A tile's rate comes from the gaps between its changes. The server's `Last-Modified` dates
//! a change exactly; without it, the poll that saw the change stands in. New paint with
//! `Last-Modified` also sets the rate to at least one change per the paint's age at the poll,
//! however long the tile was quiet before: paint 30 s old makes the tile due again in about
//! 30 s, so a burst of painting is polled every few seconds instead of landing in one frame. A
//! first sighting already says how long the tile has gone unchanged; without `Last-Modified`
//! the tile starts at the fastest cadence instead. Each unchanged answer caps the rate at one
//! change per quiet stretch so far, so a tile that has gone quiet, a finished burst included,
//! waits longer after every quiet poll.
//! A tile found changed also hastens its eight neighbours, which are then due as soon as it is,
//! though no sooner than [`NEIGHBOUR_WAIT`]: art spreads into the tiles beside it, which may
//! have been empty or quiet for months.
//!
//! A [`Watch`] says how fast to poll which tiles between two times.
//! [`AdaptiveScheduler::watch`] takes the list, planned ones included, and
//! [`next_due`](Scheduler::next_due) begins and ends each at its moment. Polling a tile fast
//! shows paint seconds after it lands, which would make any tile look busy, so a watched tile
//! keeps a second rate, from the gaps between its changes alone, and goes back to that one.
//!
//! Tiles are kept ordered by due time in two queues, known-active tiles and the
//! frontier, so a call costs about its budget, not the size of the working set, and a
//! wave of due frontier probes cannot bury a due active tile. Implements [`Scheduler`].
//!
//! A full capture ([`AdaptiveScheduler::resume_capture`]) asks every tile that hasn't answered
//! since it began, latest known change first. On a fresh start the archiver first probes every
//! tile with a HEAD: [`AdaptiveScheduler::probed`] notes each painted tile's `Last-Modified`
//! without counting it answered, so the capture then asks only the painted tiles, most active
//! first.
//!
//! [`AdaptiveScheduler::export`] snapshots what the scheduler has learned as a serde
//! [`SchedulerState`], with times in wall-clock Unix milliseconds, and
//! [`AdaptiveScheduler::restore`] rebuilds a scheduler from it after a restart.

use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use wpa_contracts::{CANVAS_TILES, Outcome, Scheduler, TileId};

/// The seam a learned activity model plugs into, as a prior for tiles with little history.
pub trait ActivityModel: Send + Sync {
    /// Expected change events per second for `tile` around `now_unix` (seconds since the epoch).
    fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64;
}

/// Cadence bounds and how [`next_due`](Scheduler::next_due) splits its picks.
#[derive(Clone, Debug)]
pub struct SchedulerConfig {
    /// Hard floor: a tile is never polled faster than this.
    pub min_interval: Duration,
    /// Ceiling: even the coldest tile is polled at least this often.
    pub max_interval: Duration,
    /// Cadence for tiles last seen `Empty` (the 404 frontier probe).
    pub refetch_404: Duration,
    /// Share of picks, `0..=1`, spent on the least-recently-polled due tiles instead of the
    /// hottest. A fraction of a pick carries over to the next call, so the share holds when
    /// every call asks for one tile.
    pub explore_fraction: f64,
    /// Share of picks, `0..=1`, guaranteed to frontier tiles (never answered, or last seen
    /// `Empty`) while known-active tiles are due too; whatever one side cannot use goes to the
    /// other. Carries over between calls like `explore_fraction`. `0.25` is a good default.
    pub frontier_share: f64,
    /// Wall-clock Unix milliseconds at the `Instant` the scheduler was created; places `now`
    /// on the wall clock, for the model and for comparing with wall-clock times such as when a
    /// capture began.
    pub epoch_ms: u64,
}

/// How fast to poll which tiles, between two times; see [`AdaptiveScheduler::watch`].
#[derive(Clone, Debug)]
pub struct Watch {
    pub tiles: HashSet<TileId>,
    /// The longest any of the tiles goes unchecked.
    pub every: Duration,
    /// Wall-clock Unix seconds when it begins; one already past begins at once.
    pub from_unix: u64,
    /// Wall-clock Unix seconds when the tiles go back to their own cadence.
    pub until_unix: u64,
    /// How long bringing all its tiles up to pace takes. `None` takes one `every`, or until its
    /// end when that is sooner. Tiles it hasn't reached by its end keep their own cadence.
    pub sweep: Option<Duration>,
}

/// The soonest a change makes the tiles beside it due, so the edge of a busy tile isn't
/// polled as fast as the tile itself.
pub const NEIGHBOUR_WAIT: Duration = Duration::from_secs(60);
/// Smoothing factor for a tile's change rate as new change gaps arrive.
const EWMA_ALPHA: f64 = 0.3;
/// How many earliest-due tiles per pick compete in one ranking.
const RANKING_WINDOW: usize = 4;
/// Absorbs float rounding in carried shares, so ten picks at `0.1` make a whole one.
const CARRY_EPSILON: f64 = 1e-9;
const MILLIS_PER_SEC: u64 = 1_000;
/// How far ahead a leased tile's due time moves, out of every due queue until its report.
const LEASE: Duration = Duration::from_secs(100 * 365 * 24 * 60 * 60);

/// What a tile looked like the last time it answered.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
enum Seen {
    Empty,
    Unchanged,
    Painted,
}

/// Which due queue a tile waits in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Class {
    /// Never answered, or last seen `Empty`: probes for new paint.
    Frontier = 0,
    /// Last seen `Painted` or `Unchanged`: revisits of known paint.
    Active = 1,
}

#[derive(Clone, Copy)]
struct TileState {
    /// Wall-clock Unix milliseconds of the last successful observation; `None` until the
    /// tile first answers. Unlike an `Instant`, it stays meaningful across a reboot.
    last_polled: Option<u64>,
    next_due: Instant,
    /// The cadence last set for this tile.
    interval: Duration,
    /// Wait before retrying after the last of consecutive errors; zero once the tile answers.
    retry: Duration,
    /// Wall-clock Unix milliseconds of the tile's last known change: the server's
    /// `Last-Modified`, or when a poll first saw the change or first saw the tile.
    last_change: Option<u64>,
    /// Changes per second learned from this tile's own history; `0` until it has any.
    own_rate: f64,
    /// While the tile is watched, the rate it goes back to: `own_rate` as it was, learning on
    /// from the gaps between changes but not from how soon after one a poll came.
    unwatched_rate: Option<f64>,
    /// When a change beside the tile asks for its next poll by, whether or not a watch asks for
    /// it sooner; `None` once polled.
    nudged: Option<Instant>,
    last_outcome: Option<Seen>,
    /// Handed out by `next_due` and not yet reported to `record`.
    leased: bool,
    /// Restored and not yet answered since: the gap to its next answer spans the downtime,
    /// which says nothing about how often it changes, so that answer only sets a new baseline.
    resumed: bool,
}

/// Everything an [`AdaptiveScheduler`] has learned, from [`AdaptiveScheduler::export`].
/// Serialize it with serde to keep it across restarts.
#[derive(Serialize, Deserialize)]
pub struct SchedulerState {
    tiles: Vec<SavedTile>,
}

impl SchedulerState {
    /// Each tile's last answered poll in Unix milliseconds. Retries don't count.
    pub fn last_polls_ms(&self) -> impl Iterator<Item = u64> + '_ {
        self.tiles.iter().filter_map(|tile| tile.last_polled_ms)
    }
}

/// A [`TileState`] with its times as wall-clock Unix milliseconds.
#[derive(Serialize, Deserialize)]
struct SavedTile {
    index: u32,
    last_polled_ms: Option<u64>,
    next_due_ms: u64,
    interval_ms: u64,
    last_change_ms: Option<u64>,
    own_rate: f64,
    last_outcome: Option<Seen>,
    /// In flight at export; due as soon as the scheduler is restored.
    leased: bool,
}

/// Polls each tile once per its expected gap between changes.
///
/// Every tile [`next_due`](Scheduler::next_due) returns is leased: it is not offered again
/// until [`record`](Scheduler::record) reports it (`Outcome::Err` included), however long its
/// lane holds it, so two requests for one tile never race. A tile reported
/// `Outcome::Throttled` is due again at once, since the limit was on the lane.
///
/// `tiles` holds each tile's state; `queues` orders the same tiles by `(next_due, index)`,
/// one queue per [`Class`]. [`next_due`](Scheduler::next_due) first splits its budget: the
/// frontier gets `frontier_share` of it, and whatever one class has no due tiles for goes to
/// the other. Within a class it ranks only the `RANKING_WINDOW × picks` earliest-due tiles,
/// hottest first, with `explore_fraction` of the picks going to the stalest instead. A call
/// costs O(budget · log n), and a due active tile never waits behind the frontier's backlog.
/// [`record`](Scheduler::record) is O(log n).
pub struct AdaptiveScheduler<A: ActivityModel> {
    model: A,
    config: SchedulerConfig,
    /// The watches that count now, and those still to begin.
    running: Vec<Watch>,
    planned: Vec<Watch>,
    /// When the next watch begins or ends, in wall-clock Unix seconds.
    next_turn: u64,
    created: Instant,
    tiles: HashMap<TileId, TileState>,
    /// `(next_due, tile index)` for every tile in `tiles`, indexed by [`Class`]; kept in step
    /// by `take` and `put`.
    queues: [BTreeSet<(Instant, u32)>; 2],
    /// The fraction of a frontier pick owed to the next call.
    frontier_credit: f64,
    /// The fraction of an explore pick owed to the next call, per [`Class`].
    explore_credit: [f64; 2],
}

impl<A: ActivityModel> AdaptiveScheduler<A> {
    /// `tiles` seeds the working set (e.g. the known-active bounding region); every seed is
    /// due immediately and starts on the frontier. Tiles recorded later join the set.
    pub fn new(model: A, config: SchedulerConfig, tiles: impl IntoIterator<Item = TileId>) -> Self {
        let created = Instant::now();
        let seeds = tiles
            .into_iter()
            .map(|tile| (tile, TileState::seed(created, config.min_interval)))
            .collect();
        let mut scheduler = Self {
            model,
            config,
            running: Vec::new(),
            planned: Vec::new(),
            next_turn: u64::MAX,
            created,
            tiles: HashMap::new(),
            queues: Default::default(),
            frontier_credit: 0.0,
            explore_credit: [0.0; 2],
        };
        scheduler.replace_tiles(seeds);
        scheduler
    }

    /// Makes `watches` the watches, in place of those before. Each one's tiles are polled at
    /// least every [`Watch::every`] from its beginning, or from `now` when that has passed,
    /// until its end, the first poll within [`Watch::sweep`]. Where watches overlap the fastest
    /// counts, and a tile that changes faster keeps its own cadence. Tiles outside the working
    /// set are ignored. A tile no longer watched, or less often, waits out its cadence from its last
    /// poll, rather than being polled once more at the old one.
    pub fn watch(&mut self, watches: Vec<Watch>, now: Instant) {
        let now_unix = self.unix(now);
        let kept = watches.into_iter().filter(|watch| now_unix < watch.until_unix);
        let (running, planned) = kept.partition(|watch| watch.from_unix <= now_unix);
        let before = std::mem::replace(&mut self.running, running);
        self.planned = planned;
        let ends = self.running.iter().map(|watch| watch.until_unix);
        self.next_turn = ends.chain(self.planned.iter().map(|watch| watch.from_unix)).min().unwrap_or(u64::MAX);

        let released: HashSet<TileId> = before.iter().flat_map(|watch| watch.tiles.iter().copied()).collect();
        for tile in released {
            let pace = |watches: &[Watch]| fastest(watches, tile).unwrap_or(Duration::MAX);
            if pace(&self.running) > pace(&before) {
                self.release(tile, now_unix);
            }
        }
        let mut due = Vec::new();
        for watch in &self.running {
            // Spread over one cadence, which the tiles then keep, rather than polled in waves. A
            // watch too short for one still reaches every tile.
            let left = Duration::from_secs(watch.until_unix - now_unix);
            let sweep = watch.sweep.unwrap_or(watch.every.min(left));
            let spread = sweep.div_f64(watch.tiles.len().max(1) as f64);
            // Always in one order, so handing over the watches again never hurries a sweep.
            let mut tiles: Vec<TileId> = watch.tiles.iter().copied().collect();
            tiles.sort_unstable_by_key(|tile| tile.index());
            for (rank, tile) in tiles.into_iter().enumerate() {
                // A tile already kept to this pace stays as it is.
                let kept = self.tiles.get(&tile).is_some_and(|state| {
                    state.last_polled.is_some_and(|last| state.next_due <= self.instant(last) + watch.every)
                });
                if !kept {
                    due.push((tile, now + spread.mul_f64(rank as f64)));
                }
            }
        }
        for (tile, by) in due {
            self.hasten(tile, by);
        }
    }

    /// Begins and ends the watches whose time has come.
    fn turn(&mut self, now: Instant) {
        if self.unix(now) >= self.next_turn {
            let watches = self.running.iter().chain(&self.planned).cloned().collect();
            self.watch(watches, now);
        }
    }

    /// Puts `tile`'s next poll off to its cadence after its last one, or to when a change beside
    /// it asked for, now that no watch asks for it sooner.
    fn release(&mut self, tile: TileId, now_unix: u64) {
        // One being polled takes its new cadence from that poll.
        if self.tiles.get(&tile).is_none_or(|state| state.leased || state.last_polled.is_none()) {
            return;
        }
        let mut state = self.take(tile).expect("the tile is in the set");
        if fastest(&self.running, tile).is_none() {
            state.unwatch();
        }
        state.interval = self.interval(tile, &state, now_unix);
        let last = state.last_polled.expect("the tile was polled");
        let own = self.instant(last) + state.interval;
        state.next_due = state.next_due.max(state.nudged.map_or(own, |nudged| own.min(nudged)));
        self.put(tile, state);
    }

    /// How often `tile` is polled now, watches included, if it is in the working set.
    pub fn pace(&self, tile: TileId) -> Option<Duration> {
        self.tiles.get(&tile).map(|state| state.interval)
    }

    /// Whether `tile` showed paint when it last answered.
    pub fn painted(&self, tile: TileId) -> bool {
        self.tiles.get(&tile).is_some_and(|state| state.class() == Class::Active)
    }

    /// When `tile` is next due, if it is in the working set.
    pub fn due_at(&self, tile: TileId) -> Option<Instant> {
        self.tiles.get(&tile).map(|state| state.next_due)
    }

    /// How many tiles are in the working set.
    pub fn working_set(&self) -> usize {
        self.tiles.len()
    }

    /// Every tile in the working set, in no particular order.
    pub fn tiles(&self) -> Vec<TileId> {
        self.tiles.keys().copied().collect()
    }

    /// How many tiles haven't answered since `since_unix_ms`: never, or only before it.
    pub fn unanswered_since(&self, since_unix_ms: u64) -> usize {
        self.tiles.values().filter(|state| !state.answered_since(since_unix_ms)).count()
    }

    /// Starts or resumes a full capture that began at `since_unix_ms`, keeping what was learned
    /// about each tile: tiles that haven't answered since then are due by `now`. The rest
    /// keep their cadence unless a capture-only run sets `hold_until`. The due
    /// tiles queue by their last known change, latest first, so the most active go first;
    /// before a tile has answered, only a [`probe`](Self::probed) knows its last change.
    /// Returns the due tiles, in that order.
    pub fn resume_capture(&mut self, since_unix_ms: u64, now: Instant, hold_until: Option<Instant>) -> Vec<TileId> {
        let mut tiles = std::mem::take(&mut self.tiles);
        let mut due = Vec::new();
        for (tile, state) in &mut tiles {
            if !state.answered_since(since_unix_ms) {
                due.push((Reverse(state.last_change), tile.index()));
            } else if let Some(hold) = hold_until {
                state.next_due = hold;
            }
        }
        due.sort_unstable();
        // A nanosecond apart, ending at `now`, so the queue keeps this order.
        let count = due.len() as u64;
        for (rank, &(_, index)) in (0..).zip(&due) {
            let state = tiles.get_mut(&TileId::from_index(index)).expect("due tiles are in the set");
            let early = Duration::from_nanos(count - rank);
            state.next_due = now.checked_sub(early).unwrap_or(now);
        }
        self.replace_tiles(tiles);
        due.into_iter().map(|(_, index)| TileId::from_index(index)).collect()
    }

    /// Notes what a probe (a HEAD) found: `tile` is painted, and last changed at
    /// `modified_ms` if the server said. The tile stays unanswered, so a capture still asks
    /// it, and is held until then. Its rate is how long it had gone unchanged, as for a
    /// first sighting with `Last-Modified`, so a capture's picks favour it as its queue
    /// order ([`resume_capture`](Self::resume_capture)) does.
    pub fn probed(&mut self, tile: TileId, modified_ms: Option<u64>, at: Instant) {
        let min_interval = self.config.min_interval;
        let mut state = self.take(tile).unwrap_or_else(|| TileState::seed(at, min_interval));
        let at_ms = self.unix_ms(at);
        state.leased = false;
        state.last_change = modified_ms.map(|modified| modified.min(at_ms));
        state.own_rate = state.last_change.map_or(0.0, |changed| {
            1_000.0 / (at_ms - changed).max(millis(min_interval).max(1)) as f64
        });
        state.next_due = at + self.config.max_interval;
        self.put(tile, state);
    }

    /// Snapshots every tile's learned cadence and due time. A tile leased by
    /// [`next_due`](Scheduler::next_due) but not yet recorded is saved as leased and due at
    /// `now`, since its lease ends with the process. A watched tile is saved at the cadence it
    /// goes back to: whether it is still watched after the restart is for
    /// [`watch`](Self::watch) to say.
    pub fn export(&self, now: Instant) -> SchedulerState {
        let now_unix = self.unix(now);
        let tiles = self
            .tiles
            .iter()
            .map(|(&tile, state)| {
                let mut state = *state;
                if state.unwatched_rate.is_some() {
                    state.unwatch();
                    state.interval = self.own_interval(tile, &state, now_unix);
                }
                SavedTile {
                    index: tile.index(),
                    last_polled_ms: state.last_polled,
                    next_due_ms: self.unix_ms(if state.leased { now } else { state.next_due }),
                    interval_ms: millis(state.interval),
                    last_change_ms: state.last_change,
                    own_rate: state.own_rate,
                    last_outcome: state.last_outcome,
                    leased: state.leased,
                }
            })
            .collect();
        SchedulerState { tiles }
    }

    /// Rebuilds a scheduler from an [`export`](Self::export) under a new `config`, whose
    /// `epoch_ms` places the restart on the wall clock. Learned rates carry over unchanged,
    /// and each saved interval is held to the new bounds: clamped to the cadence bounds, or
    /// the new `refetch_404` for an empty tile. A tile that has answered is due that interval
    /// after its saved last poll, so a config change applies at once. A tile leased at export
    /// is due now, and a tile that never answered keeps its saved due time. A due time
    /// already past is due now. The working set is `seeds`, as in [`new`](Self::new): a saved
    /// tile outside them, after the region narrowed or the shard's tiles changed, is dropped,
    /// and a seed without saved state joins due now.
    ///
    /// `polled_until_ms` is when the run that saved `state` was last seen polling, if known.
    /// It kept polling after it saved, so a tile due before then was most likely polled when
    /// due, and is due again a whole number of intervals later: the first after
    /// `polled_until_ms`. Only what came due once that run stopped is due at once, not every
    /// tile whose poll the saved state missed.
    pub fn restore(
        model: A,
        config: SchedulerConfig,
        state: SchedulerState,
        seeds: impl IntoIterator<Item = TileId>,
        polled_until_ms: Option<u64>,
    ) -> Self {
        let mut scheduler = Self::new(model, config, []);
        let created = scheduler.created;
        let seeds: HashSet<TileId> = seeds.into_iter().collect();
        let mut tiles: HashMap<_, _> = state
            .tiles
            .into_iter()
            .filter(|saved| seeds.contains(&TileId::from_index(saved.index)))
            .map(|saved| {
                let mut state = TileState {
                    last_polled: saved.last_polled_ms,
                    next_due: created,
                    interval: Duration::from_millis(saved.interval_ms),
                    retry: Duration::ZERO,
                    last_change: saved.last_change_ms,
                    own_rate: saved.own_rate,
                    unwatched_rate: None,
                    nudged: None,
                    last_outcome: saved.last_outcome,
                    leased: false,
                    resumed: saved.last_polled_ms.is_some(),
                };
                state.interval = scheduler.bounded(&state);
                state.next_due = match state.last_polled {
                    _ if saved.leased => created,
                    Some(last) => {
                        let interval_ms = millis(state.interval).max(1);
                        let mut due_ms = last + interval_ms;
                        if let Some(until) = polled_until_ms.filter(|&until| due_ms < until) {
                            due_ms += (until - due_ms).div_ceil(interval_ms) * interval_ms;
                        }
                        scheduler.instant(due_ms)
                    }
                    None => scheduler.instant(saved.next_due_ms),
                };
                (TileId::from_index(saved.index), state)
            })
            .collect();
        let min_interval = scheduler.config.min_interval;
        for seed in seeds {
            tiles
                .entry(seed)
                .or_insert_with(|| TileState::seed(created, min_interval));
        }
        scheduler.replace_tiles(tiles);
        scheduler
    }

    /// Makes `tiles` the working set, building both queues in bulk.
    fn replace_tiles(&mut self, tiles: HashMap<TileId, TileState>) {
        let mut queues: [Vec<(Instant, u32)>; 2] = Default::default();
        for (tile, state) in &tiles {
            queues[state.class() as usize].push((state.next_due, tile.index()));
        }
        self.queues = queues.map(BTreeSet::from_iter);
        self.tiles = tiles;
    }

    /// Removes `tile` from the working set, for a change to its state that `put` writes back.
    fn take(&mut self, tile: TileId) -> Option<TileState> {
        let state = self.tiles.remove(&tile)?;
        self.queues[state.class() as usize].remove(&(state.next_due, tile.index()));
        Some(state)
    }

    /// Makes `tile` due by `by`, unless it is already, is being polled, or isn't in the
    /// working set. It still waits [`SchedulerConfig::min_interval`] after its last poll.
    pub fn hasten(&mut self, tile: TileId, by: Instant) {
        let last = self.tiles.get(&tile).and_then(|state| state.last_polled);
        let by = last.map_or(by, |last| by.max(self.instant(last) + self.config.min_interval));
        if self.tiles.get(&tile).is_some_and(|state| !state.leased && state.next_due > by) {
            let mut state = self.take(tile).expect("the tile is in the set");
            state.next_due = by;
            self.put(tile, state);
        }
    }

    fn put(&mut self, tile: TileId, state: TileState) {
        self.queues[state.class() as usize].insert((state.next_due, tile.index()));
        self.tiles.insert(tile, state);
    }

    /// Wall-clock Unix seconds of `at`, on the scheduler's clock.
    pub fn unix(&self, at: Instant) -> u64 {
        self.unix_ms(at) / MILLIS_PER_SEC
    }

    /// Wall-clock Unix milliseconds of `at`, which may precede `created` after a restore.
    fn unix_ms(&self, at: Instant) -> u64 {
        let epoch_ms = self.config.epoch_ms;
        match at.checked_duration_since(self.created) {
            Some(since) => epoch_ms + millis(since),
            None => epoch_ms.saturating_sub(millis(self.created - at)),
        }
    }

    /// The inverse of `unix_ms`, for due times. A time the platform's `Instant` cannot reach
    /// before `created` clamps to `created`, which is just as due.
    fn instant(&self, unix_ms: u64) -> Instant {
        let epoch_ms = self.config.epoch_ms;
        match unix_ms.checked_sub(epoch_ms) {
            Some(since) => self.created + Duration::from_millis(since),
            None => self
                .created
                .checked_sub(Duration::from_millis(epoch_ms - unix_ms))
                .unwrap_or(self.created),
        }
    }

    /// Expected changes per second: the tile's own rate once it has one, else the model prior.
    fn rate(&self, tile: TileId, state: &TileState, now_unix: u64) -> f64 {
        match state.own_rate > 0.0 {
            true => state.own_rate,
            false => self.model.expected_rate(tile, now_unix),
        }
    }

    /// The expected gap between the tile's changes, `1 / rate`, clamped to the cadence
    /// bounds. An empty tile is probed every `refetch_404`, or sooner if its own history says
    /// it changes faster: a busy tile that was just erased may be repainted at any moment. A
    /// watched tile waits no longer than its watch says.
    fn interval(&self, tile: TileId, state: &TileState, now_unix: u64) -> Duration {
        let own = self.own_interval(tile, state, now_unix);
        self.watched(tile, now_unix).map_or(own, |every| own.min(every))
    }

    /// The pace the watches hold `tile` to, if any is on.
    fn watched(&self, tile: TileId, now_unix: u64) -> Option<Duration> {
        fastest(self.running.iter().filter(|watch| now_unix < watch.until_unix), tile)
    }

    /// [`interval`](Self::interval) before any watch.
    fn own_interval(&self, tile: TileId, state: &TileState, now_unix: u64) -> Duration {
        if state.last_outcome == Some(Seen::Empty) {
            let own = (state.own_rate > 0.0).then(|| self.clamped(1.0 / state.own_rate));
            return own.map_or(self.config.refetch_404, |own| own.min(self.config.refetch_404));
        }
        let rate = self.rate(tile, state, now_unix);
        match rate > 0.0 {
            true => self.clamped(1.0 / rate),
            false => self.config.max_interval,
        }
    }

    /// `secs` as a cadence within the configured bounds.
    fn clamped(&self, secs: f64) -> Duration {
        let (min, max) = (self.config.min_interval, self.config.max_interval);
        Duration::from_secs_f64(secs.clamp(min.as_secs_f64(), max.as_secs_f64()))
    }

    /// `state.interval` under the current config: clamped to the cadence bounds, and for an
    /// empty tile no longer than `refetch_404`.
    fn bounded(&self, state: &TileState) -> Duration {
        let clamped = state
            .interval
            .clamp(self.config.min_interval, self.config.max_interval);
        match state.last_outcome {
            Some(Seen::Empty) => clamped.min(self.config.refetch_404),
            _ => clamped,
        }
    }

    /// How many tiles of `class` are due at `now`, counting no further than `limit`.
    fn due_count(&self, class: Class, now: Instant, limit: usize) -> usize {
        self.queues[class as usize]
            .iter()
            .take_while(|&&(next_due, _)| next_due <= now)
            .take(limit)
            .count()
    }

    /// Picks `n` due tiles of `class` out of its `RANKING_WINDOW × n` earliest due: the
    /// hottest, except that the explore share goes to the least recently polled.
    fn pick(&mut self, class: Class, now: Instant, n: usize) -> Vec<TileId> {
        let explore = carry(
            &mut self.explore_credit[class as usize],
            n,
            self.config.explore_fraction,
        );
        let exploit = n - explore;
        let now_unix = self.unix(now);
        let mut due: Vec<Candidate> = self.queues[class as usize]
            .iter()
            .take_while(|&&(next_due, _)| next_due <= now)
            .take(n.saturating_mul(RANKING_WINDOW))
            .map(|&(next_due, index)| {
                let tile = TileId::from_index(index);
                let state = &self.tiles[&tile];
                Candidate {
                    tile,
                    rate: self.rate(tile, state, now_unix),
                    last_polled: state.last_polled,
                    next_due,
                }
            })
            .collect();

        // Hottest first, then the stalest of the rest, the earliest due among equals; tile
        // index breaks ties deterministically.
        take_smallest(&mut due, exploit, |a, b| {
            b.rate
                .total_cmp(&a.rate)
                .then(a.tile.index().cmp(&b.tile.index()))
        });
        take_smallest(&mut due[exploit..], explore, |a, b| {
            (a.last_polled, a.next_due, a.tile.index()).cmp(&(b.last_polled, b.next_due, b.tile.index()))
        });
        due.truncate(n);
        due.into_iter().map(|candidate| candidate.tile).collect()
    }
}

impl TileState {
    fn seed(now: Instant, interval: Duration) -> Self {
        Self {
            last_polled: None,
            next_due: now,
            interval,
            retry: Duration::ZERO,
            last_change: None,
            own_rate: 0.0,
            unwatched_rate: None,
            nudged: None,
            last_outcome: None,
            leased: false,
            resumed: false,
        }
    }

    fn answered_since(&self, since_unix_ms: u64) -> bool {
        self.last_polled.is_some_and(|polled| polled >= since_unix_ms)
    }

    /// Goes back to the rate the tile had, and learned, without the watch.
    fn unwatch(&mut self) {
        if let Some(rate) = self.unwatched_rate.take() {
            self.own_rate = rate;
        }
    }

    fn class(&self) -> Class {
        match self.last_outcome {
            Some(Seen::Painted | Seen::Unchanged) => Class::Active,
            Some(Seen::Empty) | None => Class::Frontier,
        }
    }

    /// Folds one answer at wall-clock `at_ms` into the tile's change rate. `modified_ms` is
    /// the server's `Last-Modified` for new paint, when it sent one.
    ///
    /// New paint, and known paint going back to 404, is a change. Its gap from the last known
    /// change is a rate sample. On a first sighting (even of a probed tile), or the first answer
    /// after a restore (whose gap would span the downtime), the sample is instead how long the
    /// tile had gone unchanged, which only `Last-Modified` can say; without it the tile starts
    /// at the fastest cadence. New paint with `Last-Modified` keeps the rate at least one
    /// change per the paint's age, so a tile painted moments before the poll, perhaps mid-burst,
    /// is asked again moments later. An unchanged answer, or a tile still empty since its
    /// paint went, caps the rate at one change per quiet stretch so far.
    ///
    /// The paint's age says as much about the poll as about the tile, so a watched tile's
    /// `unwatched_rate` learns the same without it.
    fn observe(&mut self, seen: Seen, at_ms: u64, modified_ms: Option<u64>, min_gap: Duration) {
        let first = std::mem::replace(&mut self.resumed, false) || self.last_polled.is_none();
        let was_painted = matches!(self.last_outcome, Some(Seen::Painted | Seen::Unchanged));
        let min_gap_ms = millis(min_gap).max(1);
        let changed = seen == Seen::Painted || (seen == Seen::Empty && was_painted);
        match seen {
            _ if changed => {
                let changed_at = modified_ms.unwrap_or(at_ms).min(at_ms);
                let gap = match self.last_change.filter(|_| !first) {
                    Some(previous) => changed_at.saturating_sub(previous),
                    None => modified_ms.map_or(0, |_| at_ms - changed_at),
                };
                let sample = 1_000.0 / gap.max(min_gap_ms) as f64;
                let smoothed = |rate: f64| match rate > 0.0 {
                    true => rate + EWMA_ALPHA * (sample - rate),
                    false => sample,
                };
                let age = modified_ms.map(|_| (at_ms - changed_at).max(min_gap_ms));
                self.own_rate = smoothed(self.own_rate).max(age.map_or(0.0, |age| 1_000.0 / age as f64));
                self.unwatched_rate = self.unwatched_rate.map(smoothed);
                self.last_change = Some(changed_at);
            }
            // A tile still empty after paint was erased is as quiet as an unchanged one.
            Seen::Unchanged | Seen::Empty => match self.last_change {
                Some(changed) => {
                    let quiet = at_ms.saturating_sub(changed);
                    if quiet > 0 {
                        let ceiling = 1_000.0 / quiet as f64;
                        for rate in std::iter::once(&mut self.own_rate).chain(&mut self.unwatched_rate) {
                            if *rate <= 0.0 || *rate > ceiling {
                                *rate = ceiling;
                            }
                        }
                    }
                }
                // Already stored when first seen: unchanged since at least now.
                None if seen == Seen::Unchanged => self.last_change = Some(at_ms),
                // An empty tile with no paint to lose teaches nothing about change.
                None => {}
            },
            Seen::Painted => {}
        }
        self.last_polled = Some(at_ms);
        self.last_outcome = Some(seen);
    }
}

/// The fastest pace any of `watches` asks of `tile`.
fn fastest<'a>(watches: impl IntoIterator<Item = &'a Watch>, tile: TileId) -> Option<Duration> {
    watches.into_iter().filter(|watch| watch.tiles.contains(&tile)).map(|watch| watch.every).min()
}

/// The tiles touching `tile`: eight, or five at the canvas's top and bottom edges. Its left
/// and right edges meet at the antimeridian.
fn neighbours(tile: TileId) -> impl Iterator<Item = TileId> {
    let rows = tile.y.saturating_sub(1)..=(tile.y + 1).min(CANVAS_TILES - 1);
    rows.flat_map(move |y| [CANVAS_TILES - 1, 0, 1].map(|dx| TileId::new((tile.x + dx) % CANVAS_TILES, y)))
        .filter(move |&neighbour| neighbour != tile)
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// Whole picks owed out of `n` at `fraction`, with `credit` holding the fraction of a pick
/// carried between calls, so a share below one pick per call still comes due.
fn carry(credit: &mut f64, n: usize, fraction: f64) -> usize {
    let owed = *credit + n as f64 * fraction.clamp(0.0, 1.0);
    let whole = (owed + CARRY_EPSILON).floor().min(n as f64);
    *credit = (owed - whole).max(0.0);
    whole as usize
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
    last_polled: Option<u64>,
    next_due: Instant,
}

impl<A: ActivityModel> Scheduler for AdaptiveScheduler<A> {
    fn next_due(&mut self, now: Instant, budget: usize) -> Vec<TileId> {
        self.turn(now);
        // The frontier is owed its share; whatever either class has no due tiles for goes to
        // the other.
        let frontier_due = self.due_count(Class::Frontier, now, budget);
        let active_due = self.due_count(Class::Active, now, budget);
        let share = carry(
            &mut self.frontier_credit,
            budget,
            self.config.frontier_share,
        );
        let active = (budget - share.min(frontier_due)).min(active_due);
        let frontier = (budget - active).min(frontier_due);

        let mut picked = self.pick(Class::Active, now, active);
        picked.extend(self.pick(Class::Frontier, now, frontier));

        // Past any run: only `record` ends a lease.
        let lease = now + LEASE;
        for &tile in &picked {
            if let Some(mut state) = self.take(tile) {
                state.next_due = lease;
                state.leased = true;
                self.put(tile, state);
            }
        }
        picked
    }

    fn record(&mut self, tile: TileId, outcome: &Outcome, at: Instant) {
        let mut state = self
            .take(tile)
            .unwrap_or_else(|| TileState::seed(at, self.config.min_interval));
        state.leased = false;
        let config = &self.config;

        let (seen, modified_ms) = match outcome {
            Outcome::Empty => (Seen::Empty, None),
            Outcome::Unchanged => (Seen::Unchanged, None),
            Outcome::Painted { modified_ms, .. } => (Seen::Painted, *modified_ms),
            Outcome::Err(_) => {
                // Learn nothing, and retry soon: from min_interval, doubling while it keeps
                // failing, but never later than its own cadence would ask it again.
                state.retry = (state.retry * 2)
                    .max(config.min_interval)
                    .min(state.interval.max(config.min_interval));
                state.next_due = at + state.retry;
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
        // A first sighting says nothing new happened here.
        let changed = seen == Seen::Painted && state.last_polled.is_some();
        let watched = self.watched(tile, self.unix(at)).is_some();
        if watched {
            state.unwatched_rate.get_or_insert(state.own_rate);
        }
        state.observe(seen, self.unix_ms(at), modified_ms, config.min_interval);
        if !watched {
            state.unwatch();
        }
        state.retry = Duration::ZERO;
        state.nudged = None;
        state.interval = self.interval(tile, &state, self.unix(at));
        state.next_due = at + state.interval;
        let neighbours_due = at + state.interval.max(NEIGHBOUR_WAIT);
        self.put(tile, state);
        if changed {
            for neighbour in neighbours(tile) {
                if let Some(state) = self.tiles.get_mut(&neighbour) {
                    state.nudged = Some(state.nudged.map_or(neighbours_due, |due| due.min(neighbours_due)));
                }
                self.hasten(neighbour, neighbours_due);
            }
        }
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
    const FRONTIER_SHARE: f64 = 0.25;
    /// One change an hour.
    const HOURLY: f64 = 1.0 / 3600.0;
    const HOUR: Duration = Duration::from_secs(60 * 60);

    fn config(explore_fraction: f64) -> SchedulerConfig {
        SchedulerConfig {
            min_interval: MIN,
            max_interval: MAX,
            refetch_404: REFETCH_404,
            explore_fraction,
            frontier_share: FRONTIER_SHARE,
            epoch_ms: 1_700_000_000_000,
        }
    }

    fn painted() -> Outcome {
        Outcome::Painted {
            bytes: vec![1],
            etag: ETag("v".into()),
            modified_ms: None,
        }
    }

    /// New paint whose `Last-Modified` is `modified_ms`.
    fn painted_at(modified_ms: u64) -> Outcome {
        Outcome::Painted {
            bytes: vec![1],
            etag: ETag("v".into()),
            modified_ms: Some(modified_ms),
        }
    }

    fn tiles(n: u16) -> Vec<TileId> {
        (0..n).map(|x| TileId::new(x, 0)).collect()
    }

    /// Exported times are whole milliseconds, so a restored time may be off by one.
    fn assert_close(actual: Duration, expected: Duration) {
        assert!(
            actual.abs_diff(expected) <= Duration::from_millis(1),
            "{actual:?} != {expected:?}"
        );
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

    /// A tile is due one expected gap between its changes after its poll, held to the
    /// cadence bounds.
    #[test]
    fn a_tile_is_due_one_expected_gap_after_its_poll() {
        let tile = TileId::new(1, 1);
        for gap in [Duration::from_secs(1), Duration::from_secs(10 * 60), 30 * MAX] {
            let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
            let at = scheduler.created;
            // `Last-Modified` a gap before the first sighting sets the tile's rate to 1 / gap.
            scheduler.record(tile, &painted_at(scheduler.unix_ms(at) - millis(gap)), at);
            assert_close(scheduler.due_at(tile).unwrap() - at, gap.clamp(MIN, MAX));
        }
    }

    /// Paint spreading over the antimeridian from a busy tile reaches a tile last seen empty,
    /// which is asked again within a minute rather than after `refetch_404`. An unchanged
    /// answer hastens nothing, and nor does the first sighting of old paint.
    #[test]
    fn a_change_makes_the_tiles_around_it_due_soon() {
        let (busy, beside, apart) = (TileId::new(0, 0), TileId::new(CANVAS_TILES - 1, 1), TileId::new(2, 0));
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [busy, beside, apart]);
        let t0 = scheduler.created;
        for tile in [beside, apart] {
            scheduler.record(tile, &Outcome::Empty, t0);
        }
        let painted_ago = |scheduler: &AdaptiveScheduler<Constant>, at, secs: u64| {
            painted_at(scheduler.unix_ms(at) - secs * 1_000)
        };
        let old = painted_ago(&scheduler, t0, 30);
        scheduler.record(busy, &old, t0);
        let at = t0 + Duration::from_secs(30);
        scheduler.record(busy, &Outcome::Unchanged, at);
        assert_close(scheduler.due_at(beside).unwrap() - t0, REFETCH_404);

        let fresh = painted_ago(&scheduler, at, 1);
        scheduler.record(busy, &fresh, at);
        assert_close(scheduler.due_at(beside).unwrap() - at, NEIGHBOUR_WAIT);
        assert_close(scheduler.due_at(apart).unwrap() - t0, REFETCH_404);
    }

    /// Until a watch ends, its tiles are asked at least that often, empty ones and tiles
    /// restored with a long wait included; then each goes back to its own cadence.
    #[test]
    fn a_watched_area_is_polled_fast_until_the_watch_ends() {
        let all = tiles(4);
        let (watched, outside) = (all[1], all[3]);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), all.clone());
        let t0 = scheduler.created;
        for &tile in &all {
            scheduler.record(tile, &Outcome::Empty, t0);
        }
        let every = Duration::from_secs(120);
        let until_unix = scheduler.unix(t0) + 3600;
        let tiles = all[..3].iter().copied().collect();
        scheduler.watch(vec![Watch { tiles, every, from_unix: 0, until_unix, sweep: None }], t0);
        assert!(scheduler.due_at(watched).unwrap() - t0 < every);
        assert_close(scheduler.due_at(outside).unwrap() - t0, REFETCH_404);

        scheduler.record(watched, &Outcome::Empty, t0);
        assert_close(scheduler.due_at(watched).unwrap() - t0, every);
        let ended = t0 + HOUR;
        scheduler.record(watched, &Outcome::Empty, ended);
        assert_close(scheduler.due_at(watched).unwrap() - ended, REFETCH_404);
    }

    /// A watch of `tiles` every `secs`, from `from` after the scheduler's start until `until`.
    fn watch_of(scheduler: &AdaptiveScheduler<Constant>, tiles: &[TileId], secs: u64, from: Duration, until: Duration) -> Watch {
        let unix = |after| scheduler.unix(scheduler.created + after);
        Watch {
            tiles: tiles.iter().copied().collect(),
            every: Duration::from_secs(secs),
            from_unix: unix(from),
            until_unix: unix(until),
            sweep: None,
        }
    }

    /// A planned watch begins by itself, its tiles due over one cadence from that moment rather
    /// than all at once, and ends by itself, its tiles back at their own cadence without one
    /// more fast poll.
    #[test]
    fn a_planned_watch_begins_and_ends_by_itself() {
        let all = tiles(10);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), all.clone());
        let t0 = scheduler.created;
        for &tile in &all {
            scheduler.record(tile, &Outcome::Empty, t0);
        }
        let (from, until) = (Duration::from_secs(60), Duration::from_secs(120));
        let planned = watch_of(&scheduler, &all, 20, from, until);
        scheduler.watch(vec![planned], t0);
        assert_eq!(scheduler.next_due(t0 + from - Duration::from_secs(1), 10), []);

        // Every 2 s another tile comes due, and is due again 20 s later.
        let mut polled = Vec::new();
        for second in 60..120 {
            let at = t0 + Duration::from_secs(second);
            for tile in scheduler.next_due(at, 10) {
                scheduler.record(tile, &Outcome::Empty, at);
                polled.push(second);
            }
        }
        let expected: Vec<u64> = (60..120).step_by(2).collect();
        assert_eq!(polled, expected);

        assert_eq!(scheduler.next_due(t0 + until, 10), []);
        for tile in all {
            assert!(scheduler.due_at(tile).unwrap() >= t0 + REFETCH_404);
        }
    }

    /// Where watches overlap the fastest counts, and dropping it early leaves its tiles at the
    /// slower one's pace.
    #[test]
    fn overlapping_watches_poll_at_the_fastest() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let t0 = scheduler.created;
        let fast = watch_of(&scheduler, &[tile], 10, Duration::ZERO, HOUR);
        let slow = watch_of(&scheduler, &[tile], 120, Duration::ZERO, HOUR);
        scheduler.watch(vec![slow.clone(), fast], t0);
        scheduler.record(tile, &Outcome::Empty, t0);
        assert_close(scheduler.due_at(tile).unwrap() - t0, Duration::from_secs(10));

        scheduler.watch(vec![slow], t0 + Duration::from_secs(1));
        assert_close(scheduler.due_at(tile).unwrap() - t0, Duration::from_secs(120));
    }

    /// A watch shorter than its cadence still polls each tile once before it ends, and one that
    /// begins right after a poll leaves the tile its shortest wait.
    #[test]
    fn a_short_watch_reaches_every_tile() {
        let all = tiles(10);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), all.clone());
        let t0 = scheduler.created;
        for &tile in &all {
            scheduler.record(tile, &Outcome::Empty, t0);
        }
        let watch = watch_of(&scheduler, &all, 300, Duration::ZERO, Duration::from_secs(20));
        scheduler.watch(vec![watch], t0);
        let due = all.iter().map(|&tile| scheduler.due_at(tile).unwrap() - t0);
        let (first, last) = (due.clone().min().unwrap(), due.max().unwrap());
        assert_close(first, MIN);
        assert!(last < Duration::from_secs(20), "{last:?}");
    }

    /// Paint landing beside a watched tile still has it asked again soon, though the watch ends
    /// before that.
    #[test]
    fn a_watch_ending_keeps_a_tile_due_for_the_paint_beside_it() {
        let (busy, beside) = (TileId::new(5, 5), TileId::new(6, 5));
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [busy, beside]);
        let t0 = scheduler.created;
        let watch = watch_of(&scheduler, &[beside], 30, Duration::ZERO, Duration::from_secs(20));
        scheduler.watch(vec![watch], t0);
        for tile in [busy, beside] {
            scheduler.record(tile, &Outcome::Empty, t0);
        }
        let at = t0 + Duration::from_secs(10);
        scheduler.record(busy, &painted_at(scheduler.unix_ms(at) - 1_000), at);
        scheduler.next_due(t0 + Duration::from_secs(20), 0);
        assert_close(scheduler.due_at(beside).unwrap() - at, NEIGHBOUR_WAIT);
    }

    /// Hours of polling every 10 s leave a tile at the pace its changes have, neither faster for
    /// a poll that came seconds after one nor slower for all the polls that saw nothing. The
    /// same holds for what a restart in the middle of the watch goes on from.
    #[test]
    fn a_watch_teaches_a_tile_its_own_pace() {
        let tile = TileId::new(1, 1);
        let quiet = 30 * 24 * HOUR;
        for (gap, ends_after_change, expected) in [
            (HOUR, Duration::from_secs(5), HOUR),
            (HOUR, HOUR / 2, HOUR),
            (HOUR / 6, Duration::from_secs(5), HOUR / 6),
            // Never painted during the watch: unchanged for a month stays the slowest there is.
            (quiet, Duration::ZERO, MAX),
        ] {
            let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
            let t0 = scheduler.created;
            let start_ms = scheduler.unix_ms(t0);
            scheduler.record(tile, &painted_at(start_ms - millis(gap)), t0);
            let changes = if gap == quiet { 0 } else { 6 };
            let until = gap * changes + ends_after_change + HOUR * u32::from(changes == 0);
            let watch = watch_of(&scheduler, &[tile], 10, Duration::ZERO, until);
            scheduler.watch(vec![watch], t0);

            // Painted every `gap` from `t0` on: each poll sees new paint or none.
            let (mut painted, mut saved) = (0, None);
            let mut at = scheduler.due_at(tile).unwrap();
            while at < t0 + until {
                let latest = ((at - t0).as_secs() / gap.as_secs()) as u32;
                let outcome = match latest > painted {
                    true => painted_at(start_ms + millis(gap * latest)),
                    false => Outcome::Unchanged,
                };
                painted = latest;
                assert_eq!(scheduler.next_due(at, 1), [tile]);
                scheduler.record(tile, &outcome, at);
                let next = scheduler.due_at(tile).unwrap();
                assert!(next - at <= Duration::from_secs(10), "watched");
                saved = Some(scheduler.export(at));
                at = next;
            }
            scheduler.next_due(t0 + until, 0);
            let kept_to = |scheduler: &AdaptiveScheduler<Constant>| scheduler.tiles[&tile].interval;
            let near = |pace: Duration| pace.abs_diff(expected) <= expected / 10;
            assert!(near(kept_to(&scheduler)), "every {gap:?}: {:?}", kept_to(&scheduler));

            let restored = AdaptiveScheduler::restore(Constant(HOURLY), config(0.0), saved.unwrap(), [tile], None);
            assert!(near(kept_to(&restored)), "every {gap:?}, restarted: {:?}", kept_to(&restored));
        }
    }

    /// A tile quiet for hours that is painted 30 s before a poll is due again about 30 s
    /// later, then every few seconds while the burst lasts, and backs off once it stops.
    #[test]
    fn a_burst_on_a_quiet_tile_is_polled_while_it_lasts() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let t0 = scheduler.created;
        let start_ms = scheduler.unix_ms(t0);
        let ago = |at: Instant, secs: u64| start_ms + millis(at - t0) - secs * 1_000;
        scheduler.record(tile, &painted_at(ago(t0, 6 * 3600)), t0);
        let mut at = scheduler.due_at(tile).unwrap();
        scheduler.record(tile, &Outcome::Unchanged, at);
        assert!(scheduler.due_at(tile).unwrap() - at > 6 * HOUR, "a quiet tile");

        at = scheduler.due_at(tile).unwrap();
        scheduler.record(tile, &painted_at(ago(at, 30)), at);
        assert_close(scheduler.due_at(tile).unwrap() - at, Duration::from_secs(30));
        at = scheduler.due_at(tile).unwrap();
        scheduler.record(tile, &painted_at(ago(at, 2)), at);
        assert_eq!(scheduler.due_at(tile).unwrap() - at, MIN, "still painting");

        let mut interval = MIN;
        for _ in 0..4 {
            at = scheduler.due_at(tile).unwrap();
            scheduler.record(tile, &Outcome::Unchanged, at);
            let next = scheduler.due_at(tile).unwrap() - at;
            assert!(next > interval, "{next:?} after {interval:?}");
            interval = next;
        }
    }

    /// Paint that disappears is a change too: a tile flipping between painted and 404 every
    /// 10 s is polled at least that often.
    #[test]
    fn a_tile_flipping_between_painted_and_empty_is_hot() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let t0 = Instant::now();
        let gap = Duration::from_secs(10);
        let flips = [painted(), Outcome::Empty, painted(), Outcome::Empty, painted()];
        for (n, outcome) in flips.iter().enumerate() {
            scheduler.record(tile, outcome, t0 + gap * n as u32);
        }
        assert!(scheduler.due_at(tile).unwrap() - (t0 + gap * 4) <= gap);
    }

    /// A first sighting with `Last-Modified` is due again about as long after as the tile had
    /// gone unchanged, and each quiet poll after that doubles the wait.
    #[test]
    fn a_new_tile_is_paced_by_how_long_it_had_been_unchanged() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let at = scheduler.created;
        let ten_minutes = Duration::from_secs(10 * 60);
        let changed = scheduler.unix_ms(at) - millis(ten_minutes);

        scheduler.record(tile, &painted_at(changed), at);
        assert_close(scheduler.due_at(tile).unwrap() - at, ten_minutes);

        let mut due = scheduler.due_at(tile).unwrap();
        for quiet in [2, 4, 8] {
            scheduler.record(tile, &Outcome::Unchanged, due);
            let next = scheduler.due_at(tile).unwrap();
            assert_close(next - due, ten_minutes * quiet);
            due = next;
        }
    }

    /// Without `Last-Modified`, a new tile starts at the fastest cadence and backs off as it
    /// stays quiet, rather than waiting out the prior.
    #[test]
    fn without_last_modified_a_new_tile_starts_fast_and_backs_off() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(1.0 / (7.0 * 86_400.0)), config(0.0), [tile]);
        let at = scheduler.created;

        scheduler.record(tile, &painted(), at);
        assert_eq!(scheduler.due_at(tile).unwrap() - at, MIN);
        scheduler.record(tile, &Outcome::Unchanged, at + MIN);
        assert_eq!(scheduler.due_at(tile).unwrap() - (at + MIN), MIN);
        scheduler.record(tile, &Outcome::Unchanged, at + MIN * 2);
        assert_eq!(scheduler.due_at(tile).unwrap() - (at + MIN * 2), MIN * 2);
    }

    /// The server's change times, not when the polls happened, set the rate: changes two
    /// minutes apart, each seen by the poll a minute later, settle near two minutes.
    #[test]
    fn last_modified_gaps_set_the_cadence() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let at = scheduler.created;
        let start_ms = scheduler.unix_ms(at);
        let minute = Duration::from_secs(60);
        for n in 1..=20_u32 {
            let poll = at + minute * n;
            match n % 2 {
                1 => scheduler.record(tile, &painted_at(start_ms + millis(minute * (n - 1))), poll),
                _ => scheduler.record(tile, &Outcome::Unchanged, poll),
            }
        }
        let interval = scheduler.due_at(tile).unwrap() - (at + minute * 20);
        assert!((Duration::from_secs(90)..=Duration::from_secs(150)).contains(&interval), "{interval:?}");
    }

    /// A busy tile that goes to 404 is checked again at its own fast cadence, not after the
    /// 404 probe's, and slows back to it while it stays empty; an empty tile with no history
    /// of change keeps the probe cadence.
    #[test]
    fn a_busy_tile_that_goes_empty_is_checked_again_soon() {
        let [busy, quiet] = [TileId::new(1, 1), TileId::new(2, 2)];
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [busy, quiet]);
        assert_eq!(poll_when_due(&mut scheduler, busy, &painted(), 20), MIN);
        let at = scheduler.due_at(busy).unwrap();

        scheduler.record(busy, &Outcome::Empty, at);
        scheduler.record(quiet, &Outcome::Empty, at);

        assert_eq!(scheduler.due_at(busy).unwrap() - at, MIN);
        assert_eq!(scheduler.due_at(quiet).unwrap() - at, REFETCH_404);
        let mut at = at;
        for _ in 0..10 {
            at = scheduler.due_at(busy).unwrap();
            scheduler.record(busy, &Outcome::Empty, at);
        }
        assert_eq!(scheduler.due_at(busy).unwrap() - at, REFETCH_404, "still empty: quiet again");
    }

    /// A tile in flight is offered again only once its answer is in, however long its lane
    /// holds it: two requests for it could land out of order.
    #[test]
    fn a_tile_in_flight_is_not_offered_again() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let now = scheduler.created;
        assert_eq!(scheduler.next_due(now, 1), [tile]);

        assert_eq!(scheduler.next_due(now + 2 * MAX, 1), []);
        scheduler.record(tile, &Outcome::Empty, now + 2 * MAX);
        assert_eq!(scheduler.next_due(now + 2 * MAX + REFETCH_404, 1), [tile]);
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
        assert!(early > HOUR && early < MAX, "{early:?}");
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

    /// Three due active tiles: `hot` (changes every poll), `warm` (recently polled, hotter
    /// than the prior), and `cold` (polled once, longest ago). Budget is two.
    fn explore_scenario(explore_fraction: f64) -> Vec<TileId> {
        let [hot, warm, cold] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        let mut scheduler = AdaptiveScheduler::new(
            Constant(1.0 / 600.0),
            config(explore_fraction),
            [hot, warm, cold],
        );
        let t0 = Instant::now();
        scheduler.record(cold, &Outcome::Unchanged, t0);
        scheduler.record(hot, &painted(), t0);
        scheduler.record(hot, &painted(), t0 + MIN);
        scheduler.record(warm, &Outcome::Unchanged, t0);
        scheduler.record(warm, &painted(), t0 + Duration::from_secs(60));

        let now = t0 + Duration::from_secs(700);
        scheduler.next_due(now, 2)
    }

    #[test]
    fn explore_reserve_surfaces_a_stale_cold_tile() {
        let [hot, warm, cold] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        assert_eq!(explore_scenario(0.0), [hot, warm]);
        assert_eq!(explore_scenario(0.5), [hot, cold]);
    }

    /// Under load every call asks for one tile. Two cold tiles, polled longest ago, stay due
    /// among hotter ones; at `explore_fraction = 0.2` every fifth pick goes to the stalest.
    #[test]
    fn explore_share_survives_single_slot_calls() {
        let seeds = tiles(12);
        let (cold, hot) = seeds.split_at(2);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.2), seeds.clone());
        let t0 = Instant::now();
        for &tile in cold {
            scheduler.record(tile, &Outcome::Unchanged, t0);
        }
        for &tile in hot {
            scheduler.record(tile, &painted(), t0 + HOUR);
            scheduler.record(tile, &painted(), t0 + HOUR + MIN);
        }

        let now = t0 + HOUR + MIN * 2;
        let explored: Vec<usize> = (0..10)
            .map(|_| scheduler.next_due(now, 1))
            .enumerate()
            .filter(|(_, picked)| cold.contains(&picked[0]))
            .map(|(call, _)| call)
            .collect();
        assert_eq!(explored, [4, 9]);
    }

    /// Every seed is due at startup. A painted tile due seconds later must not wait behind
    /// that whole frontier wave, yet the frontier keeps its share while both are backlogged,
    /// and either side's unused share goes to the other.
    #[test]
    fn active_tiles_and_the_frontier_share_a_backlog() {
        let active = tiles(100);
        let frontier = (0..1000).map(|x| TileId::new(x, 1));
        let mut scheduler = AdaptiveScheduler::new(
            Constant(1.0),
            config(0.0),
            frontier.chain(active.iter().copied()),
        );
        let t0 = scheduler.created;
        for &tile in &active {
            scheduler.record(tile, &painted(), t0);
        }
        let now = t0 + MIN;
        let is_active = |tile: &TileId| active.contains(tile);

        let picks: Vec<TileId> = (0..8).flat_map(|_| scheduler.next_due(now, 1)).collect();
        assert!(is_active(&picks[0]));
        assert_eq!(picks.iter().filter(|tile| !is_active(tile)).count(), 2);

        // 94 active tiles are left for a frontier share of 50; the frontier takes the rest.
        let picks = scheduler.next_due(now, 200);
        assert_eq!(picks.iter().filter(|tile| is_active(tile)).count(), 94);
        assert_eq!(picks.len(), 200);
    }

    /// A failed request is retried after `min_interval`, doubling while the tile keeps failing,
    /// never later than its own cadence. A tile with a long learned cadence still answers soon,
    /// so a capture can finish.
    #[test]
    fn errors_retry_soon_and_back_off_up_to_the_cadence() {
        let tile = TileId::new(1, 1);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let at = Instant::now();
        let error = Outcome::Err("timeout".into());
        scheduler.record(tile, &Outcome::Empty, at);
        assert_eq!(scheduler.due_at(tile), Some(at + REFETCH_404));

        for retry in [MIN, MIN * 2, MIN * 4] {
            scheduler.record(tile, &error, at);
            assert_eq!(scheduler.due_at(tile), Some(at + retry));
        }
        for _ in 0..10 {
            scheduler.record(tile, &error, at);
        }
        assert_eq!(scheduler.due_at(tile), Some(at + REFETCH_404), "capped at the cadence");

        scheduler.record(tile, &Outcome::Empty, at);
        assert_eq!(scheduler.due_at(tile), Some(at + REFETCH_404), "an answer keeps the cadence");
        scheduler.record(tile, &error, at);
        assert_eq!(scheduler.due_at(tile), Some(at + MIN), "and starts the next retry over");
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
        assert_eq!(scheduler.due_at(tile), Some(at + MIN), "an error still waits to retry");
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
        restarted.epoch_ms += millis(export_at - t0 + downtime);
        let new = AdaptiveScheduler::restore(
            Constant(HOURLY),
            restarted,
            through_bincode(old.export(export_at)),
            [tile],
            None,
        );

        assert_close(new.due_at(tile).unwrap() - new.created, left - downtime);
        let (before, after) = (&old.tiles[&tile], &new.tiles[&tile]);
        assert_eq!(new.rate(tile, after, 0), old.rate(tile, before, 0));
        assert_close(after.interval, before.interval);
    }

    /// The first answer after a restore spans the downtime, so it only re-baselines: a hot
    /// tile restored after two days keeps its cadence instead of learning from the outage,
    /// and the answer after that learns from a gap measured since the restart.
    #[test]
    fn the_first_answer_after_restore_learns_nothing_from_the_downtime() {
        const TWO_DAYS: Duration = Duration::from_secs(2 * 24 * 60 * 60);
        let tile = TileId::new(1, 1);
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [tile]);
        let t0 = old.created;
        let hot = poll_when_due(&mut old, tile, &painted(), 6);
        assert!(hot < Duration::from_secs(60), "{hot:?}");
        let exported_at = old.due_at(tile).unwrap();

        let mut two_days_on = config(0.0);
        two_days_on.epoch_ms += millis(exported_at - t0 + TWO_DAYS);
        let mut new = AdaptiveScheduler::restore(
            Constant(HOURLY),
            two_days_on,
            through_bincode(old.export(exported_at)),
            [tile],
            None,
        );
        let at = new.created;
        new.record(tile, &painted(), at);
        assert_close(new.due_at(tile).unwrap() - at, hot);

        new.record(tile, &painted(), at + hot);
        assert!(new.due_at(tile).unwrap() - (at + hot) <= hot, "still hot after the restart");
    }

    /// A restart under a new config applies it to every answered tile at once, measured from
    /// its last poll; a tile in flight at export is still due at once.
    #[test]
    fn restore_applies_new_cadence_bounds_from_the_last_poll() {
        let [leased, active, empty] = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0)];
        let mut old =
            AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [leased, active, empty]);
        let t0 = old.created;
        let minutes = |n: u64| Duration::from_secs(n * 60);
        old.record(leased, &Outcome::Unchanged, t0); // due in an hour
        old.record(active, &Outcome::Unchanged, t0 + minutes(30)); // due in an hour
        old.record(empty, &Outcome::Empty, t0 + minutes(50)); // due in REFETCH_404
        let export_at = t0 + HOUR;
        assert_eq!(old.next_due(export_at, 1), [leased]);

        let mut tighter = config(0.0);
        tighter.epoch_ms += millis(HOUR);
        tighter.min_interval = 2 * HOUR;
        tighter.refetch_404 = minutes(20);
        let mut new = AdaptiveScheduler::restore(
            Constant(HOURLY),
            tighter,
            through_bincode(old.export(export_at)),
            [leased, active, empty],
            None,
        );

        let created = new.created;
        assert_close(new.due_at(active).unwrap() - created, minutes(90));
        assert_close(new.due_at(empty).unwrap() - created, minutes(10));
        assert_eq!(new.next_due(created, 10), [leased]);
        let (before, after) = (&old.tiles[&active], &new.tiles[&active]);
        assert_eq!(new.rate(active, after, 0), old.rate(active, before, 0));
    }

    #[test]
    fn a_continuous_capture_keeps_the_restored_cadence_of_answered_tiles() {
        let tiles = tiles(2);
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), tiles.clone());
        let began = old.unix_ms(old.created);
        old.record(tiles[0], &painted(), old.created);
        let mut resumed = AdaptiveScheduler::restore(
            Constant(HOURLY), config(0.0), old.export(old.created), tiles.clone(), None,
        );
        let due = resumed.due_at(tiles[0]);
        let now = resumed.created;
        assert_eq!(resumed.resume_capture(began, now, None), [tiles[1]]);
        assert_eq!(resumed.due_at(tiles[0]), due);
    }

    /// A capture-only run holds back answered tiles until the remaining tiles answer.
    #[test]
    fn a_capture_asks_only_for_tiles_unanswered_since_it_began() {
        let tiles = [TileId::new(0, 0), TileId::new(1, 0), TileId::new(2, 0), TileId::new(3, 0)];
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), tiles);
        let t0 = old.created;
        let began = t0 + Duration::from_secs(60);
        old.record(tiles[0], &Outcome::Unchanged, t0);
        old.record(tiles[1], &painted(), t0);
        old.record(tiles[2], &Outcome::Empty, began);
        let since = old.unix_ms(began);
        let mut new =
            AdaptiveScheduler::restore(Constant(HOURLY), config(0.0), through_bincode(old.export(began)), tiles, None);
        let now = new.created;
        assert_eq!(new.unanswered_since(since), 3, "tile 3 never answered");

        let hold = now + Duration::from_secs(24 * 60 * 60);
        assert_eq!(new.resume_capture(since, now, Some(hold)).len(), 3);
        let mut due = new.next_due(now, 10);
        due.sort_by_key(|tile| tile.index());
        assert_eq!(due, [tiles[0], tiles[1], tiles[3]]);
        assert_eq!(new.due_at(tiles[2]), Some(hold));
        let (before, after) = (&old.tiles[&tiles[1]], &new.tiles[&tiles[1]]);
        assert_eq!(new.rate(tiles[1], after, 0), old.rate(tiles[1], before, 0));

        let after_all = old.unix_ms(began + Duration::from_secs(1));
        assert_eq!(new.resume_capture(after_all, now, Some(hold)).len(), 4, "a new capture asks for all");
    }

    /// After a probe, a capture asks the painted tiles, the most recently changed first, and
    /// holds back the empty one. A probed tile's first answer rates it by how long it had gone
    /// unchanged, not by the moments since the probe.
    #[test]
    fn a_capture_after_a_probe_asks_painted_tiles_latest_change_first() {
        let tiles = tiles(4);
        let mut scheduler = AdaptiveScheduler::new(Constant(HOURLY), config(0.5), tiles.clone());
        let t0 = scheduler.created;
        let (began, hour) = (scheduler.unix_ms(t0), millis(HOUR));
        assert_eq!(scheduler.next_due(t0, 4).len(), 4);
        scheduler.probed(tiles[0], Some(began - 3 * hour), t0);
        scheduler.record(tiles[1], &Outcome::Empty, t0);
        scheduler.probed(tiles[2], Some(began - hour), t0);
        scheduler.probed(tiles[3], Some(began - 2 * hour), t0);
        assert_eq!(scheduler.next_due(t0, 4), [], "a probe asks no tile twice");

        assert_eq!(scheduler.resume_capture(began, t0, None), [tiles[2], tiles[3], tiles[0]]);
        assert_eq!(scheduler.due_at(tiles[1]), Some(t0 + REFETCH_404));
        // One pick a call, the second an explore pick.
        let order: Vec<_> = (0..4).flat_map(|_| scheduler.next_due(t0, 1)).collect();
        assert_eq!(order, [tiles[2], tiles[3], tiles[0]]);

        scheduler.record(tiles[2], &painted_at(began - hour), t0);
        assert_close(scheduler.due_at(tiles[2]).unwrap() - t0, HOUR);
    }

    /// A run killed five minutes after its last save had kept polling until then. Restored a
    /// minute later, only the tiles that came due in that minute are due at once, not every
    /// tile whose poll the save missed.
    #[test]
    fn a_restore_makes_due_only_what_came_due_after_the_last_run_stopped() {
        let seconds = |n: u64| Duration::from_secs(n);
        // Every ten minutes, a hundred tiles polled six seconds apart.
        let tiles: Vec<_> = (0..100).map(|x| TileId::new(x, 0)).collect();
        let mut old = AdaptiveScheduler::new(Constant(1.0 / 600.0), config(0.0), tiles.clone());
        let t0 = old.created;
        for (i, &tile) in (0..).zip(&tiles) {
            old.record(tile, &Outcome::Unchanged, t0 + seconds(6 * i));
        }
        let (saved_at, stopped_at, restarted_at) = (t0 + seconds(600), t0 + seconds(900), seconds(960));
        let restore = |polled_until_ms| {
            let mut restarted = config(0.0);
            restarted.epoch_ms += millis(restarted_at);
            let state = through_bincode(old.export(saved_at));
            AdaptiveScheduler::restore(Constant(1.0 / 600.0), restarted, state, tiles.clone(), polled_until_ms)
        };

        let mut resumed = restore(Some(old.unix_ms(stopped_at)));
        let created = resumed.created;
        let mut due = resumed.next_due(created, 1000);
        due.sort_by_key(|tile| tile.index());
        assert_eq!(due, tiles[50..=60], "due from 15 minutes, when the run stopped, through 16");
        let polled_then = tiles[0];
        assert_close(resumed.due_at(polled_then).unwrap() - created, seconds(240));

        let mut unaware = restore(None);
        let created = unaware.created;
        assert_eq!(unaware.next_due(created, 1000).len(), 61, "everything the save missed");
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
            [leased, idle, fresh],
            None,
        );
        let created = new.created;
        assert_eq!(new.next_due(created, 10), [leased, idle, fresh]);
    }

    /// A restart with a narrower region, or as a shard owning other tiles, polls only the
    /// tiles it now has, whatever the saved state held.
    #[test]
    fn a_restore_keeps_only_the_tiles_seeded_now() {
        let [kept, dropped] = [TileId::new(0, 0), TileId::new(1, 0)];
        let mut old = AdaptiveScheduler::new(Constant(HOURLY), config(0.0), [kept, dropped]);
        let now = old.created;
        old.record(kept, &painted(), now);
        old.record(dropped, &painted(), now);

        let new = AdaptiveScheduler::restore(Constant(HOURLY), config(0.0), through_bincode(old.export(now)), [kept], None);
        assert_eq!(new.tiles(), [kept]);
    }
}
