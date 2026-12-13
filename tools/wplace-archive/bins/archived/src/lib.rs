//! **wplace-archive** orchestration — wire the crates into a running archiver.
//!
//! The canvas is polled like a variable-framerate video. [`run`] keeps a fixed number of requests
//! in flight, asking the [`Scheduler`] which tiles are due, fetching each over a [`LanePool`] lane,
//! storing changed tiles in a [`TileStore`] and feeding every outcome back to the scheduler and the
//! activity model. On a fresh store, [`probe`] first asks every tile with a HEAD, so the first
//! pass GETs only the painted tiles, most recently changed first: that pass is the baseline
//! keyframe. What the scheduler and activity model learn is checkpointed as [`Learned`], so a
//! restart resumes each tile's cadence instead of polling the whole canvas again.
//!
//! The functions are generic over the `wpa-contracts` traits, so the binary runs them against the
//! real HTTP fetcher and IPv6 lanes while tests run them against a local mock over loopback.

use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Write};
use std::net::IpAddr;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::Context;
use futures::stream::{FuturesUnordered, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use wpa_activity::CountStore;
use wpa_codec::manifest::{MANIFEST, Manifest};
use wpa_contracts::{CANVAS_TILES, Fetcher, Lane, LanePool, Outcome, Scheduler, TileId, TileStore};
use wpa_metrics::Metrics;
use wpa_ratelimit::RateLimiter;
use wpa_schedule::{ActivityModel, AdaptiveScheduler, SchedulerState};
use wpa_store::BlobStore;
use wpa_temporal::TemporalModel;

/// [`Metrics`] counter for tiles that came back with new bytes.
pub const PAINTED: &str = "painted";
/// [`Metrics`] counter for tiles that revalidated to 304.
pub const UNCHANGED: &str = "unchanged";
/// [`Metrics`] counter for tiles that do not exist (404).
pub const EMPTY: &str = "empty";
/// [`Metrics`] counter for requests the server rate limited (429).
pub const THROTTLED: &str = "throttled";
/// [`Metrics`] counter for failed fetches and stores.
pub const ERRORS: &str = "errors";

/// How many seconds' worth of a [`FixedLanePool`]'s rate its bucket holds, so the timer's
/// 1 ms wake granularity can't throttle it below that rate.
const FIXED_LANE_BURST_SECS: f64 = 0.01;

/// Adapts a shared [`TemporalModel`] to the scheduler's [`ActivityModel`] seam.
///
/// The model lives behind a shared lock so the orchestrator can keep recording changes into it
/// while the scheduler reads it as a prior.
pub struct TemporalPrior(pub std::sync::Arc<Mutex<TemporalModel>>);

impl ActivityModel for TemporalPrior {
    fn expected_rate(&self, tile: TileId, now_unix: u64) -> f64 {
        self.0.lock().expect("temporal model poisoned").expected_rate(tile, now_unix)
    }
}

/// A fixed set of source addresses handed out round-robin, for loopback runs against a local
/// mock. All of them share one `rate` ceiling, and a 429 holds its address for its
/// `Retry-After`. Real IPv6 runs use `wpa_lanes::RoundRobinLanePool`.
pub struct FixedLanePool {
    addresses: Vec<IpAddr>,
    next: AtomicUsize,
    limiter: RateLimiter<IpAddr>,
}

impl FixedLanePool {
    /// Build a pool over `addresses`, capped at `rate` requests per second in total.
    ///
    /// # Panics
    ///
    /// Panics if `addresses` is empty or `rate` is not positive and finite.
    pub fn new(addresses: Vec<IpAddr>, rate: f64) -> Self {
        assert!(!addresses.is_empty(), "a lane pool needs at least one address");
        let burst = (rate * FIXED_LANE_BURST_SECS).ceil().max(1.0) as u32;
        Self {
            addresses,
            next: AtomicUsize::new(0),
            limiter: RateLimiter::new(rate, rate, burst),
        }
    }
}

impl LanePool for FixedLanePool {
    async fn acquire(&self) -> Lane {
        let i = self.next.fetch_add(1, Ordering::Relaxed) % self.addresses.len();
        let source = self.addresses[i];
        self.limiter.acquire(source).await;
        Lane { source }
    }

    fn penalize(&self, lane: &Lane, wait: Duration) {
        self.limiter.penalize(lane.source, wait);
    }
}

/// A stop signal the archive loop and its waiting requests can await. Clones share it.
#[derive(Clone)]
pub struct Stop {
    own: watch::Sender<bool>,
    /// A [`child`](Self::child)'s parent, whose stop stops it too.
    parent: Option<Box<Stop>>,
}

impl Stop {
    pub fn new() -> Self {
        Self { own: watch::channel(false).0, parent: None }
    }

    /// Ask [`run`] to stop: it sends nothing new and lets requests already sent finish.
    pub fn stop(&self) {
        self.own.send_replace(true);
    }

    pub fn is_stopped(&self) -> bool {
        *self.own.borrow() || self.parent.as_ref().is_some_and(|parent| parent.is_stopped())
    }

    /// A stop signal of its own that is also stopped whenever this one is: for a phase, such
    /// as a capture, that stops itself without stopping what follows it.
    pub fn child(&self) -> Self {
        Self { own: watch::channel(false).0, parent: Some(Box::new(self.clone())) }
    }

    /// Resolves once this signal, or a parent's, is stopped.
    pub async fn stopped(&self) {
        let mut stopped = self.own.subscribe();
        // The sender is `self`, so the channel can't close while this waits.
        let own = async {
            let _ = stopped.wait_for(|stopped| *stopped).await;
        };
        match &self.parent {
            Some(parent) => {
                tokio::select! {
                    () = own => {}
                    () = Box::pin(parent.stopped()) => {}
                }
            }
            None => own.await,
        }
    }
}

impl Default for Stop {
    fn default() -> Self {
        Self::new()
    }
}

/// Everything a restart needs to resume: each tile's learned cadence and due time, and the
/// per-region activity model.
#[derive(Serialize, Deserialize)]
pub struct Learned {
    pub scheduler: SchedulerState,
    pub temporal: TemporalModel,
}

impl Learned {
    /// The state saved at `path`, or `None` before the first save.
    pub fn load(path: &Path) -> anyhow::Result<Option<Self>> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
        };
        bincode::deserialize_from(BufReader::new(file))
            .map(Some)
            .with_context(|| format!("reading learned state {}", path.display()))
    }

    /// Write to `path` through a synced temp file and a rename, so a crash at any point keeps
    /// the last complete save.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        let temp = path.with_extension("tmp");
        let mut writer = BufWriter::new(
            File::create(&temp).with_context(|| format!("creating {}", temp.display()))?,
        );
        bincode::serialize_into(&mut writer, self)?;
        writer.into_inner().map_err(io::IntoInnerError::into_error)?.sync_all()?;
        install(&temp, path).with_context(|| format!("replacing {}", path.display()))
    }
}

