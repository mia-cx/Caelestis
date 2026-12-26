//! Record Wplace's leaderboards until stopped.
//!
//!   wpa-leaderboards <leaderboards.toml>

use std::net::Ipv6Addr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use wpa_config::Leaderboards;
use wpa_contracts::{Lane, LanePool};
use wpa_fetch::ApiFetcher;
use wpa_lanes::{AddressPool, RoundRobinLanePool, Spread};
use wpa_leaderboards::Recorder;
use wpa_leaderboards::alliance_log::AllianceLog;
use wpa_leaderboards::alliances::Alliances;
use wpa_leaderboards::board::RegionId;
use wpa_leaderboards::clock::Clock;
use wpa_leaderboards::log::Log;

/// Of the addresses, how many send only the worldwide rounds: 16 requests in 2 seconds, with
/// one address to spare when the other is blocked.
const WORLDWIDE_ADDRESSES: usize = 2;
/// How often the status line prints; matches the metrics window.
const REPORT_EVERY: Duration = Duration::from_secs(10);

/// A pool both schedules may share, when there is only one address.
struct Lanes(Arc<RoundRobinLanePool>);

impl LanePool for Lanes {
    async fn acquire(&self) -> Lane {
        self.0.acquire().await
    }

    fn penalize(&self, lane: &Lane, wait: Duration) {
        self.0.penalize(lane, wait);
    }
}

/// Pace `pool` at `rate` requests per second for each of its addresses.
fn paced(pool: AddressPool, rate: f64) -> Arc<RoundRobinLanePool> {
    let together = rate * pool.addresses().len() as f64;
    Arc::new(RoundRobinLanePool::new(pool, rate, together, 1))
}

struct AllLanes {
    worldwide: Lanes,
    regions: Lanes,
    /// The region lanes' requests per second.
    regions_rate: f64,
    alliances: Option<Lanes>,
}

fn lanes(config: &Leaderboards) -> anyhow::Result<AllLanes> {
    let rate = config.per_address_rate;
    let Some(egress) = &config.egress else {
        let shared = paced(AddressPool::single(Ipv6Addr::UNSPECIFIED), rate);
        let alliances = config.alliances.as_ref().map(|_| Lanes(shared.clone()));
        return Ok(AllLanes { worldwide: Lanes(shared.clone()), regions: Lanes(shared), regions_rate: rate, alliances });
    };
    let extra = config.alliances.as_ref().map_or(0, |alliances| alliances.addresses);
    let mut worldwide = AddressPool::derive(egress.prefix, egress.addresses + extra, Spread::Flat)?;
    let alliances = match &config.alliances {
        Some(alliances) => Some(Lanes(paced(worldwide.split_off(egress.addresses)?, alliances.per_address_rate))),
        None => None,
    };
    let regions = worldwide.split_off(WORLDWIDE_ADDRESSES)?;
    let regions_rate = rate * regions.addresses().len() as f64;
    Ok(AllLanes { worldwide: Lanes(paced(worldwide, rate)), regions: Lanes(paced(regions, rate)), regions_rate, alliances })
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [path] = args.as_slice() else {
        bail!("usage: wpa-leaderboards <leaderboards.toml>");
    };
    let path = Path::new(path);
    let config = wpa_config::load_leaderboards(path).with_context(|| format!("loading {}", path.display()))?;
    let AllLanes { worldwide, regions, regions_rate, alliances } = lanes(&config)?;
    let clock = Clock::default();
    let mut recorder = Recorder::new(
        ApiFetcher::new(&config.base_url, config.user_agent)?,
        worldwide,
        regions,
        regions_rate,
        config.watch.into_iter().flat_map(RegionId::within).collect(),
        config.stores,
        clock,
        Log::open(&config.path, clock.now())?,
    );
    if let Some(lanes) = alliances {
        let log = AllianceLog::open(&config.path, clock.now())?;
        recorder.alliances = Some(Alliances::new(lanes, config.path, log));
    }
    println!("wpa-leaderboards: {regions_rate} region requests/s, {} watched regions", recorder.watched.len());

    let report = async {
        loop {
            tokio::time::sleep(REPORT_EVERY).await;
            println!("{}", recorder.status());
        }
    };
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let result = tokio::select! {
        result = recorder.run() => result,
        () = report => Ok(()),
        _ = terminate.recv() => Ok(()),
        result = tokio::signal::ctrl_c() => Ok(result?),
    };
    // What a stop cuts off is still due at the next start.
    recorder.stop().await?;
    result
}
