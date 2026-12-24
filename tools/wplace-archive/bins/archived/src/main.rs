//! **wplace-archive** — activity-aware incremental archiver.
//!
//! Loads a TOML config, builds the lane pool, HTTP fetcher, blob store and adaptive scheduler,
//! and resumes learned state from `storage.path` if saved before. A fresh store starts in two
//! passes: pass 1 asks every tile with a HEAD and stores nothing, then pass 2, a capture, GETs
//! only the painted tiles, most recently changed first, so the first keyframe is as close to
//! one moment as it can be. A restart redoes an unfinished pass 1 and finishes an unfinished
//! capture. Then it runs the archive loop until Ctrl-C, SIGTERM or `runtime.stop_after` (one
//! full capture, resumed if one was cut short, or a duration), printing throughput and
//! requests per captured change every 10 seconds and saving learned state every 5 minutes and
//! on exit. It notes in `storage.path/polled-until` every 10 seconds that requests are still
//! being answered, so a restart after a kill, whose learned state misses the polls since its
//! last save, re-polls only what came due once the killed run stopped polling. After the capture, each tile is
//! polled once per its expected gap between
//! changes, so the request rate follows the canvas's activity and stays below what the lanes
//! allow. With `[egress]`, requests go out over its
//! paced IPv6 lanes. Without it they go out as
//! one lane paced by `global_max_rate`: from a loopback `source.base_url`'s own address, or for
//! any other server, from whichever address the system routes from. `source.region` limits the
//! archive to a rectangle of tiles. With `[shard]`, it archives only the tiles its shard owns
//! (`wpa_pyramid::shard_of`, the index from `WPA_SHARD_INDEX`), within the region if one is
//! set, and sends from its shard's part of the egress prefix. At
//! every wall-clock hour the scheduler's prior reloads each tile's expected rates around that
//! hour from `storage.path/activity/` (`wpa-activity`), blended by the minute so they don't
//! step on the hour, and refitted from the journal daily; tiles
//! it doesn't know keep the longitude-band prior, spread over the tiles this run watches in
//! each band. It only captures: `wpa-encoder` encodes and uploads the timelapse. With
//! `storage.timelapse`, the archiver checks that timelapse's manifest every minute, on a thread
//! of its own, and once the encoder has moved on deletes the captures it consumed and the
//! journal lines the activity counts have consumed too ([`wpa_archive::free_encoded`]). With
//! `[museum]`, it asks Wplace Museum every 10 seconds which areas to watch or check
//! ([`wpa_archive::museum`]).
//!
//!   wplace-archive [config.toml]   (defaults to ./config.toml)