/// Record how far one archiver run watched the canvas: from `from_ms`, when it began, to
/// `to_ms`. A later checkpoint of the same run replaces its line, so the file holds a line per
/// run. The store lock serializes writers; the file is replaced whole ([`write_atomically`]),
/// so the encoder, reading it without the lock, sees every run's line.
pub fn append_watched_span(store: &Path, from_ms: u64, to_ms: u64) -> anyhow::Result<()> {
    let path = store.join("watched.jsonl");
    let mut text = match fs::read(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    // Drop a partial line an older version left, then this run's line if it is the last.
    text.truncate(text.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1));
    let last = text[..text.len().saturating_sub(1)].iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
    let run_line = format!("{{\"from_ms\":{from_ms},");
    if text[last..].starts_with(run_line.as_bytes()) {
        text.truncate(last);
    }
    text.extend_from_slice(format!("{run_line}\"to_ms\":{to_ms}}}\n").as_bytes());
    write_atomically(&path, &text)
}

/// Replace `path` with `bytes` through a synced temp file and a rename, so a reader or a
/// crash at any point finds the old contents or the new, whole.
pub fn write_atomically(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        install(&temp, path)
    };
    write().with_context(|| format!("writing {}", path.display()))
}

/// Publish a synced file and make its name durable before the next checkpoint step.
fn install(temp: &Path, path: &Path) -> io::Result<()> {
    fs::rename(temp, path)?;
    let parent = path.parent().filter(|dir| !dir.as_os_str().is_empty());
    File::open(parent.unwrap_or(Path::new(".")))?.sync_all()
}

/// The journal offset the timelapse in directory `timelapse` is encoded up to, from its
/// manifest, or `None` before its first encode. `wpa-encoder` installs the manifest last, by a
/// rename, once everything before the offset is encoded and synced, and starts its next encode
/// there. The directory is synced after the read, so the manifest read survives a crash
/// before anything is freed on its word.
pub fn encoded_offset(timelapse: &Path) -> anyhow::Result<Option<u64>> {
    let path = timelapse.join(MANIFEST);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
    };
    let manifest: Manifest = serde_json::from_slice(&bytes).with_context(|| format!("reading {}", path.display()))?;
    File::open(timelapse)
        .and_then(|dir| dir.sync_all())
        .with_context(|| format!("syncing {}", timelapse.display()))?;
    Ok(Some(manifest.journal_offset))
}

/// Free what the timelapse holds, once it is encoded up to journal offset `encoded`
/// ([`encoded_offset`]): delete the captures no line from there on names
/// ([`BlobStore::prune`]), since level 0 of the timelapse records every change losslessly, and
/// drop the lines before both it and what the activity counts have consumed
/// ([`BlobStore::trim_journal`]); a store that keeps no counts keeps its journal. The encoder
/// reads the store without its lock, so only the archiver frees it, and never past `encoded`:
/// the next encode reads only lines from there on and the captures they name, and journal
/// offsets survive the trim. Returns how many captures it deleted.
pub fn free_encoded(store: &BlobStore, encoded: u64) -> anyhow::Result<usize> {
    let captures = store.prune(encoded).context("deleting the captures encoded")?;
    if let Some(counted) = CountStore::synced(store.root())? {
        store.trim_journal(encoded.min(counted)).context("trimming the journal")?;
    }
    Ok(captures)
}

/// How the archive loop paces itself.
#[derive(Clone, Copy, Debug)]
pub struct Pacing<'a> {
    /// Requests kept in flight.
    pub concurrency: usize,
    /// How long to wait before asking again when no tile is due.
    pub idle: Duration,
    /// How often [`run`] hands the scheduler to its checkpoint callback.
    pub checkpoint_every: Duration,
    /// Stop once each of these tiles has answered: one full capture. Other tiles answering
    /// meanwhile don't count. `None` runs until stopped.
    pub capture: Option<&'a [TileId]>,
}

/// Wall-clock seconds for the activity model: `epoch_unix` at `started`, advanced by real time.
#[derive(Clone, Copy)]
struct Clock {
    started: Instant,
    epoch_unix: u64,
}

