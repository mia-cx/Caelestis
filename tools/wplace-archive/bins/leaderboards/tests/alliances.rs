//! Recording alliances beside the leaderboards, against the mock server.

use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::Request;
use axum::middleware::{self, Next};
use serde_json::{Value, json};
use tempfile::TempDir;
use wpa_contracts::{Lane, LanePool};
use wpa_fetch::ApiFetcher;
use wpa_leaderboards::Recorder;
use wpa_leaderboards::alliance_log::{AllianceLog, Images, day_path, image_path, store_image};
use wpa_leaderboards::alliances::Alliances;
use wpa_leaderboards::board::{Board, RegionId};
use wpa_leaderboards::clock::{Clock, HOUR, MINUTE, SECOND};
use wpa_leaderboards::log::Log;
use wpa_mock::World;

/// 2026-12-26T00:00:00Z.
const DAY: u64 = 1_798_243_200_000;
const FRIDAY: &str = "2026-12-25";
const SATURDAY: &str = "2026-12-26";

/// One loopback address, taken after a wait.
#[derive(Clone)]
struct Loopback(Duration);

impl LanePool for Loopback {
    async fn acquire(&self) -> Lane {
        tokio::time::sleep(self.0).await;
        Lane { source: IpAddr::V4(Ipv4Addr::LOCALHOST) }
    }

    fn penalize(&self, _: &Lane, _: Duration) {}
}

/// The paths asked for, in order.
type Asked = Arc<Mutex<Vec<String>>>;