use std::collections::HashSet;
use std::net::{IpAddr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use humantime::{format_duration, format_rfc3339_seconds};
use url::{Host, Url};
use wpa_activity::{Activity, ActivityPrior, BandPrior, BandTiles, HOUR_SECS, HourlyRates};
use wpa_archive::museum::{Guided, Limits, ORDERS_FILE, Orders, POLL_EVERY, Steering, poll, saved_orders};
use wpa_archive::{
    EMPTY, ERRORS, FixedLanePool, Learned, PAINTED, Pacing, Stop, THROTTLED, UNCHANGED,
    append_watched_span, encoded_offset, free_encoded, probe, run, write_atomically,
};
use wpa_config::{Config, Egress, MUSEUM_TOKEN, Shard, Spread, StopAfter};
use wpa_contracts::{LanePool, TileId};
use wpa_fetch::HttpFetcher;
use wpa_lanes::{AddressPool, RoundRobinLanePool};
use wpa_metrics::{Metrics, Snapshot};
use wpa_pyramid::shard_of;
use wpa_schedule::{AdaptiveScheduler, SchedulerConfig, Watch};
use wpa_store::BlobStore;
use wpa_temporal::TemporalModel;

/// Share of each budget spent sampling the least-recently-polled tiles.
const EXPLORE_FRACTION: f64 = 0.2;
/// Share of picks guaranteed to the frontier (unseen and empty tiles) while active tiles are
/// due too: enough to re-probe ~4M empty tiles every 6 hours at ~194 req/s, while known paint
/// keeps three quarters during a wave of re-probes.
const FRONTIER_SHARE: f64 = 0.25;
/// Token-bucket burst per lane.
const LANE_BURST: u32 = 1;
/// How long the loop waits before asking again when no tile is due.
const IDLE: Duration = Duration::from_millis(200);
/// How often the live throughput line prints; matches the metrics window.
const REPORT_EVERY: Duration = Duration::from_secs(10);
/// How often learned state is saved while running; it is also saved on shutdown.
const CHECKPOINT_EVERY: Duration = Duration::from_secs(5 * 60);
/// Learned state's file name inside `storage.path`.
const LEARNED_FILE: &str = "learned.bin";
/// Inside `storage.path` while a capture is unfinished: when it began, in Unix milliseconds.
const CAPTURE_FILE: &str = "capture-started";
/// Inside `storage.path`: when the archiver was last seen polling, in Unix milliseconds.
const POLLED_UNTIL_FILE: &str = "polled-until";
/// How often the archiver checks whether the encoder has moved on, so it can free more.
const FREE_EVERY: Duration = Duration::from_secs(60);
/// Exit status after a second Ctrl-C: 128 + SIGINT.
const INTERRUPTED: i32 = 130;
/// Leave the shard pod ten seconds of its 120-second grace period if disk I/O stalls.
const SHUTDOWN_LIMIT: Duration = Duration::from_secs(110);

/// Per-tile hourly rates from the store's activity forecast, falling back to the band prior.
type Prior = ActivityPrior<BandPrior>;

/// Load each hour's per-tile activity rates into `rates` at every wall-clock hour boundary,
/// refitting the store's activity forecast when it is a day old. A failed reload keeps the
/// last rates and tries again next hour; if the activity files can't be opened, every tile
/// keeps the band prior.
async fn reload_activity(
    store: PathBuf,
    bands: BandTiles,
    fetches_per_sec: f64,
    rates: Arc<RwLock<HourlyRates>>,
) {
    let opened =
        tokio::task::spawn_blocking(move || Activity::open(&store, bands, fetches_per_sec)).await;
    let mut activity = match opened.expect("opening activity panicked") {
        Ok(activity) => activity,
        Err(error) => return eprintln!("activity model off: {error:#}"),
    };
    loop {
        let reload = tokio::task::spawn_blocking(move || {
            let loaded = activity.hourly(now_unix());
            (activity, loaded)
        });
        let loaded;
        (activity, loaded) = reload.await.expect("activity reload panicked");
        match loaded {
            Ok((hourly, refit)) => {
                if let Some(refit) = refit {
                    println!(
                        "activity: refit {} tiles from {} held-out changes: {} ({} tiles choose their own)",
                        refit.tiles, refit.held_out_changes, refit.winner, refit.own_choice,
                    );
                }
                *rates.write().expect("activity rates poisoned") = hourly;
            }
            Err(error) => eprintln!("activity reload failed: {error:#}"),
        }
        tokio::time::sleep(Duration::from_secs(HOUR_SECS - now_unix() % HOUR_SECS)).await;
    }
}

fn now_unix() -> u64 {
    now_ms() / 1000
}

fn now_ms() -> u64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock before 1970");
    u64::try_from(since_epoch.as_millis()).expect("Unix milliseconds fit in u64")
}

/// What steers the scheduler: the config file's watches, `own`, and with `[museum]` those asked
/// for on its admin page, starting from the ones an earlier run saved. Nothing about the Museum
/// keeps the archiver from starting; without its token it only goes unasked.
fn steering(config: &Config, own: Vec<Watch>) -> Steering {
    let shard = config.shard.map_or((0, 1), |shard| (shard.index, shard.count));
    let fastest = config.politeness.min_poll_interval;
    let Some(museum) = &config.museum else {
        return Steering::new(shard, Limits::new(fastest, 1, 1), own, Orders::default());
    };
    let saved = config.storage.path.join(ORDERS_FILE);
    let limits = Limits::new(fastest, museum.max_rate, museum.max_tiles);
    let steering = Steering::new(shard, limits, own, saved_orders(&saved));
    match std::env::var(MUSEUM_TOKEN) {
        Ok(token) if !token.trim().is_empty() => {
            tokio::spawn(poll(steering.link(), museum.url.clone(), token.trim().to_owned(), saved, POLL_EVERY));
        }
        _ => eprintln!("museum: not asked for watches: {MUSEUM_TOKEN} isn't set"),
    }
    steering
}

