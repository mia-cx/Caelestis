//! **wplace-archive** orchestration — wire the crates into a running archiver.
//!
//! The canvas is polled like a variable-framerate video. [`run`] keeps a fixed number of requests
//! in flight, asking the [`Scheduler`] which tiles are due, fetching each over a [`LanePool`] lane,
//! storing changed tiles in a [`TileStore`] and feeding every outcome back to the scheduler and the
//! activity model. Every seeded tile starts due, so the first pass is the baseline keyframe.
//! What the scheduler and activity model learn is checkpointed as [`Learned`], so a restart
//! resumes each tile's cadence instead of polling the whole canvas again.
//!
//! The functions are generic over the `wpa-contracts` traits, so the binary runs them against the
//! real HTTP fetcher and IPv6 lanes while tests run them against a local mock over loopback.

use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter};
use std::net::IpAddr;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::Context;
use futures::stream::{FuturesUnordered, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use wpa_contracts::{Fetcher, Lane, LanePool, Outcome, Scheduler, TileId, TileStore};
use wpa_metrics::Metrics;
use wpa_ratelimit::RateLimiter;
use wpa_schedule::{ActivityModel, SchedulerState};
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
pub struct Stop(watch::Sender<bool>);

impl Stop {
    pub fn new() -> Self {
        Self(watch::channel(false).0)
    }

    /// Ask [`run`] to stop: it sends nothing new and lets requests already sent finish.
    pub fn stop(&self) {
        self.0.send_replace(true);
    }

    pub fn is_stopped(&self) -> bool {
        *self.0.borrow()
    }

    /// Resolves once [`stop`](Self::stop) has been called.
    pub async fn stopped(&self) {
        let mut stopped = self.0.subscribe();
        // The sender is `self`, so the channel can't close while this waits.
        let _ = stopped.wait_for(|stopped| *stopped).await;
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
        fs::rename(&temp, path).with_context(|| format!("replacing {}", path.display()))
    }
}

/// How the archive loop paces itself.
#[derive(Clone, Copy, Debug)]
pub struct Pacing {
    /// Requests kept in flight.
    pub concurrency: usize,
    /// How long to wait before asking again when no tile is due.
    pub idle: Duration,
    /// How often [`run`] hands the scheduler to its checkpoint callback.
    pub checkpoint_every: Duration,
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

/// Fetch one tile over a freshly acquired lane and store it when painted. The store's current
/// validator is sent as the conditional-GET `If-None-Match`, and a 429 holds the lane for its
/// `Retry-After`. Every answer counts as watched time for the activity model; only a painted
/// tile that replaces a stored revision counts as a change, since a first sighting says nothing
/// about when the paint appeared.
///
/// Returns the outcome and the request's latency, or `None` when `stop` fired while still
/// waiting for a lane, before anything was sent.
async fn visit<L, F, St>(
    lanes: &L,
    fetcher: &F,
    store: &St,
    temporal: &Mutex<TemporalModel>,
    tile: TileId,
    clock: Clock,
    stop: &Stop,
) -> Option<(Outcome, Duration)>
where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
{
    let lane = tokio::select! {
        lane = lanes.acquire() => lane,
        () = stop.stopped() => return None,
    };
    let sent = Instant::now();
    let known = store.etag_of(tile).await.unwrap_or(None);
    let replacing = known.is_some();
    let outcome = fetcher.fetch(tile, known, &lane).await;
    let latency = sent.elapsed();
    let at_unix = clock.now_unix();
    let outcome = match outcome {
        Outcome::Throttled { retry_after } => {
            lanes.penalize(&lane, retry_after);
            outcome
        }
        Outcome::Painted { bytes, etag } => match store.put(tile, &bytes, etag.clone()).await {
            Err(error) => Outcome::Err(format!("store {tile:?}: {error}")),
            Ok(()) => {
                let mut temporal = temporal.lock().expect("temporal model poisoned");
                match replacing {
                    true => temporal.record(tile, at_unix),
                    false => temporal.observe(at_unix),
                }
                Outcome::Painted { bytes, etag }
            }
        },
        Outcome::Unchanged | Outcome::Empty => {
            temporal.lock().expect("temporal model poisoned").observe(at_unix);
            outcome
        }
        Outcome::Err(_) => outcome,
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

/// Keep up to `pacing.concurrency` tiles in flight until `stop` fires. Whenever a slot frees
/// up, the [`Scheduler`] is asked for that many due tiles, and each outcome is fed back as it
/// lands so cadence adapts, and counted in `metrics`. With nothing due, the loop checks again
/// after `pacing.idle`. Every `pacing.checkpoint_every` it passes the scheduler to `checkpoint`.
///
/// Once stopped, tiles still waiting for a lane are dropped unsent and stay leased, so a
/// checkpoint saves them as due; requests already sent finish and are recorded. The final
/// checkpoint is the caller's. Wall-clock time for the activity model advances from
/// `epoch_unix` by the real time elapsed since the loop began.
#[allow(clippy::too_many_arguments)]
pub async fn run<L, F, St, C>(
    lanes: &L,
    fetcher: &F,
    store: &St,
    scheduler: &mut C,
    temporal: &Mutex<TemporalModel>,
    metrics: &Metrics,
    pacing: Pacing,
    epoch_unix: u64,
    stop: &Stop,
    mut checkpoint: impl FnMut(&C),
) where
    L: LanePool,
    F: Fetcher,
    St: TileStore,
    C: Scheduler,
{
    let clock = Clock { started: Instant::now(), epoch_unix };
    let Pacing { idle, checkpoint_every, .. } = pacing;
    let concurrency = pacing.concurrency.max(1);
    let mut in_flight = FuturesUnordered::new();
    let mut last_checkpoint = clock.started;
    loop {
        if last_checkpoint.elapsed() >= checkpoint_every {
            checkpoint(scheduler);
            last_checkpoint = Instant::now();
        }
        let stopping = stop.is_stopped();
        if !stopping && in_flight.len() < concurrency {
            for tile in scheduler.next_due(Instant::now(), concurrency - in_flight.len()) {
                in_flight.push(async move {
                    (tile, visit(lanes, fetcher, store, temporal, tile, clock, stop).await)
                });
            }
        }
        if in_flight.is_empty() {
            if stopping {
                break;
            }
            tokio::select! {
                () = tokio::time::sleep(idle) => {}
                () = stop.stopped() => {}
            }
            continue;
        }
        // Wake for the next finished request, after `idle` when a free slot may find new work,
        // or on stop.
        let room = !stopping && in_flight.len() < concurrency;
        tokio::select! {
            Some((tile, visited)) = in_flight.next() => {
                if let Some((outcome, latency)) = visited {
                    tally(metrics, &outcome, latency);
                    scheduler.record(tile, &outcome, Instant::now());
                }
            }
            () = tokio::time::sleep(idle), if room => {}
            () = stop.stopped(), if !stopping => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
    use wpa_store::BlobStore;

    const TAG: &str = r#""rev-1""#;
    const PNG: &[u8] = b"\x89PNG painted tile";

    /// Tile 1/1 is painted (and revalidates to 304 with its ETag); every other tile is 404.
    async fn tile(Path((x, y)): Path<(u16, String)>, headers: HeaderMap) -> impl IntoResponse {
        match (x, y.as_str()) {
            (1, "1.png") if headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == TAG) => {
                StatusCode::NOT_MODIFIED.into_response()
            }
            (1, "1.png") => ([(header::ETAG, TAG)], PNG).into_response(),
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
            epoch_unix: EPOCH,
        };
        let seeds = [TileId::new(1, 1), TileId::new(5, 5)];
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds);
        let metrics = Metrics::new();

        let stop = stop_after(Duration::from_millis(300));
        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await;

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
            epoch_unix: EPOCH,
        };
        let mut scheduler =
            AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, [TileId::new(1, 1)]);
        let metrics = Metrics::new();
        let stop = stop_after(Duration::from_millis(200));
        let start = Instant::now();

        run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, PACING, EPOCH, &stop, |_| {})
            .await;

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
            epoch_unix: EPOCH,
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
        .await;

        let path = dir.path().join("learned.bin");
        let model = temporal.lock().unwrap().clone();
        Learned { scheduler: last_export.unwrap(), temporal: model }.save(&path).unwrap();
        let Learned { scheduler: state, temporal: model } = Learned::load(&path).unwrap().unwrap();
        let temporal = Arc::new(Mutex::new(model));
        let mut restored =
            AdaptiveScheduler::restore(TemporalPrior(temporal.clone()), config, state, seeds);
        let second = Metrics::new();
        let stop = stop_after(Duration::from_millis(200));
        run(&lanes, &fetcher, &store, &mut restored, &temporal, &second, PACING, EPOCH, &stop, |_| {})
            .await;

        let counters = first.snapshot().counters;
        assert_eq!((counters.get(PAINTED), counters.get(EMPTY)), (Some(&1), Some(&1)));
        assert_eq!(second.snapshot().counters, Default::default(), "nothing was due again");
    }

    const EPOCH: u64 = 1_700_000_000;
    const RATE: f64 = 1_000.0;
    const PACING: Pacing = Pacing {
        concurrency: 4,
        idle: Duration::from_millis(5),
        checkpoint_every: Duration::from_secs(3600),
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
