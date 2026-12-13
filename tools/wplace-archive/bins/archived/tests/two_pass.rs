//! A fresh store's two-pass start, through the `wplace-archive` binary against the mock tile
//! server: pass 1 only HEADs, pass 2 GETs only the painted tiles, most recently changed first,
//! and a restart in the middle of pass 2 finishes it without asking any tile again.

use std::fs::{self, FileTimes};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use axum::extract::Request;
use axum::http::Method;
use axum::middleware::Next;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Notify;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const RUN_TIMEOUT: Duration = Duration::from_secs(60);

type Tile = (u16, u16);

/// Every request the mock answered, in order, and a gate that holds one GET until released.
#[derive(Default)]
struct Requests {
    log: Mutex<Vec<(Method, Tile)>>,
    /// Hold the GET with this number (from 1) until `release` is notified.
    hold_get: Option<usize>,
    held: Notify,
    release: Notify,
}

/// The mock serving `root`, recording each request into `requests`.
async fn mock(root: &Path, requests: Arc<Requests>) -> String {
    let record = move |request: Request, next: Next| {
        let requests = requests.clone();
        async move {
            let path = request.uri().path().trim_start_matches("/files/s0/tiles/");
            let (x, y) = path.trim_end_matches(".png").split_once('/').unwrap();
            let tile = (x.parse().unwrap(), y.parse().unwrap());
            let gets = {
                let mut log = requests.log.lock().unwrap();
                log.push((request.method().clone(), tile));
                log.iter().filter(|(method, _)| method == Method::GET).count()
            };
            if request.method() == Method::GET && requests.hold_get == Some(gets) {
                requests.held.notify_one();
                requests.release.notified().await;
            }
            next.run(request).await
        }
    };
    let router = wpa_mock::router(root.to_owned(), None, None, None)
        .layer(axum::middleware::from_fn(record));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    base
}

/// A transparent tile but for one black pixel, the `n`th; each `n` makes a different tile.
fn tile(n: usize) -> Vec<u8> {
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

/// A tile file last modified `age` ago, so the mock serves that as its `Last-Modified`.
fn paint(root: &Path, (x, y): Tile, age: Duration) {
    let dir = root.join(x.to_string());
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{y}.png"));
    fs::write(&path, tile(usize::from(x) * 2048 + usize::from(y))).unwrap();
    let modified = FileTimes::new().set_modified(SystemTime::now() - age);
    fs::File::open(&path).unwrap().set_times(modified).unwrap();
}

/// Start the archiver on `store` against `base`: one request at a time, one capture.
fn archiver(base: &str, store: &Path) -> Child {
    let config = store.with_extension("toml");
    let toml = format!(
        r#"
[source]
base_url = "{base}"
path_tmpl = "/files/s0/tiles/{{x}}/{{y}}.png"
region = {{ x = [0, 3], y = [0, 1] }}

[runtime]
fetch_concurrency = 1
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
"#,
        store.display(),
    );
    fs::write(&config, toml).unwrap();
    Command::new(env!("CARGO_BIN_EXE_wplace-archive"))
        .arg(&config)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

/// Wait for `child` to exit successfully.
async fn finished(child: Child) {
    let output = tokio::time::timeout(RUN_TIMEOUT, child.wait_with_output()).await.expect("the run ends").unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

/// Signal `child` and wait until it says it is stopping.
async fn interrupt(child: &mut Child, signal: &str) {
    let pid = child.id().unwrap().to_string();
    let sent = Command::new("kill").args([signal, &pid]).status().await.unwrap();
    assert!(sent.success());
    let mut lines = BufReader::new(child.stderr.as_mut().unwrap()).lines();
    while let Some(line) = lines.next_line().await.unwrap() {
        if line.starts_with("stopping") {
            return;
        }
    }
    panic!("the archiver exited without stopping");
}

fn gets(log: &[(Method, Tile)]) -> Vec<Tile> {
    log.iter().filter(|(method, _)| method == Method::GET).map(|&(_, tile)| tile).collect()
}

#[tokio::test]
async fn a_fresh_store_probes_with_head_then_gets_painted_tiles_latest_first() {
    check_interrupted_capture("-INT").await;
}

#[tokio::test]
async fn sigterm_finishes_the_request_and_checkpoints_it() {
    check_interrupted_capture("-TERM").await;
}

async fn check_interrupted_capture(signal: &str) {
    let (root, dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let store = dir.path().join("store");
    // Four of the region's eight tiles are painted, each last changed on a different day.
    for (tile, days) in [((0, 0), 4), ((1, 0), 1), ((2, 1), 3), ((3, 1), 2)] {
        paint(root.path(), tile, DAY * days);
    }
    let latest_first = [(1, 0), (3, 1), (2, 1), (0, 0)];

    // The first run is stopped while the second GET of pass 2 is in flight.
    let first = Arc::new(Requests { hold_get: Some(2), ..Requests::default() });
    let mut run = archiver(&mock(root.path(), first.clone()).await, &store);
    tokio::time::timeout(RUN_TIMEOUT, first.held.notified()).await.expect("pass 2 begins");
    tokio::time::timeout(RUN_TIMEOUT, interrupt(&mut run, signal)).await.unwrap();
    first.release.notify_one();
    finished(run).await;

    let log = first.log.lock().unwrap().clone();
    let heads = log.iter().take_while(|(method, _)| method == Method::HEAD).count();
    let mut probed: Vec<_> = log[..heads].iter().map(|&(_, tile)| tile).collect();
    probed.sort();
    let region: Vec<_> = (0..4).flat_map(|x| (0..2).map(move |y| (x, y))).collect();
    assert_eq!(probed, region, "pass 1 asks every tile once, with HEAD");
    assert_eq!(log[heads..], [(Method::GET, (1, 0)), (Method::GET, (3, 1))], "{log:?}");

    // The restart finishes pass 2 with the tiles it lacked, asking nothing twice.
    let second = Arc::new(Requests::default());
    finished(archiver(&mock(root.path(), second.clone()).await, &store)).await;
    let log = second.log.lock().unwrap().clone();
    assert_eq!(gets(&log), latest_first[2..], "{log:?}");
    assert_eq!(log.len(), 2, "no HEAD after pass 1: {log:?}");
    assert!(!store.join("capture-started").exists(), "the capture is complete");
}