/// Save the checkpoint after its revisions are durable, then record its watched span.
fn save_checkpoint(
    store: &BlobStore,
    path: &Path,
    learned: &Learned,
    watched: Option<(u64, u64)>,
) -> anyhow::Result<()> {
    store.sync().context("syncing the revision journal")?;
    learned.save(path)?;
    if let Some((from_ms, to_ms)) = watched {
        append_watched_span(store.root(), from_ms, to_ms)?;
    }
    Ok(())
}

/// The `name` counter's total since start.
fn count(snapshot: &Snapshot, name: &str) -> u64 {
    snapshot.counters.get(name).copied().unwrap_or(0)
}

/// Outcome totals since start, e.g. `painted 4096, unchanged 0, empty 33792, errors 0`.
fn totals(snapshot: &Snapshot) -> String {
    let count = |name| count(snapshot, name);
    format!(
        "painted {}, unchanged {}, empty {}, throttled {}, errors {}",
        count(PAINTED),
        count(UNCHANGED),
        count(EMPTY),
        count(THROTTLED),
        count(ERRORS),
    )
}

/// At once and then every [`FREE_EVERY`], on a thread of its own so deleting never holds up
/// the capture loop, free what the timelapse in `timelapse` has encoded since the last free.
/// A failed free is retried at the next.
fn spawn_freeing(store: Arc<BlobStore>, timelapse: PathBuf) -> std::io::Result<()> {
    std::thread::Builder::new().name("free".to_owned()).spawn(move || {
        let mut freed = None;
        loop {
            match encoded_offset(&timelapse) {
                Ok(Some(encoded)) if freed != Some(encoded) => match free_encoded(&store, encoded) {
                    Ok(captures) => {
                        println!("freed {captures} captures encoded before journal byte {encoded}");
                        freed = Some(encoded);
                    }
                    Err(error) => eprintln!("freeing the encoded captures failed: {error:#}"),
                },
                Ok(_) => {}
                Err(error) => eprintln!("reading what the timelapse has encoded failed: {error:#}"),
            }
            std::thread::sleep(FREE_EVERY);
        }
    })?;
    Ok(())
}

/// When the last run was seen polling, from [`POLLED_UNTIL_FILE`]; `None` if it never noted it.
fn polled_until(store: &Path) -> Option<u64> {
    let text = std::fs::read_to_string(store.join(POLLED_UNTIL_FILE)).ok()?;
    text.trim().parse().ok()
}