impl Clock {
    fn now_unix(self) -> u64 {
        self.epoch_unix + self.started.elapsed().as_secs()
    }
}

/// Words of one bit per canvas tile.
const TILE_WORDS: usize = (CANVAS_TILES as usize * CANVAS_TILES as usize).div_ceil(64);

/// Tiles that have answered at least once in this run: one bit per canvas tile.
struct Answered {
    bits: Vec<AtomicU64>,
}

impl Answered {
    fn new() -> Self {
        Self { bits: (0..TILE_WORDS).map(|_| AtomicU64::new(0)).collect() }
    }

    /// Mark `tile` as answered, returning whether it already was.
    fn mark(&self, tile: TileId) -> bool {
        let index = tile.index() as usize;
        let bit = 1 << (index % 64);
        self.bits[index / 64].fetch_or(bit, Ordering::Relaxed) & bit != 0
    }
}

/// The tiles a capture still waits on: one bit per canvas tile, and how many.
struct Waiting {
    bits: Vec<u64>,
    left: usize,
}

impl Waiting {
    fn new(tiles: &[TileId]) -> Self {
        let mut waiting = Self { bits: vec![0; TILE_WORDS], left: 0 };
        for &tile in tiles {
            let index = tile.index() as usize;
            let bit = 1 << (index % 64);
            if waiting.bits[index / 64] & bit == 0 {
                waiting.bits[index / 64] |= bit;
                waiting.left += 1;
            }
        }
        waiting
    }

    /// Note that `tile` answered.
    fn answer(&mut self, tile: TileId) {
        let index = tile.index() as usize;
        let bit = 1 << (index % 64);
        if self.bits[index / 64] & bit != 0 {
            self.bits[index / 64] &= !bit;
            self.left -= 1;
        }
    }
}

/// Count an answer at `at_unix` as watched time for the activity model, and as a change at
/// `changed_at` when there is one and the tile already answered earlier in this run. A first
/// sighting, or the first answer after a restart, may show a change from before the archiver
/// was watching.
fn note_answer(
    temporal: &Mutex<TemporalModel>,
    answered: &Answered,
    tile: TileId,
    at_unix: u64,
    changed_at: Option<u64>,
) {
    let watched_before = answered.mark(tile);
    let mut temporal = temporal.lock().expect("temporal model poisoned");
    if let Some(changed_at) = changed_at.filter(|_| watched_before) {
        temporal.record(tile, changed_at);
    }
    temporal.observe(at_unix);
}

/// A lane once one is ready, or `None` when `stop` fires first.
async fn acquire<L: LanePool>(lanes: &L, stop: &Stop) -> Option<Lane> {
    tokio::select! {
        // Stop wins a tie with a ready lane: nothing new goes out after it.
        biased;
        () = stop.stopped() => None,
        lane = lanes.acquire() => Some(lane),
    }
}

/// Ask `tile` with a HEAD over a freshly acquired lane, for a probe: it stores nothing and
/// feeds no activity model. A 429 holds the lane for its `Retry-After`. Returns as [`visit`]
/// does.
async fn head<L, F>(lanes: &L, fetcher: &F, tile: TileId, stop: &Stop) -> Option<(Outcome, Duration)>
where
    L: LanePool,
    F: Fetcher,
{
    let lane = acquire(lanes, stop).await?;
    let sent = Instant::now();
    let outcome = fetcher.head(tile, &lane).await;
    let latency = sent.elapsed();
    if let Outcome::Throttled { retry_after } = outcome {
        lanes.penalize(&lane, retry_after);
    }
    Some((outcome, latency))
}

/// Fetch one tile over a freshly acquired lane and store what it shows now. The store's
/// current validator is sent as the conditional-GET `If-None-Match`, and a 429 holds the lane
/// for its `Retry-After`. A painted tile is stored as a revision unless its bytes are the ones
/// already stored, which reports as `Unchanged`; a 404 for a tile the store holds is recorded
/// as the tile going away.
///
/// Returns the outcome and the request's latency, or `None` when `stop` fired before a lane
/// was ready, so nothing was sent.
#[allow(clippy::too_many_arguments)]
async fn visit<L, F, St>(
    lanes: &L,
    fetcher: &F,
    store: &St,
    temporal: &Mutex<TemporalModel>,
    answered: &Answered,
    tile: TileId,
    clock: Clock,
    stop: &Stop,
) -> Option<(Outcome, Duration)>
where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
{
    let lane = acquire(lanes, stop).await?;
    let known = store.etag_of(tile).await.unwrap_or(None);
    // Stop may have fired on another thread while the lane was granted or the validator read;
    // this is the last point before anything is sent.
    if stop.is_stopped() {
        return None;
    }
    let sent = Instant::now();
    let outcome = fetcher.fetch(tile, known, &lane).await;
    let latency = sent.elapsed();
    let at_unix = clock.now_unix();
    let outcome = match outcome {
        Outcome::Throttled { retry_after } => {
            lanes.penalize(&lane, retry_after);
            outcome
        }
        Outcome::Err(_) => outcome,
        Outcome::Unchanged => {
            note_answer(temporal, answered, tile, at_unix, None);
            outcome
        }
        Outcome::Painted { bytes, etag, modified_ms } => {
            match store.put(tile, &bytes, etag.clone(), modified_ms).await {
                Err(error) => Outcome::Err(format!("store {tile:?}: {error}")),
                Ok(false) => {
                    note_answer(temporal, answered, tile, at_unix, None);
                    Outcome::Unchanged
                }
                Ok(true) => {
                    // The server's change time when it gave one, else when we saw it; never
                    // later, which would move the model's watched clock ahead of the real one.
                    let changed_at = modified_ms.map_or(at_unix, |ms| (ms / 1_000).min(at_unix));
                    note_answer(temporal, answered, tile, at_unix, Some(changed_at));
                    Outcome::Painted { bytes, etag, modified_ms }
                }
            }
        }
        Outcome::Empty => match store.clear(tile).await {
            Err(error) => Outcome::Err(format!("store {tile:?}: {error}")),
            Ok(cleared) => {
                note_answer(temporal, answered, tile, at_unix, cleared.then_some(at_unix));
                outcome
            }
        },
    };
    Some((outcome, latency))
}

