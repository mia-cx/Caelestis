//! **wplace-archive** — activity-aware incremental archiver.
//!
//! Loads a TOML config, builds the lane pool, HTTP fetcher, blob store and adaptive scheduler,
//! and resumes learned state from `storage.path` if saved before. A fresh store starts in two
//! passes: pass 1 asks every tile with a HEAD and stores nothing, then pass 2, a capture, GETs
//! only the painted tiles, most recently changed first, so the first keyframe is as close to
//! one moment as it can be. A restart redoes an unfinished pass 1 and finishes an unfinished
//! capture. Then it runs the archive loop until Ctrl-C, or until `runtime.stop_after` (one
//! full capture, resumed if one was cut short, or a duration), printing throughput
//! every 10 seconds and saving learned state every 5 minutes and on exit. Except in a capture,
//! a [`Governor`] sets the fetch rate to spend, and the status line shows it and the limit
//! that binds it. With `[egress]`, requests go out over its paced IPv6 lanes. Without it they go out as
//! one lane paced by `global_max_rate`: from a loopback `source.base_url`'s own address, or for
//! any other server, from whichever address the system routes from. `source.region` limits the
//! archive to a rectangle of tiles. With `[shard]`, it archives only the tiles its shard owns
//! (`wpa_pyramid::shard_of`, the index from `WPA_SHARD_INDEX`), within the region if one is
//! set, sends from its shard's part of the egress prefix, and publishes as that shard. At
//! every wall-clock hour the scheduler's prior reloads each tile's expected rates around that
//! hour from `storage.path/activity/` (`wpa-activity`), blended by the minute so they don't
//! step on the hour, and refitted from the journal daily; tiles
//! it doesn't know keep the longitude-band prior, spread over the tiles this run watches in
//! each band. With `[publish]`, it also encodes the timelapse every `publish.encode_every`,
//! deleting the captures each encode consumed and the journal lines the activity counts have
//! consumed too, and uploads what changed every `publish.every`, on a thread of its own.
//!
//!   wplace-archive [config.toml]   (defaults to ./config.toml)