/// When the store's unfinished capture began, in Unix milliseconds, from [`CAPTURE_FILE`]; a
/// new capture begins now and records that there. The file goes once the capture completes.
fn capture_began(store: &Path) -> anyhow::Result<u64> {
    let path = store.join(CAPTURE_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => text.trim().parse().with_context(|| format!("reading {}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let now = now_ms();
            write_atomically(&path, format!("{now}\n").as_bytes())?;
            Ok(now)
        }
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}

fn lane_spread(spread: Spread) -> wpa_lanes::Spread {
    match spread {
        Spread::Per64 => wpa_lanes::Spread::Per64,
        Spread::Flat => wpa_lanes::Spread::Flat,
    }
}

fn host(base_url: &str) -> anyhow::Result<Option<Host>> {
    let url = Url::parse(base_url).with_context(|| format!("invalid base url {base_url:?}"))?;
    Ok(url.host().map(|host| host.to_owned()))
}

/// The address one lane sends from without `[egress]`: a loopback `base_url`'s own address, so
/// requests to a local mock leave from loopback too, or otherwise the unspecified address,
/// which leaves the choice of source to the system's routing.
fn direct_source(base_url: &str) -> anyhow::Result<IpAddr> {
    Ok(match host(base_url)? {
        Some(Host::Ipv4(ip)) if ip.is_loopback() => ip.into(),
        Some(Host::Ipv6(ip)) if ip.is_loopback() => ip.into(),
        _ => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    })
}

/// Build the IPv6 lane pool from the egress config; its lanes pace themselves per address.
fn ipv6_lanes(egress: &Egress, global_max_rate: u64) -> anyhow::Result<RoundRobinLanePool> {
    let pool = AddressPool::derive(egress.prefix, egress.addresses, lane_spread(egress.spread))?;
    Ok(RoundRobinLanePool::new(
        pool,
        egress.per_lane_rate as f64,
        global_max_rate as f64,
        LANE_BURST,
    ))
}

fn main() -> anyhow::Result<()> {
    let runtime = tokio::runtime::Runtime::new()?;
    let result = runtime.block_on(run_archiver());
    // The final save is complete. An activity refit on the blocking pool can be abandoned.
    runtime.shutdown_background();
    result
}

/// Listen before opening the store: replaying a large journal can take time.
fn shutdown_signal() -> std::io::Result<Stop> {
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let stop = Stop::new();
    let signal_stop = stop.clone();
    tokio::spawn(async move {
        #[cfg(unix)]
        tokio::select! {
            _ = term.recv() => {}
            Ok(()) = tokio::signal::ctrl_c() => {}
        }
        #[cfg(not(unix))]
        if let Err(error) = tokio::signal::ctrl_c().await {
            return eprintln!("listening for Ctrl-C failed: {error}");
        }
        signal_stop.stop();
        eprintln!("stopping: finishing requests in flight; Ctrl-C again to quit without saving");
        tokio::select! {
            Ok(()) = tokio::signal::ctrl_c() => std::process::exit(INTERRUPTED),
            () = tokio::time::sleep(SHUTDOWN_LIMIT) => {
                eprintln!("shutdown timed out before the final save completed");
                std::process::exit(1);
            }
        }
    });
    Ok(stop)
}

async fn run_archiver() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| "config.toml".to_owned());
    let config = wpa_config::load(path.as_ref()).with_context(|| format!("loading {path}"))?;
    let global_max_rate = config.politeness.global_max_rate;
    match &config.egress {
        Some(egress) => {
            if let Some(Host::Ipv4(ip)) = host(&config.source.base_url)? {
                bail!(
                    "[egress] sends from IPv6 addresses, which can't reach {ip}: use an IPv6 \
                     source.base_url such as http://[::1]:8787, or remove [egress] for loopback mode"
                );
            }
            archive(&config, ipv6_lanes(egress, global_max_rate)?).await
        }
        None => {
            let source = direct_source(&config.source.base_url)?;
            archive(&config, FixedLanePool::new(vec![source], global_max_rate as f64)).await
        }
    }
}

