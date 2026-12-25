//! The recorder against the mock server, on a clock set close to what each test is about.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::http::StatusCode;
use axum::routing::get;
use serde_json::Value;
use tempfile::TempDir;
use wpa_activity::CountStore;
use wpa_contracts::{Lane, LanePool};
use wpa_fetch::ApiFetcher;
use wpa_leaderboards::board::RegionId;
use wpa_leaderboards::clock::{Clock, HOUR, MINUTE, SECOND};
use wpa_leaderboards::log::Log;
use wpa_leaderboards::painted::Painted;
use wpa_leaderboards::{Recorder, THROTTLED};
use wpa_mock::Limit;

/// 2026-12-26T00:00:00Z.
const DAY: u64 = 1_798_243_200_000;
const FRIDAY: &str = "2026-12-25";
const SATURDAY: &str = "2026-12-26";

/// Loopback addresses taken in turn, without pacing. A held one is out for good.
#[derive(Clone, Default)]
struct Loopback {
    /// Lanes left to hand out before every later request waits forever; `None` for no end.
    left: Option<Arc<AtomicUsize>>,
    turn: Arc<Mutex<u8>>,
    held: Arc<Mutex<HashMap<IpAddr, Duration>>>,
}

impl LanePool for Loopback {
    async fn acquire(&self) -> Lane {
        if let Some(left) = &self.left
            && left.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |left| left.checked_sub(1)).is_err()
        {
            std::future::pending::<()>().await;
        }
        loop {
            let source = {
                let mut turn = self.turn.lock().unwrap();
                *turn = (*turn + 1) % 4;
                IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1 + *turn))
            };
            if !self.held.lock().unwrap().contains_key(&source) {
                return Lane { source };
            }
            tokio::task::yield_now().await;
        }
    }

    fn penalize(&self, lane: &Lane, wait: Duration) {
        self.held.lock().unwrap().insert(lane.source, wait);
    }
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = app.into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

fn mock(limit: Option<Limit>) -> Router {
    wpa_mock::router(PathBuf::new(), None, None, limit)
}

/// A recorder starting at `at` on its own clock, watching `watched`.
fn recorder(url: &str, dir: &Path, stores: &[PathBuf], watched: &[u32], at: u64) -> Recorder<Loopback> {
    let clock = Clock::starting_at(at);
    let watched = watched.iter().copied().map(RegionId).collect();
    let (fetcher, lanes) = (ApiFetcher::new(url, "test".into()).unwrap(), Loopback::default());
    let log = Log::open(dir, clock.now()).unwrap();
    Recorder::new(fetcher, lanes.clone(), lanes, 1_000.0, watched, stores.to_vec(), clock, log)
}

