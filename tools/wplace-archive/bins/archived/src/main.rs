//! **wplace-archive** — activity-aware incremental archiver.
//!
//! Loads a TOML config, builds the lane pool, HTTP fetcher, blob store and adaptive scheduler,
//! then runs the archive loop until Ctrl-C, printing throughput every 10 seconds. With
//! `[egress]`, requests go out over its paced IPv6 lanes; without it, they leave from a loopback
//! `source.base_url`'s own address, which only reaches a local mock.
//!
//!   wplace-archive [config.toml]   (defaults to ./config.toml)

use std::net::IpAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use url::{Host, Url};
use wpa_archive::{EMPTY, ERRORS, FixedLanePool, PAINTED, THROTTLED, TemporalPrior, UNCHANGED, run};
use wpa_config::{Config, Egress, Spread};
use wpa_contracts::{LanePool, TileId};
use wpa_fetch::HttpFetcher;
use wpa_lanes::{AddressPool, RoundRobinLanePool};
use wpa_metrics::{Metrics, Snapshot};
use wpa_schedule::{AdaptiveScheduler, SchedulerConfig};
use wpa_store::BlobStore;
use wpa_temporal::TemporalModel;

/// Cadence ceiling for a tile that never seems to change: poll it at least daily.
const MAX_POLL_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// Share of each budget spent sampling the least-recently-polled tiles.
const EXPLORE_FRACTION: f64 = 0.2;
/// Token-bucket burst per lane.
const LANE_BURST: u32 = 1;
/// How long the loop waits before asking again when no tile is due.
const IDLE: Duration = Duration::from_millis(200);
/// How often the live throughput line prints; matches the metrics window.
const REPORT_EVERY: Duration = Duration::from_secs(10);

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).expect("clock before 1970").as_secs()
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

fn lane_spread(spread: Spread) -> wpa_lanes::Spread {
    match spread {
        Spread::Per64 => wpa_lanes::Spread::Per64,
        Spread::Flat => wpa_lanes::Spread::Flat,
    }
}

/// The source's own address when `base_url` names a loopback IP, so requests to a local mock
/// can leave from loopback too.
fn loopback_source(base_url: &str) -> anyhow::Result<Option<IpAddr>> {
    let url = Url::parse(base_url).with_context(|| format!("invalid base url {base_url:?}"))?;
    Ok(match url.host() {
        Some(Host::Ipv4(ip)) if ip.is_loopback() => Some(ip.into()),
        Some(Host::Ipv6(ip)) if ip.is_loopback() => Some(ip.into()),
        _ => None,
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

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).unwrap_or_else(|| "config.toml".to_owned());
    let config = wpa_config::load(path.as_ref()).with_context(|| format!("loading {path}"))?;
    match &config.egress {
        Some(egress) => {
            let lanes = ipv6_lanes(egress, config.politeness.global_max_rate)?;
            archive(&config, lanes).await
        }
        None => {
            let source = loopback_source(&config.source.base_url)?.context(
                "without [egress], source.base_url must be a loopback IP like http://127.0.0.1:8787",
            )?;
            archive(&config, FixedLanePool::new(vec![source])).await
        }
    }
}

/// Run the archive loop over `lanes` until Ctrl-C, then print what it saw.
async fn archive(config: &Config, lanes: impl LanePool) -> anyhow::Result<()> {
    let fetcher = HttpFetcher::new(
        config.source.base_url.clone(),
        config.source.path_tmpl.clone(),
        config.politeness.user_agent.clone(),
    )?;
    let store = BlobStore::open(&config.storage.path)
        .with_context(|| format!("opening store at {}", config.storage.path.display()))?;
    let temporal = Arc::new(Mutex::new(TemporalModel::new()));

    let scheduler_config = SchedulerConfig {
        min_interval: config.politeness.min_poll_interval,
        max_interval: MAX_POLL_INTERVAL,
        refetch_404: config.baseline.refetch_404_every,
        explore_fraction: EXPLORE_FRACTION,
        epoch_unix: now_unix(),
    };
    // Seed the whole canvas; the scheduler's 404 frontier cadence keeps empty ocean cheap.
    let mut scheduler =
        AdaptiveScheduler::new(TemporalPrior(temporal.clone()), scheduler_config, TileId::all());

    let stop = Arc::new(AtomicBool::new(false));
    let signal_stop = stop.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            signal_stop.store(true, Ordering::Relaxed);
        }
    });

    let sample = lanes.acquire().await;
    println!(
        "wplace-archive: polling {} from {} and other lanes — Ctrl-C to stop",
        config.source.base_url, sample.source,
    );
    let metrics = Metrics::new();
    let reporter = metrics.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(REPORT_EVERY);
        every.tick().await;
        loop {
            every.tick().await;
            let now = reporter.snapshot();
            println!(
                "{:.0} req/s, {:.1} MB/s painted, p50 {:.1} ms, p99 {:.1} ms | {}",
                now.rps,
                now.bytes_per_s / 1e6,
                now.p50_ms,
                now.p99_ms,
                totals(&now),
            );
        }
    });

    let concurrency = config.runtime.fetch_concurrency;
    run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, concurrency, IDLE, now_unix(), &stop)
        .await;
    println!("stopped. {}", totals(&metrics.snapshot()));
    Ok(())
}