/// Run the archive loop over `lanes` until it stops, then print what it saw. A fresh store
/// starts with a probe (pass 1) and a capture of the painted tiles (pass 2); an unfinished
/// capture, or `stop_after = "capture"`, starts with a capture. Then the adaptive loop runs,
/// unless only a capture was asked for.
async fn archive(config: &Config, lanes: impl LanePool) -> anyhow::Result<()> {
    let stop = shutdown_signal()?;
    let fetcher = HttpFetcher::new(
        config.source.base_url.clone(),
        config.source.path_tmpl.clone(),
        config.politeness.user_agent.clone(),
    )?;
    let store = BlobStore::open(&config.storage.path)
        .with_context(|| format!("opening store at {}", config.storage.path.display()))?;
    let store = Arc::new(store);
    let learned_path = config.storage.path.join(LEARNED_FILE);
    let learned = Learned::load(&learned_path)?;
    // Nothing learned yet: a fresh store, or one whose first probe never finished.
    let fresh = learned.is_none();

    // Seed the configured region, or the whole canvas, keeping only this shard's tiles; the
    // scheduler's 404 frontier cadence keeps empty ocean cheap.
    let mut seeds: Vec<TileId> = match config.source.region {
        Some(region) => region.tiles().collect(),
        None => TileId::all().collect(),
    };
    if let Some(Shard { count, index }) = config.shard {
        seeds.retain(|&tile| shard_of(tile, count) == index);
    }
    let bands = BandTiles::of(seeds.iter().copied());
    let rates = Arc::new(RwLock::new(HourlyRates::empty()));
    let budget = config.politeness.global_max_rate as f64;
    tokio::spawn(reload_activity(config.storage.path.clone(), bands.clone(), budget, rates.clone()));
    let prior = |temporal: &Arc<Mutex<TemporalModel>>| Prior {
        rates: rates.clone(),
        fallback: BandPrior { model: temporal.clone(), bands: bands.clone() },
    };
    let scheduler_config = SchedulerConfig {
        min_interval: config.politeness.min_poll_interval,
        max_interval: config.politeness.max_poll_interval,
        refetch_404: config.baseline.refetch_404_every,
        explore_fraction: EXPLORE_FRACTION,
        frontier_share: FRONTIER_SHARE,
        epoch_ms: now_ms(),
    };
    let (temporal, mut scheduler) = match learned {
        Some(Learned { scheduler: state, temporal }) => {
            let temporal = Arc::new(Mutex::new(temporal));
            let prior = prior(&temporal);
            let polled_until = polled_until(&config.storage.path);
            let scheduler = AdaptiveScheduler::restore(prior, scheduler_config, state, seeds, polled_until);
            println!("resumed from {}", learned_path.display());
            (temporal, scheduler)
        }
        None => {
            let temporal = Arc::new(Mutex::new(TemporalModel::new()));
            let prior = prior(&temporal);
            (temporal, AdaptiveScheduler::new(prior, scheduler_config, seeds))
        }
    };
    let mut watches = Vec::new();
    for watch in &config.watch {
        let unix = |time: SystemTime| time.duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs());
        let tiles: HashSet<TileId> = watch.region.tiles().filter(|&tile| scheduler.due_at(tile).is_some()).collect();
        println!(
            "watch{}: {} tiles every {}, {}until {}",
            watch.name.as_ref().map_or(String::new(), |name| format!(" {name:?}")),
            tiles.len(),
            format_duration(watch.every),
            watch.from.map_or(String::new(), |from| format!("from {} ", format_rfc3339_seconds(from))),
            format_rfc3339_seconds(watch.until),
        );
        let (from_unix, until_unix) = (watch.from.map_or(0, unix), unix(watch.until));
        watches.push(Watch { tiles, every: watch.every, from_unix, until_unix, sweep: None });
    }
    let mut steering = steering(config, watches);
    let fetcher = steering.comparing(fetcher);
    let only_capture = config.runtime.stop_after == Some(StopAfter::Capture);
    if let Some(timelapse) = &config.storage.timelapse {
        spawn_freeing(store.clone(), timelapse.clone())?;
    }
    let snapshot = |scheduler: &AdaptiveScheduler<Prior>| Learned {
        scheduler: scheduler.export(Instant::now()),
        temporal: temporal.lock().expect("temporal model poisoned").clone(),
    };

    if let Some(StopAfter::Elapsed(after)) = config.runtime.stop_after {
        let timer_stop = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(after).await;
            eprintln!("stopping: stop_after has passed; finishing requests in flight");
            timer_stop.stop();
        });
    }

    let sample = lanes.acquire().await;
    let until = match config.runtime.stop_after {
        Some(StopAfter::Capture) => "until a capture is complete".to_owned(),
        Some(StopAfter::Elapsed(after)) => format!("for {after:?}"),
        None => "until Ctrl-C".to_owned(),
    };
    println!(
        "wplace-archive: polling {} from {} and other lanes {until}{}",
        config.source.base_url,
        sample.source,
        config.shard.map_or(String::new(), |Shard { count, index }| {
            format!(", as shard {index} of {count}")
        }),
    );
    let metrics = Metrics::new();
    let reporter = metrics.clone();
    let polled_until_path = config.storage.path.join(POLLED_UNTIL_FILE);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(REPORT_EVERY);
        every.tick().await;
        // Answered requests and changes at the last line.
        let (mut answered_before, mut painted_before) = (0, 0);
        loop {
            every.tick().await;
            let now = reporter.snapshot();
            let painted = count(&now, PAINTED);
            let answered = painted + count(&now, UNCHANGED) + count(&now, EMPTY);
            // Only answers are polls: through an outage, the tiles coming due go unpolled.
            if answered > answered_before
                && let Err(error) = tokio::fs::write(&polled_until_path, now_ms().to_string()).await
            {
                eprintln!("noting that polling goes on failed: {error}");
            }
            let per_change = match painted - painted_before {
                0 => "–".to_owned(),
                changes => format!("{:.1}", (answered - answered_before) as f64 / changes as f64),
            };
            (answered_before, painted_before) = (answered, painted);
            println!(
                "{:.0} req/s, {per_change} req/change, {:.1} MB/s painted, p50 {:.1} ms, p99 {:.1} ms | {}",
                now.rps,
                now.bytes_per_s / 1e6,
                now.p50_ms,
                now.p99_ms,
                totals(&now),
            );
        }
    });

    let pacing = Pacing {
        concurrency: config.runtime.fetch_concurrency,
        idle: IDLE,
        checkpoint_every: CHECKPOINT_EVERY,
        capture: None,
    };
    let capture_path = config.storage.path.join(CAPTURE_FILE);

    // Pass 1 of a fresh start: a HEAD for every tile. It saves nothing until it is complete,
    // so one cut short runs again from the start.
    if fresh {
        write_atomically(&capture_path, format!("{}\n", now_ms()).as_bytes())?;
        println!("pass 1: asking {} tiles with HEAD which are painted", scheduler.working_set());
        probe(&lanes, &fetcher, &*store, &mut scheduler, &metrics, pacing, &stop.child()).await?;
        if stop.is_stopped() {
            println!("stopped in pass 1, which the next start runs again. {}", totals(&metrics.snapshot()));
            return Ok(());
        }
        snapshot(&scheduler).save(&learned_path)?;
    }

    // Watching starts with the first capture's GETs: pass 2 of a fresh start.
    let mut checkpoints = Checkpoints {
        store: store.clone(),
        path: learned_path.clone(),
        from_ms: now_ms(),
        after_gap: false,
        writing: None,
    };
    // A capture asks every tile that hasn't answered since it began, and ends once each has,
    // so one cut short resumes where it stopped instead of asking the whole canvas again.
    if fresh || only_capture || capture_path.exists() {
        let began = capture_began(&config.storage.path)?;
        let now = Instant::now();
        let hold_until = only_capture.then(|| now + config.politeness.max_poll_interval);
        let pending = scheduler.resume_capture(began, now, hold_until);
        if !pending.is_empty() {
            println!("capture: asking the {} tiles it lacks, latest change first", pending.len());
            let pacing = Pacing { capture: Some(&pending), ..pacing };
            let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
            let ran = run(&lanes, &fetcher, &*store, &mut guided, &temporal, &metrics, pacing, now_unix(), &stop.child(), |guided| {
                checkpoints.in_background(snapshot(guided.scheduler));
            })
            .await;
            ran?;
            checkpoints.save(&snapshot(&scheduler)).await?;
        }
        if scheduler.unanswered_since(began) == 0 {
            std::fs::remove_file(&capture_path)?;
            println!("capture complete: every tile has answered since it began");
        }
    }

    if !only_capture && !stop.is_stopped() {
        let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
        let ran = run(&lanes, &fetcher, &*store, &mut guided, &temporal, &metrics, pacing, now_unix(), &stop, |guided| {
            checkpoints.in_background(snapshot(guided.scheduler));
        })
        .await;
        ran?;
        checkpoints.save(&snapshot(&scheduler)).await?;
    }
    println!("stopped. {}", totals(&metrics.snapshot()));
    println!("saved learned state to {}", learned_path.display());
    Ok(())
}