async fn serve(world: &World) -> (String, Asked) {
    let asked = Asked::default();
    let log = asked.clone();
    let app: Router = wpa_mock::router(PathBuf::new(), None, None, None).merge(world.router());
    let app = app.layer(middleware::from_fn(move |request: Request, next: Next| {
        log.lock().unwrap().push(request.uri().to_string());
        next.run(request)
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap() });
    (url, asked)
}

fn recorder(url: &str, dir: &Path, at: u64) -> Recorder<Loopback> {
    let clock = Clock::starting_at(at);
    let fetcher = ApiFetcher::new(url, "test".into()).unwrap();
    let log = Log::open(dir, clock.now()).unwrap();
    let mut recorder = Recorder::new(fetcher, Loopback(Duration::ZERO), Loopback(Duration::ZERO), 1_000.0, Default::default(), Vec::new(), clock, log);
    let log = AllianceLog::open(dir, clock.now()).unwrap();
    recorder.alliances = Some(Alliances::new(Loopback(Duration::from_millis(1)), dir.to_owned(), log));
    recorder
}

/// Run `recorder` until `done` holds for the alliances' records of `day`, then stop it.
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

fn lines(dir: &Path, day: &str) -> Vec<Value> {
    let Ok(file) = fs::File::open(day_path(dir, day)) else { return Vec::new() };
    let text = std::io::read_to_string(zstd::Decoder::new(file).unwrap()).unwrap();
    text.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

fn profiles(lines: &[Value]) -> Vec<&Value> {
    lines.iter().filter(|line| line.get("profile").is_some()).collect()
}

/// Proves every headquarters is found though Wplace returns 200 at most, and that each alliance
/// is recorded with its pictures.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_sweep_finds_every_headquarters_and_records_each_alliance() {
    let dir = TempDir::new().unwrap();
    let world = World::of(450);
    let (url, _) = serve(&world).await;
    let recorder = recorder(&url, dir.path(), DAY + HOUR + MINUTE);
    run_until(&recorder, dir.path(), SATURDAY, |lines| profiles(lines).len() == 450).await;

    let lines = lines(dir.path(), SATURDAY);
    let sweep = &lines[0];
    assert_eq!((sweep["all"].as_bool(), sweep["headquarters"].as_array().unwrap().len()), (Some(true), 450));
    let first = profiles(&lines)[0];
    let images: Images = serde_json::from_value(first["images"].clone()).unwrap();
    for image in [images.picture.unwrap(), images.canvas.unwrap()] {
        assert!(fs::read(image_path(dir.path(), &image.hash)).unwrap().starts_with(b"\x89PNG"));
    }
}

/// Proves an alliance that moves, one that loses its headquarters, one that is renamed and one
/// that ends are each recorded within the hour, and that nothing unchanged is asked for again.
#[tokio::test(flavor = "multi_thread")]
async fn changes_are_recorded_within_the_hour() {
    let dir = TempDir::new().unwrap();
    let world = World::of(6);
    let (url, asked) = serve(&world).await;
    let recorder = recorder(&url, dir.path(), DAY + 2 * HOUR - 4 * SECOND);
    let changed = Mutex::new(false);
    run_until(&recorder, dir.path(), SATURDAY, |lines| {
        let mut changed = changed.lock().unwrap();
        if profiles(lines).len() == 6 && !*changed {
            *changed = true;
            asked.lock().unwrap().clear();
            world.change(2, |alliance| alliance.headquarters = Some([1.0, 2.0]));
            world.change(3, |alliance| alliance.headquarters = None);
            world.change(4, |alliance| (alliance.name, alliance.picture) = ("Renamed".into(), Some(2)));
            world.0.lock().unwrap().remove(&5);
        }
        profiles(lines).len() == 9 && lines.iter().any(|line| line["gone"] == true)
    }).await;

    let lines = lines(dir.path(), SATURDAY);
    let sweep = lines.iter().filter(|line| line.get("headquarters").is_some()).nth(1).unwrap();
    let moved: Vec<_> = sweep["headquarters"].as_array().unwrap().iter().map(|pin| pin["allianceId"].as_u64().unwrap()).collect();
    assert_eq!((sweep["all"].as_bool(), moved, &sweep["gone"]), (Some(false), vec![2, 4], &json!([3, 5])));
    let mut again: Vec<_> = profiles(&lines)[6..].iter().map(|line| line["alliance"].as_u64().unwrap()).collect();
    again.sort_unstable();
    assert_eq!(again, [2, 3, 4]);
    let asked = asked.lock().unwrap();
    let images: Vec<_> = asked.iter().filter(|path| path.contains("assets") || path.contains("images")).collect();
    assert_eq!(images, ["/alliances/4/assets/picture?v=2"]);
}

/// Proves nothing is asked about alliances from the start of the closing sweep until the next
/// day's boards are up, and that the leaderboards are all recorded meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn the_closing_sweep_has_wplace_to_itself() {
    let dir = TempDir::new().unwrap();
    let world = World::of(300);
    let (url, asked) = serve(&world).await;
    // The sweep starts at 23:45, 1 second in, while profiles are still being asked for.
    world.0.lock().unwrap().values_mut().for_each(|alliance| alliance.picture = None);
    let mut before = recorder(&url, dir.path(), DAY - 15 * MINUTE - SECOND / 2);
    before.alliances.as_mut().unwrap().lanes = Loopback(Duration::from_millis(20));
    let of_alliances = || asked.lock().unwrap().iter().filter(|path| path.starts_with("/alliances")).count();
    let watched = async {
        tokio::time::sleep(Duration::from_millis(1_000)).await;
        let started = of_alliances();
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        (started, of_alliances())
    };
    let (started, later) = tokio::select! {
        result = before.run() => panic!("{result:?}"),
        counts = watched => counts,
    };
    // All 300 take over 600 requests.
    assert!((1..600).contains(&started), "{started}");
    assert_eq!(started, later);
    before.stop().await.unwrap();
    drop(before);

    asked.lock().unwrap().clear();
    let reset = recorder(&url, dir.path(), DAY - 3 * SECOND);
    run_until(&reset, dir.path(), SATURDAY, |lines| !lines.is_empty()).await;
    assert!(lines(dir.path(), FRIDAY).iter().all(|line| line["at"].as_u64().unwrap() < DAY - 15 * MINUTE + SECOND));
    assert!(lines(dir.path(), SATURDAY).iter().all(|line| line["at"].as_u64().unwrap() >= DAY + 5 * SECOND));
}

/// Proves a restart neither asks again for what was recorded today nor stores a picture twice,
/// though a crash tore the last write.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_asks_only_for_what_is_missing() {
    let dir = TempDir::new().unwrap();
    let world = World::of(5);
    let (url, asked) = serve(&world).await;
    let first = recorder(&url, dir.path(), DAY + HOUR + MINUTE);
    run_until(&first, dir.path(), SATURDAY, |lines| profiles(lines).len() == 5).await;
    drop(first);
    let path = day_path(dir.path(), SATURDAY);
    let whole = fs::read(&path).unwrap();
    fs::write(&path, [&whole, &whole[..whole.len() / 3]].concat()).unwrap();

    asked.lock().unwrap().clear();
    let second = recorder(&url, dir.path(), DAY + 2 * HOUR - SECOND);
    run_until(&second, dir.path(), SATURDAY, |lines| lines.iter().filter(|line| line.get("headquarters").is_some()).count() == 2).await;
    assert_eq!(profiles(&lines(dir.path(), SATURDAY)).len(), 5);
    let asked = asked.lock().unwrap();
    assert!(asked.iter().all(|path| !path.starts_with("/alliances/") || path.contains("pins")), "{asked:?}");
}