use std::net::{IpAddr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use url::{Host, Url};
use wpa_activity::{Activity, ActivityPrior, BandPrior, BandTiles, HOUR_SECS, HourlyRates};
use wpa_archive::{
    EMPTY, ERRORS, FixedLanePool, Governed, Learned, PAINTED, Pacing, Stop, THROTTLED, UNCHANGED,
    append_watched_span, probe, run,
};
use wpa_config::{Config, Egress, Shard, Spread, StopAfter};
use wpa_contracts::{LanePool, TileId};
use wpa_fetch::HttpFetcher;
use wpa_governor::Governor;
use wpa_lanes::{AddressPool, RoundRobinLanePool};
use wpa_metrics::{Metrics, Snapshot};
use wpa_publish::{Bucket, Publisher, Report};
use wpa_pyramid::shard_of;
use wpa_schedule::{AdaptiveScheduler, SchedulerConfig};
use wpa_store::BlobStore;
use wpa_temporal::TemporalModel;

/// Cadence ceiling for a tile that never seems to change: poll it at least daily.
const MAX_POLL_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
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
/// How often learned state is saved while running; it is also saved on Ctrl-C.
const CHECKPOINT_EVERY: Duration = Duration::from_secs(5 * 60);
/// Learned state's file name inside `storage.path`.
const LEARNED_FILE: &str = "learned.bin";
/// Inside `storage.path` while a capture is unfinished: when it began, in Unix milliseconds.
const CAPTURE_FILE: &str = "capture-started";
/// How long a capture holds back the tiles it already has, so it doesn't ask them again.
const CAPTURE_HOLD: Duration = MAX_POLL_INTERVAL;
/// Exit status after a second Ctrl-C: 128 + SIGINT.
const INTERRUPTED: i32 = 130;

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

/// Save the checkpoint after its revisions are durable, then record its watched span.
fn save_checkpoint(
    store: &BlobStore,
    path: &Path,
    learned: &Learned,
    from_ms: u64,
    to_ms: u64,
) -> anyhow::Result<()> {
    store.sync().context("syncing the revision journal")?;
    learned.save(path)?;
    append_watched_span(path.parent().expect("learned state is inside the store"), from_ms, to_ms)
}

/// Outcome totals since start, e.g. `painted 4096, unchanged 0, empty 33792, errors 0`.
fn totals(snapshot: &Snapshot) -> String {
    let count = |name| snapshot.counters.get(name).copied().unwrap_or(0);
    format!(
        "painted {}, unchanged {}, empty {}, throttled {}, errors {}",
        count(PAINTED),
        count(UNCHANGED),
        count(EMPTY),
        count(THROTTLED),
        count(ERRORS),
    )
}

/// Encode at once and then every `encode_every`, and upload at once and then every `every`,
/// on a thread of its own, so publishing never holds up the capture loop. Publishing at start
/// brings a missing or stale timelapse (pages, mip levels, trends) up to the journal without
/// waiting out `every`; with nothing new it encodes and uploads nothing. A failed encode or
/// upload is finished by the next one. Each upload prints what the cycle since the last one
/// did, and tells `governor` how many changes a second publishing can keep up with, so
/// capture never outruns it.
fn spawn_publisher(
    publisher: Publisher,
    encode_every: Duration,
    every: Duration,
    governor: Option<Arc<Governor>>,
) -> std::io::Result<()> {
    std::thread::Builder::new().name("publish".to_owned()).spawn(move || {
        let (mut report, mut upload_at) = (Report::default(), Instant::now());
        loop {
            if let Err(error) = publisher.encode(&mut report) {
                eprintln!("encode failed: {error:#}");
            }
            if Instant::now() >= upload_at {
                upload_at = Instant::now() + every;
                match publisher.upload(&mut report) {
                    Ok(()) => {
                        println!("{report}");
                        if let Some(governor) = &governor {
                            governor.set_pipeline_limit(report.sustainable_rate());
                        }
                        report = Report::default();
                    }
                    Err(error) => eprintln!("upload failed: {error:#}"),
                }
            }
            std::thread::sleep(encode_every);
        }
    })?;
    Ok(())
}

/// When the store's unfinished capture began, in Unix milliseconds, from [`CAPTURE_FILE`]; a
/// new capture begins now and records that there. The file goes once the capture completes.
fn capture_began(store: &Path) -> anyhow::Result<u64> {
    let path = store.join(CAPTURE_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => text.trim().parse().with_context(|| format!("reading {}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let now = now_ms();
            std::fs::write(&path, format!("{now}\n")).with_context(|| format!("writing {}", path.display()))?;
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

/// The configured request ceiling: `global_max_rate`, and with `[egress]` no more than every
/// lane at its own limit.
fn ceiling(config: &Config) -> f64 {
    let global = config.politeness.global_max_rate as f64;
    match &config.egress {
        Some(egress) => global.min(egress.per_lane_rate as f64 * egress.addresses as f64),
        None => global,
    }
}

fn main() -> anyhow::Result<()> {
    tokio::runtime::Runtime::new()?.block_on(run_archiver())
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
    let fetcher = HttpFetcher::new(
        config.source.base_url.clone(),
        config.source.path_tmpl.clone(),
        config.politeness.user_agent.clone(),
    )?;
    let store = BlobStore::open(&config.storage.path)
        .with_context(|| format!("opening store at {}", config.storage.path.display()))?;
    let store = Arc::new(store);
    let publisher = match &config.publish {
        Some(publish) => {
            let bucket = Bucket::from_env(publish)?;
            let mut publisher = Publisher::new(config.storage.path.clone(), publish.dir.clone(), bucket)?
                .freeing(store.clone());
            if let Some(shard) = config.shard {
                publisher = publisher.for_shard(shard.index);
            }
            Some((publisher, publish.encode_every, publish.every))
        }
        None => None,
    };
    let learned_path = config.storage.path.join(LEARNED_FILE);
    let learned = Learned::load(&learned_path)?;
    // Nothing learned yet: a fresh store, or one whose first probe never finished.
    let fresh = learned.is_none();

    let scheduler_config = SchedulerConfig {
        min_interval: config.politeness.min_poll_interval,
        // A floor above a day raises the ceiling with it, rather than inverting the bounds.
        max_interval: MAX_POLL_INTERVAL.max(config.politeness.min_poll_interval),
        refetch_404: config.baseline.refetch_404_every,
        explore_fraction: EXPLORE_FRACTION,
        frontier_share: FRONTIER_SHARE,
        epoch_ms: now_ms(),
    };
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
    let (temporal, mut scheduler) = match learned {
        Some(Learned { scheduler: state, temporal }) => {
            let temporal = Arc::new(Mutex::new(temporal));
            let prior = prior(&temporal);
            let scheduler = AdaptiveScheduler::restore(prior, scheduler_config, state, seeds);
            println!("resumed from {}", learned_path.display());
            (temporal, scheduler)
        }
        None => {
            let temporal = Arc::new(Mutex::new(TemporalModel::new()));
            let prior = prior(&temporal);
            (temporal, AdaptiveScheduler::new(prior, scheduler_config, seeds))
        }
    };
    let only_capture = config.runtime.stop_after == Some(StopAfter::Capture);
    // The adaptive loop spends what the governor allows. A capture asks each tile once, so it
    // spends nothing on asking known paint again, and needs none.
    let governor = (!only_capture).then(|| Arc::new(Governor::new(ceiling(config), Instant::now())));
    if let Some((publisher, encode_every, every)) = publisher {
        spawn_publisher(publisher, encode_every, every, governor.clone())?;
    }
    let snapshot = |scheduler: &AdaptiveScheduler<Prior>| Learned {
        scheduler: scheduler.export(Instant::now()),
        temporal: temporal.lock().expect("temporal model poisoned").clone(),
    };

    // The first Ctrl-C stops cleanly and saves; a second quits at once without saving.
    let stop = Stop::new();
    let signal_stop = stop.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_err() {
            return;
        }
        signal_stop.stop();
        eprintln!("stopping: finishing requests in flight; Ctrl-C again to quit without saving");
        if tokio::signal::ctrl_c().await.is_ok() {
            std::process::exit(INTERRUPTED);
        }
    });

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
    let reported_governor = governor.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(REPORT_EVERY);
        every.tick().await;
        loop {
            every.tick().await;
            let now = reporter.snapshot();
            let budget = reported_governor.as_ref().map_or(String::new(), |governor| {
                format!(" of {:.1} ({})", governor.rate(), governor.binding())
            });
            println!(
                "{:.0}{budget} req/s, {:.1} MB/s painted, p50 {:.1} ms, p99 {:.1} ms | {}",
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
        std::fs::write(&capture_path, format!("{}\n", now_ms()))
            .with_context(|| format!("writing {}", capture_path.display()))?;
        println!("pass 1: asking {} tiles with HEAD which are painted", scheduler.working_set());
        probe(&lanes, &fetcher, &*store, &mut scheduler, &metrics, pacing, &stop.child()).await?;
        if stop.is_stopped() {
            println!("stopped in pass 1, which the next start runs again. {}", totals(&metrics.snapshot()));
            return Ok(());
        }
        snapshot(&scheduler).save(&learned_path)?;
    }

    // Watching starts with the first capture's GETs: pass 2 of a fresh start.
    let mut checkpoints =
        Checkpoints { store: store.clone(), path: learned_path.clone(), from_ms: now_ms(), writing: None };
    // A capture asks every tile that hasn't answered since it began, and ends once each has,
    // so one cut short resumes where it stopped instead of asking the whole canvas again.
    if fresh || only_capture || capture_path.exists() {
        let began = capture_began(&config.storage.path)?;
        let now = Instant::now();
        let pending = scheduler.resume_capture(began, now, now + CAPTURE_HOLD);
        if pending > 0 {
            println!("capture: asking the {pending} tiles it lacks, latest change first");
            let pacing = Pacing { capture: Some(pending), ..pacing };
            let ran = run(&lanes, &fetcher, &*store, &mut scheduler, &temporal, &metrics, pacing, now_unix(), &stop.child(), |scheduler| {
                checkpoints.in_background(snapshot(scheduler));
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

    if let Some(governor) = governor.filter(|_| !stop.is_stopped()) {
        let mut governed = Governed { scheduler, governor };
        let ran = run(&lanes, &fetcher, &*store, &mut governed, &temporal, &metrics, pacing, now_unix(), &stop, |governed| {
            checkpoints.in_background(snapshot(&governed.scheduler));
        })
        .await;
        scheduler = governed.scheduler;
        ran?;
        checkpoints.save(&snapshot(&scheduler)).await?;
    }
    println!("stopped. {}", totals(&metrics.snapshot()));
    println!("saved learned state to {}", learned_path.display());
    Ok(())
}

/// Saves learned state with [`save_checkpoint`], from `from_ms`, when the run began watching.
struct Checkpoints {
    store: Arc<BlobStore>,
    path: PathBuf,
    from_ms: u64,
    /// The checkpoint still writing, if any.
    writing: Option<tokio::task::JoinHandle<()>>,
}

impl Checkpoints {
    /// Save `learned` on the blocking pool, off the capture loop, unless the last checkpoint
    /// is still writing. The revisions go to disk first, so a checkpoint never saves a cadence
    /// ahead of them; if they can't, the checkpoint is skipped and the run stops on the
    /// store's failure.
    fn in_background(&mut self, learned: Learned) {
        if self.writing.as_ref().is_some_and(|write| !write.is_finished()) {
            return;
        }
        let (store, path, from_ms, to_ms) = (self.store.clone(), self.path.clone(), self.from_ms, now_ms());
        self.writing = Some(tokio::task::spawn_blocking(move || {
            if let Err(error) = save_checkpoint(&store, &path, &learned, from_ms, to_ms) {
                eprintln!("checkpoint failed: {error:#}");
            }
        }));
    }

    /// Save `learned` now, once the checkpoint still writing is done.
    async fn save(&mut self, learned: &Learned) -> anyhow::Result<()> {
        if let Some(write) = self.writing.take() {
            write.await?;
        }
        save_checkpoint(&self.store, &self.path, learned, self.from_ms, now_ms())
    }
}