/// Saves learned state and the current uninterrupted span of watching.
struct Checkpoints {
    store: Arc<BlobStore>,
    path: PathBuf,
    from_ms: u64,
    after_gap: bool,
    /// The checkpoint still writing, if any.
    writing: Option<tokio::task::JoinHandle<()>>,
}

impl Checkpoints {
    /// End the span at an answer, even when the checkpoint fires during a long backoff.
    /// Once a whole checkpoint interval passed without answers, resume in a new span.
    fn watched(&mut self, learned: &Learned, now: u64) -> Option<(u64, u64)> {
        let to = learned.scheduler.last_polls_ms().max().unwrap_or(0);
        if self.after_gap {
            // Only a new answer can start watching again.
            self.from_ms = learned.scheduler.last_polls_ms().filter(|&at| at > self.from_ms).min()?;
            self.after_gap = false;
        }
        let from = self.from_ms;
        if now.saturating_sub(to.max(from)) >= CHECKPOINT_EVERY.as_millis() as u64 {
            self.from_ms = now;
            self.after_gap = true;
        }
        (to >= from).then_some((from, to))
    }

    /// Save `learned` on the blocking pool, off the capture loop, unless the last checkpoint
    /// is still writing. The revisions go to disk first, so a checkpoint never saves a cadence
    /// ahead of them; if they can't, the checkpoint is skipped and the run stops on the
    /// store's failure.
    fn in_background(&mut self, learned: Learned) {
        if self.writing.as_ref().is_some_and(|write| !write.is_finished()) {
            return;
        }
        let (store, path, watched) = (self.store.clone(), self.path.clone(), self.watched(&learned, now_ms()));
        self.writing = Some(tokio::task::spawn_blocking(move || {
            if let Err(error) = save_checkpoint(&store, &path, &learned, watched) {
                eprintln!("checkpoint failed: {error:#}");
            }
        }));
    }