/// Count `outcome` under its counter, with its latency and any painted bytes.
fn tally(metrics: &Metrics, outcome: &Outcome, latency: Duration) {
    metrics.observe_latency(latency);
    metrics.incr(match outcome {
        Outcome::Painted { bytes, .. } => {
            metrics.add_bytes(bytes.len() as u64);
            PAINTED
        }
        Outcome::Unchanged => UNCHANGED,
        Outcome::Empty => EMPTY,
        Outcome::Throttled { .. } => THROTTLED,
        Outcome::Err(_) => ERRORS,
    });
}

/// Failed requests printed per [`ERROR_LOG_WINDOW`] at most, so an outage can't flood the log.
const LOGGED_ERRORS_PER_WINDOW: u32 = 10;
const ERROR_LOG_WINDOW: Duration = Duration::from_secs(10);

/// Prints each failed request with its cause, up to [`LOGGED_ERRORS_PER_WINDOW`] a window,
/// and how many it left out.
struct ErrorLog {
    window_start: Instant,
    logged: u32,
    skipped: u32,
}

impl ErrorLog {
    fn new() -> Self {
        Self { window_start: Instant::now(), logged: 0, skipped: 0 }
    }

    fn log(&mut self, tile: TileId, message: &str) {
        if self.window_start.elapsed() >= ERROR_LOG_WINDOW {
            if self.skipped > 0 {
                eprintln!("error: {} more not shown", self.skipped);
            }
            *self = Self::new();
        }
        if self.logged < LOGGED_ERRORS_PER_WINDOW {
            self.logged += 1;
            eprintln!("error: tile {}/{}: {message}", tile.x, tile.y);
        } else {
            self.skipped += 1;
        }
    }
}

/// Keep up to `pacing.concurrency` tiles in flight until `stop` fires. Whenever a slot frees
/// up, the [`Scheduler`] is asked for that many due tiles, and each outcome is fed back as it
/// lands so cadence adapts, and counted in `metrics`. With nothing due, the loop checks again
/// after `pacing.idle`. Every `pacing.checkpoint_every` it passes the scheduler to
/// `checkpoint`, even while every request is waiting. With `pacing.capture`, it fires `stop`
/// itself once each of those tiles has answered, at once if there are none.
///
/// Once stopped, tiles still waiting for a lane are dropped unsent and stay leased, so a
/// checkpoint saves them as due; requests already sent finish and are recorded. The final
/// checkpoint is the caller's. If the store fails for good ([`TileStore::check`]), the run
/// ends at once with that error, since nothing fetched after it would be kept. Wall-clock
/// time for the activity model advances from `epoch_unix` by the real time elapsed since the
/// loop began.
#[allow(clippy::too_many_arguments)]
pub async fn run<L, F, St, C>(
    lanes: &L,
    fetcher: &F,
    store: &St,
    scheduler: &mut C,
    temporal: &Mutex<TemporalModel>,
    metrics: &Metrics,
    pacing: Pacing<'_>,
    epoch_unix: u64,
    stop: &Stop,
    checkpoint: impl FnMut(&C),
) -> anyhow::Result<()>
where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
    C: Scheduler,
{
    let ask = Ask::Get { temporal, epoch_unix };
    drive(ask, lanes, fetcher, store, scheduler, metrics, pacing, stop, checkpoint).await
}

/// Pass 1 of a fresh start: ask every tile in `scheduler`'s working set with a HEAD, through
/// the same lanes and loop as [`run`], until each has answered or `stop` fires. It stores
/// nothing and checkpoints nothing. A painted tile is noted with its `Last-Modified`
/// ([`AdaptiveScheduler::probed`]) but stays unanswered, so the capture that follows
/// ([`AdaptiveScheduler::resume_capture`]) asks it, most recently changed first; an empty one
/// is recorded as answered, so that capture skips it. `store` is only checked, as in `run`.
pub async fn probe<L, F, St, A>(
    lanes: &L,
    fetcher: &F,
    store: &St,
    scheduler: &mut AdaptiveScheduler<A>,
    metrics: &Metrics,
    pacing: Pacing<'_>,
    stop: &Stop,
) -> anyhow::Result<()>
where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
    A: ActivityModel,
{
    let tiles = scheduler.tiles();
    let pacing = Pacing { capture: Some(&tiles), ..pacing };
    drive(Ask::Head, lanes, fetcher, store, &mut Probing(scheduler), metrics, pacing, stop, |_| {}).await
}

/// How [`drive`] asks each tile.
#[derive(Clone, Copy)]
enum Ask<'a> {
    /// [`visit`]: a conditional GET, stored, with the activity model's clock at `epoch_unix`.
    Get { temporal: &'a Mutex<TemporalModel>, epoch_unix: u64 },
    /// [`head`]: a probe.
    Head,
}

/// The scheduler during a [`probe`]: a painted tile is noted, not answered.
struct Probing<'a, A: ActivityModel>(&'a mut AdaptiveScheduler<A>);

