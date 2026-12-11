//! The `wplace-archive` binary as a shard, against an in-process mock tile server: it
//! fetches its own shard's tiles and no others.

use std::collections::BTreeSet;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use tokio::process::Command;

type Requested = Arc<Mutex<BTreeSet<(u16, u16)>>>;

/// A tile server where every tile is empty, recording each tile asked for.
async fn mock() -> (String, Requested) {
    async fn tile(
        State(requested): State<Requested>,
        Path((x, y)): Path<(u16, String)>,
    ) -> StatusCode {
        let y = y.trim_end_matches(".png").parse().unwrap();
        requested.lock().unwrap().insert((x, y));
        StatusCode::NOT_FOUND
    }
    let requested = Requested::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route("/files/s0/tiles/{x}/{y}", get(tile))
        .with_state(requested.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, requested)
}

/// Capture `region` as shard `index` of `count`, and return the tiles it asked for.
async fn capture_as_shard(region: &str, count: u32, index: u32) -> BTreeSet<(u16, u16)> {
    let (base, requested) = mock().await;
    let store = tempfile::tempdir().unwrap();
    let config = store.path().join("archive.toml");
    let toml = format!(
        r#"
[source]
base_url = "{base}"
path_tmpl = "/files/s0/tiles/{{x}}/{{y}}.png"
region = {region}

[runtime]
fetch_concurrency = 8
stop_after = "capture"

[politeness]
global_max_rate = 1000
min_poll_interval = "1m"
max_poll_interval = "24h"
user_agent = "wpa-test"

[baseline]
refetch_404_every = "1h"

[storage]
path = "{}"

[shard]
count = {count}
"#,
        store.path().join("store").display(),
    );
    std::fs::write(&config, toml).unwrap();
    let run = Command::new(env!("CARGO_BIN_EXE_wplace-archive"))
        .arg(&config)
        .env("WPA_SHARD_INDEX", index.to_string())
        .env_remove("WPA_EGRESS_PREFIX")
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(Duration::from_secs(60), run)
        .await
        .expect("the capture ends")
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    std::mem::take(&mut requested.lock().unwrap())
}

fn tiles(x: [u16; 2], y: [u16; 2]) -> BTreeSet<(u16, u16)> {
    (x[0]..=x[1]).flat_map(|x| (y[0]..=y[1]).map(move |y| (x, y))).collect()
}

/// Two shards split the canvas at row 1024; 1024 shards give each level-6 page (64×64 tiles)
/// its own, and shard 1 is the second page along the top row.
#[tokio::test]
async fn a_shard_fetches_only_its_own_tiles_in_the_region() {
    let straddling_rows = "{ x = [0, 2], y = [1022, 1025] }";
    assert_eq!(capture_as_shard(straddling_rows, 2, 1).await, tiles([0, 2], [1024, 1025]));
    assert_eq!(capture_as_shard(straddling_rows, 2, 0).await, tiles([0, 2], [1022, 1023]));
    let straddling_pages = "{ x = [62, 65], y = [0, 1] }";
    assert_eq!(capture_as_shard(straddling_pages, 1024, 1).await, tiles([64, 65], [0, 1]));
}