    /// Save `learned` now, once the checkpoint still writing is done.
    async fn save(&mut self, learned: &Learned) -> anyhow::Result<()> {
        if let Some(write) = self.writing.take() {
            write.await?;
        }
        let watched = self.watched(learned, now_ms());
        save_checkpoint(&self.store, &self.path, learned, watched)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_archive::TemporalPrior;
    use wpa_contracts::{Outcome, Scheduler};

    #[test]
    fn checkpoints_stop_watched_time_at_the_last_answer() {
        let dir = tempfile::tempdir().unwrap();
        let epoch = 1_000;
        let mut checkpoints = Checkpoints {
            store: Arc::new(BlobStore::open(dir.path()).unwrap()),
            path: dir.path().join(LEARNED_FILE),
            from_ms: epoch,
            after_gap: false,
            writing: None,
        };
        let tile = TileId::new(1, 2);
        let config = SchedulerConfig {
            min_interval: Duration::from_secs(1),
            max_interval: Duration::from_secs(60),
            refetch_404: Duration::from_secs(60),
            explore_fraction: 0.0,
            frontier_share: FRONTIER_SHARE,
            epoch_ms: epoch,
        };
        let mut scheduler = AdaptiveScheduler::new(TemporalPrior(Arc::default()), config, [tile]);
        let start = scheduler.due_at(tile).unwrap();
        let watched = dir.path().join("watched.jsonl");
        let limited = Outcome::Throttled { retry_after: Duration::from_secs(86_400) };
        for (seconds, outcome) in [
            (1, &limited),
            (2, &Outcome::Empty),
            (302, &limited),
            (602, &limited),
            (603, &Outcome::Empty),
            (604, &Outcome::Unchanged),
        ] {
            let at = start + Duration::from_secs(seconds);
            scheduler.record(tile, outcome, at);
            let learned = Learned { scheduler: scheduler.export(at), temporal: TemporalModel::new() };
            let span = checkpoints.watched(&learned, epoch + seconds * 1000);
            save_checkpoint(&checkpoints.store, &checkpoints.path, &learned, span).unwrap();
            if seconds == 1 {
                assert!(!watched.exists());
            }
        }
        assert_eq!(
            std::fs::read_to_string(watched).unwrap(),
            "{\"from_ms\":1000,\"to_ms\":3000}\n{\"from_ms\":604000,\"to_ms\":605000}\n"
        );
    }
}