impl<A: ActivityModel> Scheduler for Probing<'_, A> {
    fn next_due(&mut self, now: Instant, budget: usize) -> Vec<TileId> {
        self.0.next_due(now, budget)
    }

    fn record(&mut self, tile: TileId, outcome: &Outcome, at: Instant) {
        match outcome {
            Outcome::Painted { modified_ms, .. } => self.0.probed(tile, *modified_ms, at),
            _ => self.0.record(tile, outcome, at),
        }
    }
}

/// The loop behind [`run`] and [`probe`], asking each tile as `ask` says.
#[allow(clippy::too_many_arguments)]
async fn drive<L, F, St, C>(
    ask: Ask<'_>,
    lanes: &L,
    fetcher: &F,
    store: &St,
    scheduler: &mut C,
    metrics: &Metrics,
    pacing: Pacing<'_>,
    stop: &Stop,
    mut checkpoint: impl FnMut(&C),
) -> anyhow::Result<()>
where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
    C: Scheduler,
{
    let epoch_unix = match ask {
        Ask::Get { epoch_unix, .. } => epoch_unix,
        Ask::Head => 0,
    };
    let clock = Clock { started: Instant::now(), epoch_unix };
    let Pacing { idle, checkpoint_every, .. } = pacing;
    let concurrency = pacing.concurrency.max(1);
    let answered = &Answered::new();
    let mut waiting = pacing.capture.map(Waiting::new);
    let mut errors = ErrorLog::new();
    let mut in_flight = FuturesUnordered::new();
    let mut last_checkpoint = clock.started;
    loop {
        store.check()?;
        if waiting.as_ref().is_some_and(|waiting| waiting.left == 0) {
            stop.stop();
        }
        if last_checkpoint.elapsed() >= checkpoint_every {
            checkpoint(scheduler);
            last_checkpoint = Instant::now();
        }
        let next_checkpoint = tokio::time::Instant::from_std(last_checkpoint + checkpoint_every);
        let stopping = stop.is_stopped();
        if !stopping && in_flight.len() < concurrency {
            for tile in scheduler.next_due(Instant::now(), concurrency - in_flight.len()) {
                in_flight.push(async move {
                    let visited = match ask {
                        Ask::Get { temporal, .. } => {
                            visit(lanes, fetcher, store, temporal, answered, tile, clock, stop).await
                        }
                        Ask::Head => head(lanes, fetcher, tile, stop).await,
                    };
                    (tile, visited)
                });
            }
        }
        if in_flight.is_empty() {
            if stopping {
                return Ok(());
            }
            tokio::select! {
                () = tokio::time::sleep(idle) => {}
                () = stop.stopped() => {}
            }
            continue;
        }
        // Wake for the next finished request, after `idle` when a free slot may find new work,
        // for the next checkpoint, or on stop.
        let room = !stopping && in_flight.len() < concurrency;
        tokio::select! {
            Some((tile, visited)) = in_flight.next() => {
                let Some((outcome, latency)) = visited else {
                    // Stopped before it went out: end its lease, or a scheduler that runs on
                    // after a capture never offers it again. It was due, so it stays due.
                    scheduler.record(tile, &Outcome::Throttled { retry_after: Duration::ZERO }, Instant::now());
                    continue;
                };
                tally(metrics, &outcome, latency);
                if let Outcome::Err(message) = &outcome {
                    errors.log(tile, message);
                }
                scheduler.record(tile, &outcome, Instant::now());
                if let (Some(waiting), Outcome::Painted { .. } | Outcome::Unchanged | Outcome::Empty) =
                    (&mut waiting, &outcome)
                {
                    waiting.answer(tile);
                }
            }
            () = tokio::time::sleep(idle), if room => {}
            () = tokio::time::sleep_until(next_checkpoint) => {}
            () = stop.stopped(), if !stopping => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::net::Ipv4Addr;
    use std::sync::Arc;

    use axum::Router;
    use axum::extract::Path;
    use axum::http::{HeaderMap, StatusCode, header};
    use axum::response::IntoResponse;
    use axum::routing::get;
    use wpa_contracts::ETag;
    use wpa_fetch::HttpFetcher;
    use wpa_schedule::{AdaptiveScheduler, SchedulerConfig};

    /// Each run keeps one line, its latest checkpoint, so the file grows by run, not by
    /// checkpoint; a partial line a killed run left is dropped.
    #[test]
    fn checkpoints_keep_a_watched_span_per_run() {
        let store = tempfile::tempdir().unwrap();
        let path = store.path().join("watched.jsonl");
        append_watched_span(store.path(), 1_000, 2_000).unwrap();
        append_watched_span(store.path(), 100, 200).unwrap();
        append_watched_span(store.path(), 100, 300).unwrap();
        OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"{\"from_ms\":100")
            .unwrap();
        append_watched_span(store.path(), 400, 500).unwrap();
        append_watched_span(store.path(), 400, 600).unwrap();

        assert_eq!(
            fs::read_to_string(path).unwrap(),
            concat!(
                "{\"from_ms\":1000,\"to_ms\":2000}\n",
                "{\"from_ms\":100,\"to_ms\":300}\n",
                "{\"from_ms\":400,\"to_ms\":600}\n",
            ),
        );
    }

    const TAG: &str = r#""rev-1""#;

    /// A transparent tile but for one black pixel, the `n`th; each `n` makes a different tile.
    pub(crate) fn png(n: usize) -> Vec<u8> {
        const SIDE: u32 = 1000;
        let mut pixels = vec![0; (SIDE * SIDE / 8) as usize];
        pixels[n / 8] = 0x80 >> (n % 8);
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, SIDE, SIDE);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_depth(png::BitDepth::One);
        encoder.set_palette(vec![0; 6]);
        encoder.set_trns(vec![0, 255]);
        encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
        png
    }

    /// Tile 1/1 is painted (and revalidates to 304 with its ETag); every other tile is 404.
    async fn tile(Path((x, y)): Path<(u16, String)>, headers: HeaderMap) -> impl IntoResponse {
        match (x, y.as_str()) {
            (1, "1.png") if headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == TAG) => {
                StatusCode::NOT_MODIFIED.into_response()
            }
            (1, "1.png") => ([(header::ETAG, TAG)], png(1)).into_response(),
            _ => StatusCode::NOT_FOUND.into_response(),
        }
    }

    async fn mock() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(tile));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        base
    }

    /// End-to-end scheduler-driven loop: next_due -> lane -> fetch -> classify -> store, then the
    /// tiles come due again and the painted one revalidates to 304 with the ETag the store kept.
    #[tokio::test]
    async fn run_stores_painted_tiles_then_revalidates_them() {
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        // Cadence of tens of milliseconds, so each tile is polled several times in the run.
        let config = SchedulerConfig {
            min_interval: Duration::from_millis(10),
            max_interval: Duration::from_millis(50),
            refetch_404: Duration::from_millis(50),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let seeds = [TileId::new(1, 1), TileId::new(5, 5)];
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds);
        let metrics = Metrics::new();

        let stop = stop_after(Duration::from_millis(300));
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await
            .unwrap();

        let counters = metrics.snapshot().counters;
        let count = |name: &str| counters.get(name).copied().unwrap_or(0);
        assert_eq!(count(PAINTED), 1, "later polls of the painted tile send its ETag");
        assert!(count(UNCHANGED) >= 1, "the painted tile revalidated: {counters:?}");
        assert!(count(EMPTY) >= 2, "the empty tile was probed again: {counters:?}");
        assert_eq!(count(ERRORS), 0);
        assert_eq!(store.etag_of(TileId::new(1, 1)).await.unwrap(), Some(ETag(TAG.into())));
        assert_eq!(store.object_count(), 1);
        let activity = temporal.lock().unwrap().snapshot();
        assert!(activity.is_empty(), "a first sighting isn't a change: {activity:?}");
    }

    /// A capture run stops by itself once every tile has answered, painted or empty, and
    /// asks no tile twice when its cadence is longer than the capture.
    #[tokio::test]
    async fn a_capture_stops_once_every_tile_has_answered() {
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(60),
            max_interval: Duration::from_secs(3600),
            refetch_404: Duration::from_secs(3600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let seeds: Vec<TileId> = (0..3).flat_map(|y| (0..3).map(move |x| TileId::new(x, y))).collect();
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds.clone());
        let metrics = Metrics::new();
        let pacing = Pacing { capture: Some(&seeds), ..PACING };

        let stop = Stop::new();
        let ran = run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, pacing, EPOCH, &stop, |_| {});
        tokio::time::timeout(Duration::from_secs(10), ran).await.expect("the capture ends").unwrap();

        assert!(stop.is_stopped());
        let counters = metrics.snapshot().counters;
        let count = |name: &str| counters.get(name).copied().unwrap_or(0);
        assert_eq!((count(PAINTED), count(EMPTY)), (1, 8), "{counters:?}");
    }

    /// A resumed capture ends once the tiles it lacks have answered, not when as many other
    /// tiles have: the tiles it already has come due again while it waits.
    #[tokio::test]
    async fn a_resumed_capture_waits_for_the_tiles_it_lacks() {
        let (held, lacking) = (TileId::new(1, 1), TileId::new(2, 2));
        // The lacking tile fails until released; every other tile is empty.
        let failing = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let answer = failing.clone();
        let tile = move |Path((x, y)): Path<(u16, String)>| {
            let failing = (x, y.as_str()) == (2, "2.png") && answer.load(Ordering::Relaxed);
            async move { if failing { StatusCode::INTERNAL_SERVER_ERROR } else { StatusCode::NOT_FOUND } }
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(tile));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher = HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_millis(10),
            max_interval: Duration::from_millis(30),
            refetch_404: Duration::from_millis(30),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, [held, lacking]);
        let (began, now) = (EPOCH * 1000, Instant::now());
        scheduler.record(held, &Outcome::Empty, now);
        let pending = scheduler.resume_capture(began, now, None);
        assert_eq!(pending, [lacking]);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            failing.store(false, Ordering::Relaxed);
        });

        let pacing = Pacing { capture: Some(&pending), ..PACING };
        let (metrics, stop) = (Metrics::new(), Stop::new());
        let ran = run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, pacing, EPOCH, &stop, |_| {});
        tokio::time::timeout(Duration::from_secs(10), ran).await.expect("the capture ends").unwrap();

        assert_eq!(scheduler.unanswered_since(began), 0);
    }

    /// A request still waiting for a lane when the run stops, as when a capture ends, goes
    /// back to the scheduler due, so the run after it asks the tile.
    #[tokio::test]
    async fn a_request_stopped_before_a_lane_stays_due() {
        /// One lane, then none: every later request waits until stopped.
        struct OneLane(std::sync::atomic::AtomicBool);
        impl LanePool for OneLane {
            async fn acquire(&self) -> Lane {
                if self.0.swap(true, Ordering::Relaxed) {
                    std::future::pending::<()>().await;
                }
                Lane { source: IpAddr::V4(Ipv4Addr::LOCALHOST) }
            }
            fn penalize(&self, _: &Lane, _: Duration) {}
        }
        let lanes = OneLane(false.into());
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(5),
            max_interval: Duration::from_secs(3600),
            refetch_404: Duration::from_secs(3600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let tiles = [TileId::new(1, 1), TileId::new(2, 2)];
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, tiles);

        let (metrics, stop) = (Metrics::new(), stop_after(Duration::from_millis(200)));
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await
            .unwrap();

        assert_eq!(scheduler.next_due(Instant::now(), 10).len(), 1, "the tile that never went out");
    }

    /// A shard with no tiles in its region has nothing to probe, and its probe ends at once.
    #[tokio::test]
    async fn a_probe_of_no_tiles_ends_at_once() {
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(5),
            max_interval: Duration::from_secs(3600),
            refetch_404: Duration::from_secs(3600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal), config, []);

        let (metrics, stop) = (Metrics::new(), Stop::new());
        let probed = probe(&lanes, &fetcher, &store, &mut scheduler, &metrics, PACING, &stop);
        tokio::time::timeout(Duration::from_secs(5), probed).await.expect("the probe ends").unwrap();
    }

    /// A change counts as activity only between two answers in the same run: not on a tile's
    /// first sighting, and not on its first answer after a restart, when the change could
    /// have happened at any time while the archiver was down.
    #[tokio::test]
    async fn only_changes_seen_within_a_run_count_as_activity() {
        let revision = Arc::new(AtomicUsize::new(0));
        let changing = move || {
            let n = revision.fetch_add(1, Ordering::Relaxed);
            async move { ([(header::ETAG, format!("\"rev-{n}\""))], png(n)).into_response() }
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(changing));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_millis(10),
            max_interval: Duration::from_millis(30),
            refetch_404: Duration::from_millis(30),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let mut scheduler =
            AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, [TileId::new(1, 1)]);
        let events = || temporal.lock().unwrap().snapshot().iter().map(|a| a.events).sum::<u64>();
        let painted = |metrics: &Metrics| metrics.snapshot().counters.get(PAINTED).copied().unwrap_or(0);

        // Long enough for several visits even on a slow disk; the counts below need at least
        // two in the first run and one in the second.
        let window = Duration::from_millis(500);
        let first = Metrics::new();
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &first, PACING, EPOCH, &stop_after(window), |_| {})
            .await
            .unwrap();
        assert!(painted(&first) >= 2, "polled several times: {}", painted(&first));
        assert_eq!(events(), painted(&first) - 1, "every change but the first sighting");

        let second = Metrics::new();
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &second, PACING, EPOCH, &stop_after(window), |_| {})
            .await
            .unwrap();
        assert!(painted(&second) >= 1, "polled again after the restart");
        let expected = painted(&first) - 1 + painted(&second) - 1;
        assert_eq!(events(), expected, "nor the first answer after the restart");
    }

    /// A store that has failed for good, as after a failed journal sync.
    struct FailedStore;

    impl TileStore for FailedStore {
        async fn etag_of(&self, _: TileId) -> anyhow::Result<Option<ETag>> {
            Ok(None)
        }
        async fn put(&self, _: TileId, _: &[u8], _: ETag, _: Option<u64>) -> anyhow::Result<bool> {
            Ok(true)
        }
        async fn clear(&self, _: TileId) -> anyhow::Result<bool> {
            Ok(false)
        }
        fn check(&self) -> anyhow::Result<()> {
            Err(anyhow::anyhow!("the revision journal failed"))
        }
    }

    /// Once the store can't keep revisions, the run ends with its error instead of polling on.
    #[tokio::test]
    async fn run_ends_with_the_store_failure() {
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_millis(10),
            max_interval: Duration::from_millis(50),
            refetch_404: Duration::from_millis(50),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let mut scheduler =
            AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, [TileId::new(1, 1)]);
        let stop = stop_after(Duration::from_secs(30));
        let start = Instant::now();

        let ended =
            run(&lanes, &fetcher, &FailedStore, &mut scheduler, &temporal, &Metrics::new(), PACING, EPOCH, &stop, |_| {})
                .await;

        let error = ended.expect_err("the run must fail");
        assert!(format!("{error:#}").contains("journal failed"), "{error:#}");
        assert!(start.elapsed() < Duration::from_secs(5), "ended promptly");
    }

    /// Checkpoints keep their cadence while every request waits out a long 429, when no
    /// completion would wake the loop.
    #[tokio::test]
    async fn checkpoints_keep_their_cadence_while_every_request_waits() {
        let throttle = || async {
            (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "60")]).into_response()
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(throttle));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(5),
            max_interval: Duration::from_secs(86_400),
            refetch_404: Duration::from_secs(600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let seeds = [TileId::new(1, 1), TileId::new(2, 2)];
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds);
        // As many slots as tiles: with every slot waiting, nothing else wakes the loop.
        let pacing = Pacing { concurrency: 2, checkpoint_every: Duration::from_millis(50), ..PACING };
        let mut checkpoints = 0;

        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &Metrics::new(), pacing, EPOCH, &stop_after(Duration::from_millis(400)), |_| {
            checkpoints += 1;
        })
        .await
        .unwrap();

        assert!(checkpoints >= 5, "only {checkpoints} checkpoints in 400 ms");
    }

    /// Stopping during a 429 penalty drops the tiles still waiting for the lane: the run ends
    /// promptly and sends nothing after the stop.
    #[tokio::test]
    async fn stop_does_not_wait_out_a_retry_after() {
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = requests.clone();
        let throttle = move || {
            counted.fetch_add(1, Ordering::Relaxed);
            async { (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "60")]).into_response() }
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(throttle));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(5),
            max_interval: Duration::from_secs(86_400),
            refetch_404: Duration::from_secs(600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let mut scheduler =
            AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, [TileId::new(1, 1)]);
        let metrics = Metrics::new();
        let stop = stop_after(Duration::from_millis(200));
        let start = Instant::now();

        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await
            .unwrap();

        assert!(start.elapsed() < Duration::from_secs(5), "took {:?}", start.elapsed());
        assert_eq!(requests.load(Ordering::Relaxed), 1, "only the request before the penalty");
    }

    /// A restart from the last checkpoint resumes each tile's cadence: tiles polled before the
    /// save are not due again after it, where a fresh scheduler would poll them all at once.
    #[tokio::test]
    async fn restart_resumes_from_the_last_checkpoint() {
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher =
            HttpFetcher::new(mock().await, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(5),
            max_interval: Duration::from_secs(86_400),
            refetch_404: Duration::from_secs(600),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let seeds = [TileId::new(1, 1), TileId::new(5, 5)];
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config.clone(), seeds);
        let first = Metrics::new();
        let mut last_export = None;
        // Checkpoint on every turn, so the last one runs after every request has landed.
        let pacing = Pacing { checkpoint_every: Duration::ZERO, ..PACING };
        let stop = stop_after(Duration::from_millis(200));
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &first, pacing, EPOCH, &stop, |s| {
            last_export = Some(s.export(Instant::now()));
        })
        .await
            .unwrap();

        let path = dir.path().join("learned.bin");
        let model = temporal.lock().unwrap().clone();
        Learned { scheduler: last_export.unwrap(), temporal: model }.save(&path).unwrap();
        let Learned { scheduler: state, temporal: model } = Learned::load(&path).unwrap().unwrap();
        let temporal = Arc::new(Mutex::new(model));
        let mut restored =
            AdaptiveScheduler::restore(TemporalPrior(temporal.clone()), config, state, seeds, None);
        let second = Metrics::new();
        let stop = stop_after(Duration::from_millis(200));
        run(&lanes, &fetcher, &store, &mut restored, &temporal, &second, PACING, EPOCH, &stop, |_| {})
            .await
            .unwrap();

        let counters = first.snapshot().counters;
        assert_eq!((counters.get(PAINTED), counters.get(EMPTY)), (Some(&1), Some(&1)));
        assert_eq!(second.snapshot().counters, Default::default(), "nothing was due again");
    }

    /// Every tile is painted once and revalidates to 304 from then on.
    async fn unchanging(headers: HeaderMap) -> impl IntoResponse {
        match headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == TAG) {
            true => StatusCode::NOT_MODIFIED.into_response(),
            false => ([(header::ETAG, TAG)], png(1)).into_response(),
        }
    }

    /// Unchanging tiles get only the polls their own cadence asks for, however much more the
    /// lanes would allow: the archiver never fills spare capacity with extra polls.
    #[tokio::test]
    async fn the_archiver_polls_at_the_tiles_own_cadence_not_the_lane_rate() {
        const RUN_FOR: Duration = Duration::from_secs(1);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(unchanging));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], RATE);
        let fetcher = HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = BlobStore::open(dir.path()).unwrap();
        let temporal = Arc::new(Mutex::new(TemporalModel::new()));
        let config = SchedulerConfig {
            min_interval: Duration::from_millis(10),
            max_interval: Duration::from_secs(60),
            refetch_404: Duration::from_secs(60),
            explore_fraction: 0.0,
            frontier_share: 0.25,
            epoch_ms: EPOCH * 1000,
        };
        let seeds: Vec<TileId> = (0..4).map(|x| TileId::new(x, 0)).collect();

        // What the cadence asks for: each tile painted once, then polled exactly when due.
        let mut alone = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config.clone(), []);
        let t0 = Instant::now();
        let painted = Outcome::Painted { bytes: png(1), etag: ETag(TAG.into()), modified_ms: None };
        let mut asked = 0;
        for &tile in &seeds {
            alone.record(tile, &painted, t0);
            asked += 1;
            while let Some(due) = alone.due_at(tile).filter(|&due| due - t0 < RUN_FOR) {
                alone.record(tile, &Outcome::Unchanged, due);
                asked += 1;
            }
        }

        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds);
        let metrics = Metrics::new();
        let stop = stop_after(RUN_FOR);
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await
            .unwrap();
        let sent: u64 = metrics.snapshot().counters.values().sum();

        let ceiling = RATE * RUN_FOR.as_secs_f64();
        assert!(sent as f64 <= asked as f64 * 1.1, "{sent} requests, the cadence asks {asked}");
        assert!(sent as f64 >= asked as f64 * 0.5, "{sent} requests, the cadence asks {asked}");
        assert!((sent as f64) < ceiling / 5.0, "{sent} requests of the {ceiling} the lanes allow");
    }

    const EPOCH: u64 = 1_700_000_000;
    const RATE: f64 = 1_000.0;
    const PACING: Pacing = Pacing {
        concurrency: 4,
        idle: Duration::from_millis(5),
        checkpoint_every: Duration::from_secs(3600),
        capture: None,
    };

    /// A stop signal that fires after `delay`.
    fn stop_after(delay: Duration) -> Stop {
        let stop = Stop::new();
        let stopper = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            stopper.stop();
        });
        stop
    }
}
