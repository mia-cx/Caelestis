//! An [`AdaptiveScheduler`] that spends what a [`Governor`] makes available.

use std::sync::Arc;
use std::time::Instant;

use wpa_contracts::{Outcome, Scheduler, TileId};
use wpa_governor::Governor;
use wpa_schedule::{ActivityModel, AdaptiveScheduler};

/// Hands every outcome to the governor and keeps the scheduler's budget at the governor's
/// rate, so [`run`](crate::run) spends the available rate without knowing about either.
pub struct Governed<A: ActivityModel> {
    pub scheduler: AdaptiveScheduler<A>,
    pub governor: Arc<Governor>,
}

impl<A: ActivityModel> Scheduler for Governed<A> {
    fn next_due(&mut self, now: Instant, budget: usize) -> Vec<TileId> {
        self.scheduler.set_budget(Some(self.governor.rate()), now);
        self.scheduler.next_due(now, budget)
    }

    fn record(&mut self, tile: TileId, outcome: &Outcome, at: Instant) {
        self.governor.observe(outcome, at);
        self.scheduler.record(tile, outcome, at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::Mutex;
    use std::time::Duration;

    use axum::Router;
    use axum::http::{HeaderMap, StatusCode, header};
    use axum::response::IntoResponse;
    use axum::routing::get;
    use wpa_fetch::HttpFetcher;
    use wpa_metrics::Metrics;
    use wpa_schedule::SchedulerConfig;
    use wpa_store::BlobStore;
    use wpa_temporal::TemporalModel;

    use crate::{FixedLanePool, Pacing, Stop, TemporalPrior, run};

    const TAG: &str = r#""rev-1""#;
    const EPOCH: u64 = 1_700_000_000;
    const CEILING: f64 = 200.0;
    const RUN_FOR: Duration = Duration::from_secs(1);

    /// Every tile is painted once and revalidates to 304 from then on.
    async fn unchanging(headers: HeaderMap) -> impl IntoResponse {
        match headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == TAG) {
            true => StatusCode::NOT_MODIFIED.into_response(),
            false => ([(header::ETAG, TAG)], crate::tests::png(1)).into_response(),
        }
    }

    /// Requests sent in [`RUN_FOR`] against four unchanging tiles, with or without a governor.
    async fn requests_sent(governor: Option<Arc<Governor>>) -> u64 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/files/s0/tiles/{x}/{y}", get(unchanging));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        // The lanes allow far more than the ceiling, so only the scheduler holds requests back.
        let lanes = FixedLanePool::new(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], 1_000.0);
        let fetcher =
            HttpFetcher::new(base, "/files/s0/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();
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
        let seeds = (0..4).map(|x| TileId::new(x, 0));
        let scheduler = AdaptiveScheduler::new(TemporalPrior(temporal.clone()), config, seeds);
        let metrics = Metrics::new();
        let pacing = Pacing {
            concurrency: 4,
            idle: Duration::from_millis(1),
            checkpoint_every: Duration::from_secs(3600),
            capture: None,
        };
        let stop = Stop::new();
        let stopper = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(RUN_FOR).await;
            stopper.stop();
        });

        let ran = match governor {
            Some(governor) => {
                let mut governed = Governed { scheduler, governor };
                run(&lanes, &fetcher, &store, &mut governed, &temporal, &metrics, pacing, EPOCH, &stop, |_| {}).await
            }
            None => {
                let mut scheduler = scheduler;
                run(&lanes, &fetcher, &store, &mut scheduler, &temporal, &metrics, pacing, EPOCH, &stop, |_| {}).await
            }
        };
        ran.unwrap();
        metrics.snapshot().counters.values().sum()
    }

    /// Unchanging tiles back off to rare polls on their own; under a governor the archiver
    /// keeps spending about the rate it allows, and no more.
    #[tokio::test]
    async fn the_archiver_spends_the_governed_rate() {
        let alone = requests_sent(None).await;
        let governed = requests_sent(Some(Arc::new(Governor::new(CEILING, Instant::now())))).await;

        let allowed = CEILING * RUN_FOR.as_secs_f64();
        assert!(alone < 60, "{alone} requests without a budget");
        assert!(governed as f64 > allowed * 0.75, "{governed} of {allowed} requests");
        assert!(governed as f64 <= allowed * 1.1, "{governed} of {allowed} requests");
    }
}