/// Run `recorder` until `done` holds for the records of `day`, then stop it as a signal would.
async fn run_until(recorder: &Recorder<Loopback>, dir: &Path, day: &str, done: impl Fn(&[Value]) -> bool) {
    let watch = async {
        while !done(&lines(dir, day)) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::select! {
        result = recorder.run() => result.unwrap(),
        () = watch => {}
        () = tokio::time::sleep(Duration::from_secs(30)) => panic!("{:#?}", lines(dir, day)),
    }
    recorder.stop().await.unwrap();
}

/// The day's records as any zstd reader sees them.
fn lines(dir: &Path, day: &str) -> Vec<Value> {
    let Ok(file) = fs::File::open(dir.join(format!("days/{day}.jsonl.zst"))) else { return Vec::new() };
    let text = std::io::read_to_string(zstd::Decoder::new(file).unwrap()).unwrap();
    text.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

/// How many sweeps of `name` the records hold.
fn sweeps(lines: &[Value], name: &str) -> usize {
    lines.iter().filter(|line| line["sweep"] == name).count()
}

/// Each gap's board, time and reason, sorted.
fn gaps(lines: &[Value]) -> Vec<(&str, u64, &str)> {
    let gap = |line: &'_ Value| line.get("error").is_some();
    let mut gaps: Vec<_> = lines.iter().filter(|line| gap(line)).map(|line| {
        (line["board"].as_str().unwrap(), line["at"].as_u64().unwrap(), line["error"].as_str().unwrap())
    }).collect();
    gaps.sort();
    gaps
}

/// The answered boards whose name starts with `prefix`, with how often each was recorded.
fn answered(lines: &[Value], prefix: &str) -> BTreeMap<String, usize> {
    let mut boards = BTreeMap::new();
    for line in lines.iter().filter(|line| line.get("rows").is_some()) {
        let board = line["board"].as_str().unwrap();
        if board.starts_with(prefix) {
            *boards.entry(board.to_owned()).or_default() += 1;
        }
    }
    boards
}

/// The regions with an answered players board.
fn regions(lines: &[Value]) -> BTreeSet<u32> {
    let id = |board: String| board.split('/').nth(2).unwrap().parse().unwrap();
    answered(lines, "region/players/").into_keys().map(id).collect()
}

/// An archiver's journal, one line per `(x, y, painted, seen)`.
fn write_journal(store: &Path, changes: &[(u32, u32, u64, u64)]) {
    fs::create_dir_all(store).unwrap();
    let mut file = fs::OpenOptions::new().create(true).append(true).open(store.join("revisions.jsonl")).unwrap();
    for (x, y, painted, seen) in changes {
        let tile = y * 2048 + x;
        writeln!(file, r#"{{"tile":{tile},"seen_ms":{seen},"modified_ms":{painted},"hash":null,"etag":null}}"#).unwrap();
    }
}

/// Proves the closing sweep records every region painted today and the watched ones, that nothing
/// is asked while the boards may show the other day, and that the new day's are recorded soon
/// after.
#[tokio::test(flavor = "multi_thread")]
async fn a_day_closes_before_the_reset_and_the_next_opens_right_after() {
    let dir = TempDir::new().unwrap();
    let store = dir.path().join("store");
    // Tile 466,34 is in region 4212 on wplace.live.
    write_journal(&store, &[
        (466, 34, DAY - 5 * HOUR, DAY - 5 * HOUR),
        (0, 0, DAY - 25 * HOUR, DAY - 6 * HOUR),
        (5, 3, DAY - 20 * MINUTE, DAY - 15 * MINUTE),
    ]);
    let url = serve(mock(None)).await;
    let recorder = recorder(&url, dir.path(), &[store], &[900], DAY - 5 * SECOND);
    run_until(&recorder, dir.path(), SATURDAY, |lines| sweeps(lines, "worldwide") + sweeps(lines, "hourly") == 2).await;

    let friday = lines(dir.path(), FRIDAY);
    assert_eq!(regions(&friday), BTreeSet::from([1, 900, 4212]));
    let last = friday.iter().filter(|line| line.get("rows").is_some()).map(|line| line["at"].as_u64().unwrap()).max();
    assert!(last.unwrap() < DAY - 2 * SECOND);
    assert_eq!(answered(&friday, "").len(), 16 + 3 * 2);

    let saturday = lines(dir.path(), SATURDAY);
    assert_eq!(answered(&saturday, "").len(), 16 + 2);
    for at in saturday.iter().map(|line| line["at"].as_u64().unwrap()) {
        assert!((DAY + 5 * SECOND..DAY + 7 * SECOND).contains(&at), "{}", at - DAY);
    }
}

/// Proves an answer that comes after the reset, which may show the new day, is a gap in the day
/// it was asked for, and holds up neither that day's end nor the next one's start.
#[tokio::test(flavor = "multi_thread")]
async fn an_answer_after_the_reset_is_a_gap_in_the_day_before() {
    let dir = TempDir::new().unwrap();
    // The first request to each of these boards answers 20 seconds late.
    let late = |path: &str| {
        let asked = Arc::new(AtomicBool::new(false));
        let answer = move || {
            let first = !asked.swap(true, Ordering::Relaxed);
            async move {
                if first {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                }
                "[]"
            }
        };
        Router::new().route(path, get(answer))
    };
    let app = late("/leaderboard/player/today")
        .merge(late("/leaderboard/region/players/900/today"))
        .merge(late("/leaderboard/region/players/1/today"));
    let url = serve(app.fallback_service(mock(None))).await;
    // Region 900 is watched; region 1 was painted.
    let store = dir.path().join("store");
    write_journal(&store, &[(5, 3, DAY - 20 * MINUTE, DAY - 15 * MINUTE)]);
    let recorder = recorder(&url, dir.path(), &[store], &[900], DAY - 4 * SECOND);
    run_until(&recorder, dir.path(), SATURDAY, |lines| sweeps(lines, "worldwide") + sweeps(lines, "hourly") == 2).await;

    let friday = lines(dir.path(), FRIDAY);
    let cutoff = DAY - 2 * SECOND;
    assert_eq!(gaps(&friday), [
        ("player/today", cutoff, "no answer in time"),
        ("region/players/1/today", cutoff, "no answer in time"),
        ("region/players/900/today", cutoff, "no answer in time"),
    ]);
    assert_eq!(answered(&friday, "").len(), 15 + 2);
    let saturday = lines(dir.path(), SATURDAY);
    assert_eq!((answered(&saturday, "").len(), gaps(&saturday)), (16 + 2, vec![]));
    assert!(saturday.iter().all(|line| line["at"].as_u64().unwrap() < DAY + 7 * SECOND));
}

/// Proves each worldwide board a round had no time to ask for is a gap of its own.
#[tokio::test(flavor = "multi_thread")]
async fn worldwide_boards_never_asked_before_the_reset_are_gaps() {
    let dir = TempDir::new().unwrap();
    let url = serve(mock(None)).await;
    let mut recorder = recorder(&url, dir.path(), &[], &[], DAY - 4 * SECOND);
    recorder.worldwide.left = Some(Arc::new(AtomicUsize::new(3)));
    run_until(&recorder, dir.path(), FRIDAY, |lines| !gaps(lines).is_empty()).await;

    let friday = lines(dir.path(), FRIDAY);
    let answered: BTreeSet<_> = answered(&friday, "").into_keys().collect();
    let missed: BTreeSet<_> = gaps(&friday).iter().map(|(board, ..)| (*board).to_owned()).collect();
    assert_eq!((answered.len(), missed.len(), gaps(&friday).len()), (3, 13, 13));
    assert!(answered.is_disjoint(&missed));
}

/// Proves a region painted again after its closing answer, too late to ask again, keeps that
/// answer and gets a gap that says so.
#[tokio::test(flavor = "multi_thread")]
async fn paint_after_the_closing_answer_is_a_gap() {
    let dir = TempDir::new().unwrap();
    let store = dir.path().join("store");
    write_journal(&store, &[(466, 34, DAY - HOUR, DAY - HOUR), (0, 0, DAY - HOUR, DAY - HOUR)]);
    let url = serve(mock(None)).await;
    let recorder = recorder(&url, dir.path(), std::slice::from_ref(&store), &[], DAY - 5 * SECOND);
    let painted = AtomicBool::new(false);
    run_until(&recorder, dir.path(), FRIDAY, |lines| {
        if sweeps(lines, "closing") == 1 && !painted.swap(true, Ordering::Relaxed) {
            write_journal(&store, &[(466, 34, DAY - 3 * SECOND, DAY - 3 * SECOND)]);
        }
        !gaps(lines).is_empty()
    }).await;

    let friday = lines(dir.path(), FRIDAY);
    let (cutoff, why) = (DAY - 2 * SECOND, "painted since its last answer");
    assert_eq!(gaps(&friday), [
        ("region/alliances/4212/today", cutoff, why),
        ("region/players/4212/today", cutoff, why),
    ]);
    assert_eq!(regions(&friday), BTreeSet::from([0, 4212]));
}

/// Proves answers received but not yet written when the recorder is stopped are written before
/// it ends. The one thread for blocking work is held until after the stop, so every write is
/// still waiting then.
#[test]
fn a_stop_waits_for_the_writes_under_way() {
    let runtime = tokio::runtime::Builder::new_multi_thread().max_blocking_threads(1).enable_all().build().unwrap();
    runtime.block_on(async {
        let dir = TempDir::new().unwrap();
        let url = serve(mock(None)).await;
        let recorder = recorder(&url, dir.path(), &[], &[], DAY + HOUR + MINUTE);
        let (release, held) = std::sync::mpsc::channel::<()>();
        let holder = tokio::task::spawn_blocking(move || held.recv());
        // The latency window is 10 seconds, so 16 answers are 1.6 a second.
        let received = async {
            while recorder.metrics.snapshot().rps < 1.6 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::select! {
            result = recorder.run() => result.unwrap(),
            () = received => {}
        }
        let release = async { release.send(()).unwrap() };
        let (stopped, ()) = tokio::join!(recorder.stop(), release);
        stopped.unwrap();
        holder.await.unwrap().unwrap();
        assert_eq!(answered(&lines(dir.path(), SATURDAY), "").len(), 16);
    });
}

/// Proves the program, told to stop while answers wait to be written, writes them all first.
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_signal_loses_no_answer_already_received() {
    let dir = TempDir::new().unwrap();
    // Boards so large that recording them takes far longer than receiving them.
    let board = format!("[{}]", vec![r#"{"id":1,"name":"a name of some length","pixelsPainted":7}"#; 20_000].join(","));
    let app = Router::new().route("/leaderboard/{*board}", get(move || async move { board }));
    let listener = tokio::net::TcpListener::bind("[::1]:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let config = dir.path().join("leaderboards.toml");
    let path = dir.path().display();
    fs::write(&config, format!("base_url = '{url}'\nuser_agent = 'test'\npath = '{path}'\nper_address_rate = 1000.0\n")).unwrap();
    let mut program =
        Command::new(env!("CARGO_BIN_EXE_wpa-leaderboards")).arg(&config).stdout(Stdio::null()).spawn().unwrap();

    // The first frame goes out after a few of the 16 answers, when the rest wait their turn.
    let days = dir.path().join("days");
    let files = || fs::read_dir(&days).map_or(Vec::new(), |days| days.map(|day| day.unwrap().path()).collect());
    tokio::time::timeout(Duration::from_secs(30), async {
        while files().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }).await.unwrap();
    assert!(Command::new("kill").arg(program.id().to_string()).status().unwrap().success());
    let status = tokio::task::spawn_blocking(move || program.wait().unwrap()).await.unwrap();

    assert!(status.success(), "{status}");
    let name = files()[0].file_name().unwrap().to_str().unwrap().replace(".jsonl.zst", "");
    assert_eq!(answered(&lines(dir.path(), &name), "").len(), 16);
}

/// Proves that after a crash mid-write a restart keeps every whole record, asks again only for
/// what was lost or painted since, and leaves a file any zstd reader accepts.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_after_a_torn_write_asks_only_for_what_is_missing() {
    let dir = TempDir::new().unwrap();
    let store = dir.path().join("store");
    let noon = DAY + 12 * HOUR;
    write_journal(&store, &[(0, 0, noon, noon), (4, 0, noon, noon)]);
    let stores = [store.clone()];
    let url = serve(mock(None)).await;
    let first = recorder(&url, dir.path(), &stores, &[], noon + MINUTE);
    run_until(&first, dir.path(), SATURDAY, |lines| sweeps(lines, "worldwide") + sweeps(lines, "hourly") == 2).await;
    drop(first);

    // The crash: a frame cut short after the whole ones.
    let day = dir.path().join(format!("days/{SATURDAY}.jsonl.zst"));
    let whole = fs::read(&day).unwrap();
    fs::OpenOptions::new().append(true).open(&day).unwrap().write_all(&whole[..whole.len() / 3]).unwrap();
    write_journal(&store, &[(4, 0, noon + 2 * MINUTE, noon + 2 * MINUTE)]);

    let second = recorder(&url, dir.path(), &stores, &[], noon + 3 * MINUTE);
    run_until(&second, dir.path(), SATURDAY, |lines| sweeps(lines, "hourly") == 2).await;
    let lines = lines(dir.path(), SATURDAY);
    assert!(answered(&lines, "").iter().all(|(board, &times)| times == if board.contains("/1/") { 2 } else { 1 }));
    assert_eq!(regions(&lines), BTreeSet::from([0, 1]));
    let torn = fs::read(dir.path().join(format!("days/{SATURDAY}.jsonl.zst.torn"))).unwrap();
    assert_eq!(torn, whole[..whole.len() / 3]);
}

/// Proves a 429 holds its address for at least a minute, costs no board its answer while
/// another address is free, and that each picture is stored once.
#[tokio::test(flavor = "multi_thread")]
async fn a_429_holds_its_address_and_the_board_goes_to_another() {
    let dir = TempDir::new().unwrap();
    let limit = Limit { rate: 0.001, burst: 8, ipv6_prefix: 128 };
    let url = serve(mock(Some(limit))).await;
    // One of the four addresses has spent its budget.
    let blocked = Lane { source: IpAddr::V4(Ipv4Addr::LOCALHOST) };
    let fetcher = ApiFetcher::new(&url, "test".into()).unwrap();
    for _ in 0..8 {
        fetcher.get("/leaderboard/player/today", &blocked).await;
    }
    let recorder = recorder(&url, dir.path(), &[], &[], DAY + HOUR + MINUTE);
    run_until(&recorder, dir.path(), SATURDAY, |lines| sweeps(lines, "worldwide") > 0).await;

    assert_eq!(answered(&lines(dir.path(), SATURDAY), "").len(), 16);
    let held = recorder.worldwide.held.lock().unwrap().clone();
    assert_eq!(held.keys().collect::<Vec<_>>(), [&blocked.source]);
    assert!(held[&blocked.source] >= Duration::from_secs(60));
    assert!(recorder.metrics.snapshot().counters[THROTTLED] > 0);
    let pictures = fs::File::open(dir.path().join("pictures.jsonl.zst")).unwrap();
    let pictures = std::io::read_to_string(zstd::Decoder::new(pictures).unwrap()).unwrap();
    assert_eq!(pictures.lines().count(), 1);
}

/// Proves a board that keeps failing is recorded as a gap with the reason, and stops no other.
#[tokio::test(flavor = "multi_thread")]
async fn a_failing_board_is_a_gap() {
    let dir = TempDir::new().unwrap();
    let app = Router::new()
        .route("/leaderboard/country/today", get(|| async { StatusCode::SERVICE_UNAVAILABLE }))
        .fallback_service(mock(None));
    let url = serve(app).await;
    let recorder = recorder(&url, dir.path(), &[], &[], DAY + HOUR + MINUTE);
    run_until(&recorder, dir.path(), SATURDAY, |lines| sweeps(lines, "worldwide") > 0).await;

    let lines = lines(dir.path(), SATURDAY);
    let gaps: Vec<_> = lines.iter().filter(|line| line.get("error").is_some()).collect();
    assert_eq!(gaps.len(), 1);
    assert_eq!((gaps[0]["board"].as_str(), gaps[0]["error"].as_str()), (Some("country/today"), Some("HTTP 503")));
    assert_eq!(answered(&lines, "").len(), 15);
}

/// Proves the day's painted regions survive the archiver dropping the journal lines its hourly
/// counts have consumed, at a start and while running.
#[test]
fn painted_regions_come_from_the_counts_and_the_journal() {
    let dir = TempDir::new().unwrap();
    let store = dir.path().join("store");
    let ten = DAY + 10 * HOUR;
    // Yesterday's paint seen today, then paint at 10:00 and 11:00. The line at 12:00 closes the
    // hours before it.
    write_journal(&store, &[
        (400, 400, DAY - HOUR, DAY - HOUR),
        (400, 400, DAY - MINUTE, ten),
        (0, 0, ten, ten),
        (4, 0, ten + HOUR, ten + HOUR),
        (8, 0, ten + 2 * HOUR, ten + 2 * HOUR),
    ]);
    let mut running = Painted::new(vec![store.clone()]);
    assert!(running.refresh(ten + 2 * HOUR + MINUTE).is_empty());

    CountStore::open(&store).unwrap().sync().unwrap();
    let counted = CountStore::synced(&store).unwrap().unwrap();
    let journal = store.join("revisions.jsonl");
    let kept = fs::read_to_string(&journal).unwrap().split_off(counted as usize);
    fs::write(&journal, format!("{{\"base\":{counted},\"state_bytes\":0}}\n{kept}")).unwrap();
    write_journal(&store, &[(12, 0, ten + 3 * HOUR, ten + 3 * HOUR)]);

    let mut restarted = Painted::new(vec![store]);
    for painted in [&mut running, &mut restarted] {
        let errors = painted.refresh(ten + 3 * HOUR + MINUTE);
        assert!(errors.is_empty(), "{errors:?}");
        let regions: BTreeSet<_> = painted.today().keys().map(|region| region.0).collect();
        assert_eq!(regions, BTreeSet::from([0, 1, 2, 3]));
        assert_eq!(painted.today()[&RegionId(3)], ten + 3 * HOUR);
    }
}