/// Proves a restart still records an alliance whose headquarters change was found but not yet
/// followed up, and one that was only ever seen on a board.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_follows_up_what_was_found_before_it() {
    let dir = TempDir::new().unwrap();
    let world = World::of(4);
    world.change(4, |alliance| alliance.headquarters = None);
    let (url, _) = serve(&world).await;
    let noon = DAY + 12 * HOUR;
    {
        // The leaderboards saw alliance 4, and a second sweep found that 2 moved. Then it stopped.
        let mut boards = Log::open(dir.path(), noon).unwrap();
        let board = Board::RegionAlliances(RegionId(9));
        assert!(boards.answer(board, noon, 5, br#"[{"id":4,"name":"Four","pixelsPainted":1}]"#).unwrap());
        boards.flush().unwrap();
        let pins = |latitude: f64| (1..=3).map(|id| (id, json!({"allianceId": id, "latitude": latitude * f64::from(id == 2)}))).collect();
        let mut log = AllianceLog::open(dir.path(), noon).unwrap();
        log.sweep(noon, 5, 1, pins(0.0)).unwrap();
        for id in 1..=3 {
            log.profile(id, noon, json!({"id": id}), None, Images::default()).unwrap();
        }
        log.sweep(noon + SECOND, 5, 1, pins(1.0)).unwrap();
    }
    let restarted = recorder(&url, dir.path(), noon + MINUTE);
    run_until(&restarted, dir.path(), SATURDAY, |lines| profiles(lines).len() >= 5).await;
    let mut again: Vec<_> = profiles(&lines(dir.path(), SATURDAY))[3..].iter().map(|line| line["alliance"].as_u64().unwrap()).collect();
    again.sort_unstable();
    assert_eq!(again, [2, 4]);
}

/// Proves records written after a failed write can be read, and that what failed is written too.
#[test]
fn a_failed_write_costs_no_later_record() {
    let dir = TempDir::new().unwrap();
    let mut log = AllianceLog::open(dir.path(), DAY).unwrap();
    log.gone(1, DAY).unwrap();
    log.flush().unwrap();
    // The disk fills up, with room for part of the next frame only.
    let path = day_path(dir.path(), SATURDAY);
    let whole = fs::read(&path).unwrap();
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink("/dev/full", &path).unwrap();
    log.gone(2, DAY + 1).unwrap();
    assert!(log.flush().is_err());
    fs::remove_file(&path).unwrap();
    fs::write(&path, [&whole, &whole[..whole.len() / 2]].concat()).unwrap();

    log.gone(3, DAY + 2).unwrap();
    log.flush().unwrap();
    let ended: Vec<_> = lines(dir.path(), SATURDAY).iter().map(|line| line["alliance"].as_u64().unwrap()).collect();
    assert_eq!(ended, [1, 2, 3]);
}

/// Proves alliances sharing a new picture all keep it when their saves run at once.
#[test]
fn saves_of_one_picture_at_once_all_succeed() {
    let dir = tempfile::tempdir().unwrap();
    AllianceLog::open(dir.path(), DAY).unwrap();
    for round in 0..50 {
        let png = [b"\x89PNG\r\n\x1a\n".as_slice(), &[round; 100_000]].concat();
        let start = std::sync::Barrier::new(4);
        let hashes: Vec<_> = std::thread::scope(|scope| {
            let save = || {
                start.wait();
                store_image(dir.path(), &png)
            };
            let saves: Vec<_> = (0..4).map(|_| scope.spawn(save)).collect();
            saves.into_iter().map(|save| save.join().unwrap().unwrap().unwrap()).collect()
        });
        assert!(hashes.iter().all(|hash| fs::read(image_path(dir.path(), hash)).unwrap() == png));
    }
}
