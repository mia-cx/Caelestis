//! Watches and checks from Wplace Museum, as the recording loop's scheduler follows them. The
//! Museum's own tests read and write the same `fixtures/`, so both ends keep to one format.

use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use wpa_archive::TemporalPrior;
use wpa_archive::museum::{CheckOrder, Guided, LOOK_GAP, Limits, Orders, Refusal, Steering, WatchOrder, poll, saved_orders};
use wpa_contracts::{ETag, Fetcher, Lane, Outcome, Scheduler, TileId};
use wpa_schedule::{AdaptiveScheduler, SchedulerConfig, Watch};

const ORDERS: &str = include_str!("fixtures/museum-orders.json");
const REPORT: &str = include_str!("fixtures/museum-report.json");
/// When the scheduler starts, and the fixture's watch with it.
const NOW: u64 = 1_800_000_000;
const HOUR: Duration = Duration::from_secs(3600);
/// How often an empty tile nobody watches is asked again.
const EMPTY_PACE: Duration = Duration::from_secs(6 * 3600);

fn limits() -> Limits {
    Limits::new(Duration::from_secs(5), 500, 20_000)
}

/// A scheduler over `tiles`, all of them last seen empty at the returned instant.
fn recording(tiles: impl IntoIterator<Item = TileId>) -> (AdaptiveScheduler<TemporalPrior>, Instant) {
    let config = SchedulerConfig {
        min_interval: Duration::from_secs(5),
        max_interval: EMPTY_PACE,
        refetch_404: EMPTY_PACE,
        explore_fraction: 0.0,
        frontier_share: 0.25,
        epoch_ms: NOW * 1_000,
    };
    let tiles: Vec<TileId> = tiles.into_iter().collect();
    let mut scheduler = AdaptiveScheduler::new(TemporalPrior(Arc::default()), config, tiles.clone());
    let at = Instant::now();
    for tile in tiles {
        scheduler.record(tile, &Outcome::Empty, at);
    }
    (scheduler, at)
}

fn watch(id: &str, x: [u16; 2], every: u64, until: u64) -> WatchOrder {
    WatchOrder { id: id.to_owned(), revision: 1, x, y: [0, 0], every, from: NOW, until }
}

fn watches(watches: Vec<WatchOrder>) -> Orders {
    Orders { watches, checks: Vec::new() }
}

/// Follow `orders` at `at`, then answer `tile` as empty: the wait until it is asked again.
fn wait_after(
    steering: &mut Steering,
    scheduler: &mut AdaptiveScheduler<TemporalPrior>,
    tile: TileId,
    at: Instant,
) -> Duration {
    let mut guided = Guided { scheduler, steering };
    guided.next_due(at, 0);
    guided.record(tile, &Outcome::Empty, at);
    guided.scheduler.due_at(tile).unwrap() - at
}

/// A watch waits for its start, overlapping ones poll at the fastest pace, and each lets its
/// tiles go when it ends.
#[test]
fn watches_count_between_their_start_and_their_end() {
    let tile = TileId::new(1, 0);
    let (mut scheduler, t0) = recording([tile]);
    let mut planned = watch("planned", [0, 2], 60, NOW + 3 * 3600);
    planned.from = NOW + 3600;
    let brief = WatchOrder { from: NOW + 3600, ..watch("brief", [1, 1], 20, NOW + 2 * 3600) };
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), watches(vec![planned, brief]));

    let mut wait = |hours: u32| wait_after(&mut steering, &mut scheduler, tile, t0 + HOUR * hours + Duration::from_secs(1));
    assert_eq!(wait(0), EMPTY_PACE);
    assert_eq!(wait(1), Duration::from_secs(20));
    assert_eq!(wait(2), Duration::from_secs(60));
    assert_eq!(wait(3), EMPTY_PACE);
}

/// Whatever the Museum sends, no tile is asked faster than allowed, all watches together stay
/// under the rate, and an area or a time past the limits isn't watched at all. Watches from the
/// config file go on beside them.
#[test]
fn orders_are_held_to_the_limits() {
    let tiles = (0..200).map(|x| TileId::new(x, 0));
    let (mut scheduler, t0) = recording(tiles);
    let own = Watch {
        tiles: [TileId::new(199, 0)].into(),
        every: Duration::from_secs(7),
        from_unix: NOW,
        until_unix: NOW + 3600,
    };
    let orders = watches(vec![
        watch("eager", [0, 0], 0, NOW + 3600),
        watch("too large", [0, 100], 60, NOW + 3600),
        watch("too long", [1, 1], 60, NOW + 32 * 24 * 3600),
        watch("backwards", [1, 1], 60, NOW - 1),
        watch("off the canvas", [2040, 2048], 60, NOW + 3600),
        watch("endless numbers", [1, 1], u64::MAX, u64::MAX),
    ]);
    let mut steering = Steering::new((0, 1), Limits::new(Duration::from_secs(5), 10, 100), vec![own], orders);
    let mut wait = |steering: &mut Steering, x| wait_after(steering, &mut scheduler, TileId::new(x, 0), t0);
    assert_eq!(wait(&mut steering, 0), Duration::from_secs(5));
    assert_eq!(wait(&mut steering, 1), EMPTY_PACE);
    assert_eq!(wait(&mut steering, 199), Duration::from_secs(7));
    let link = steering.link();
    let refused: Vec<_> = link.report().watches.iter().map(|watch| watch.refused).collect();
    let (large, long, invalid) = (Some(Refusal::TooLarge), Some(Refusal::TooLong), Some(Refusal::Invalid));
    assert_eq!(refused, [None, large, long, invalid, invalid, long]);

    // 100 tiles every 5 s are 20 requests a second, twice the rate, however many ask for them.
    let twice = vec![watch("a", [0, 99], 5, NOW + 3600), watch("b", [0, 99], 5, NOW + 3600)];
    link.send(watches(twice));
    assert_eq!(wait(&mut steering, 0), Duration::from_secs(10));
    assert_eq!(link.report().watches[0].every, 10);
}

fn png(first: [u8; 4]) -> Vec<u8> {
    const SIDE: u32 = 1000;
    let mut pixels = vec![0; (SIDE * SIDE * 4) as usize];
    pixels[..4].copy_from_slice(&first);
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, SIDE, SIDE);
    encoder.set_color(png::ColorType::Rgba);
    encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
    png
}

/// Answers a tile with its body, 404 while it has none, or 304 to a validator, as the tile
/// server does.
struct Painted(Mutex<Vec<u8>>);

impl Fetcher for &Painted {
    async fn fetch(&self, _: TileId, known: Option<ETag>, _: &Lane) -> Outcome {
        let bytes = self.0.lock().unwrap().clone();
        if bytes.is_empty() {
            return Outcome::Empty;
        }
        let etag = ETag(format!("{:?}", &bytes[bytes.len() - 60..]));
        match known == Some(etag.clone()) {
            true => Outcome::Unchanged,
            false => Outcome::Painted { bytes, etag, modified_ms: None },
        }
    }

    async fn head(&self, _: TileId, _: &Lane) -> Outcome {
        unreachable!("a check only GETs")
    }
}

/// A check looks at its tiles at once and again a minute later, and reports what changed in
/// between, down to the pixel, with the pace each tile ends up on.
#[tokio::test]
async fn a_check_looks_twice_and_reports_what_changed() {
    let tile = TileId::new(10, 20);
    let (mut scheduler, t0) = recording([tile, TileId::new(11, 20)]);
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), Orders::default());
    let link = steering.link();
    let tiles = Painted(Mutex::new(png([0; 4])));
    let fetcher = steering.comparing(&tiles);
    link.send(serde_json::from_str(ORDERS).unwrap());
    let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
    // Past the shortest wait after the tile's last poll, which a check leaves it too.
    let t0 = t0 + Duration::from_secs(5);

    assert!(guided.next_due(t0, 8).contains(&tile), "due at once");
    let stored = match fetcher.fetch(tile, Some(ETag("stored".into())), &LANE).await {
        Outcome::Painted { etag, .. } => etag,
        other => panic!("{other:?}"),
    };
    // The store already had this body, so the loop reports it unchanged.
    guided.record(tile, &Outcome::Unchanged, t0);
    assert_eq!(link.report().checks[0].looked, [1, 0]);

    // The tile is painted before its second look.
    *tiles.0.lock().unwrap() = png([0xED, 0x1C, 0x24, 255]);
    let second = t0 + LOOK_GAP;
    assert!(guided.next_due(second, 8).contains(&tile), "due again a minute later");
    let outcome = fetcher.fetch(tile, Some(stored), &LANE).await;
    guided.record(tile, &outcome, second);
    assert_eq!(serde_json::to_value(link.report()).unwrap(), serde_json::from_str::<serde_json::Value>(REPORT).unwrap());

    // A finished check doesn't run again while the Museum still lists it.
    guided.next_due(second, 0);
    assert_eq!(link.report().checks.len(), 1);
    assert!(link.report().checks[0].done);
    // It goes once the Museum has the result.
    link.send(Orders::default());
    guided.next_due(second, 0);
    assert_eq!(link.report().checks, []);
}

const LANE: Lane = Lane { source: IpAddr::V4(Ipv4Addr::LOCALHOST) };

/// A check of tile 10/20 alone, from the fixture, without its watch.
fn a_check() -> Orders {
    Orders { watches: Vec::new(), ..serde_json::from_str(ORDERS).unwrap() }
}

/// Watches that begin together and overlap take no more requests in their first round than each
/// tile once per its fastest pace. Being sent again halfway doesn't hurry it.
#[test]
fn overlapping_watches_begin_within_the_rate() {
    let tiles: Vec<TileId> = (0..200).map(|x| TileId::new(x, 0)).collect();
    let (mut scheduler, t0) = recording(tiles.clone());
    let from = NOW + 60;
    let both = |revision| {
        watches(vec![
            WatchOrder { revision, from, ..watch("half", [100, 199], 10, NOW + 3600) },
            WatchOrder { revision, from, ..watch("all", [0, 199], 10, NOW + 3600) },
        ])
    };
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), both(1));
    let link = steering.link();
    let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
    for second in 60..80 {
        if second == 65 {
            link.send(both(2));
        }
        let mut polled = 0;
        for tenth in 0..10 {
            let at = t0 + Duration::from_millis(second * 1_000 + tenth * 100);
            for tile in guided.next_due(at, 200) {
                guided.record(tile, &Outcome::Empty, at);
                polled += 1;
            }
        }
        // 200 tiles every 10 s, give or take one at each edge of the second.
        assert!((18..=22).contains(&polled), "second {second}: {polled}");
    }
}

/// A watch that would end before its first round is skipped, from the Museum or the config file;
/// one lasting exactly a round isn't.
#[test]
fn a_watch_shorter_than_its_pace_is_skipped() {
    let all = [0, 1, 2, 3].map(|x| TileId::new(x, 0));
    let (mut scheduler, t0) = recording(all);
    let own = |tile, until_unix| Watch { tiles: [tile].into(), every: Duration::from_secs(60), from_unix: NOW, until_unix };
    let own = vec![own(all[0], NOW + 59), own(all[1], NOW + 60)];
    let orders = watches(vec![watch("short", [2, 2], 60, NOW + 59), watch("whole", [3, 3], 60, NOW + 60)]);
    let mut steering = Steering::new((0, 1), limits(), own, orders);
    let waits = all.map(|tile| wait_after(&mut steering, &mut scheduler, tile, t0));
    let watched = Duration::from_secs(60);
    assert_eq!(waits, [EMPTY_PACE, watched, EMPTY_PACE, watched]);
    let refused: Vec<_> = steering.link().report().watches.iter().map(|watch| watch.refused).collect();
    assert_eq!(refused, [Some(Refusal::TooShort), None]);
}

/// A watch that ends halfway through a check, from the Museum or the config file, takes neither
/// of its looks with it.
#[tokio::test]
async fn a_watch_ending_leaves_a_check_its_looks() {
    let tile = TileId::new(10, 20);
    for from_museum in [true, false] {
        let (mut scheduler, t0) = recording([tile]);
        let ends = NOW + 30;
        let ordered = WatchOrder { y: [20, 20], ..watch("ending", [10, 10], 10, ends) };
        let own = Watch { tiles: [tile].into(), every: Duration::from_secs(10), from_unix: NOW, until_unix: ends };
        let (ordered, own) = if from_museum { (vec![ordered], vec![]) } else { (vec![], vec![own]) };
        let mut steering = Steering::new((0, 1), limits(), own, Orders { watches: ordered, ..a_check() });
        let link = steering.link();
        let tiles = Painted(Mutex::new(Vec::new()));
        let fetcher = steering.comparing(&tiles);
        let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
        let first = t0 + Duration::from_secs(25);
        assert_eq!(guided.next_due(first, 1), [tile]);
        let outcome = fetcher.fetch(tile, None, &LANE).await;
        guided.record(tile, &outcome, first);

        guided.next_due(t0 + Duration::from_secs(31), 0);
        assert_eq!(guided.scheduler.due_at(tile), Some(first + LOOK_GAP), "from the Museum: {from_museum}");
        assert_eq!(guided.next_due(first + LOOK_GAP, 1), [tile]);
        guided.record(tile, &Outcome::Empty, first + LOOK_GAP);
        assert_eq!(link.report().checks[0].looked, [1, 1]);
    }
}

/// An answer to a request from before the check isn't its first look, as nothing was kept to
/// compare the second with.
#[tokio::test]
async fn a_poll_under_way_as_a_check_begins_is_not_a_look() {
    let tile = TileId::new(10, 20);
    let (mut scheduler, t0) = recording([tile]);
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), Orders::default());
    let link = steering.link();
    let tiles = Painted(Mutex::new(png([0; 4])));
    let fetcher = steering.comparing(&tiles);
    let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
    let regular = t0 + EMPTY_PACE;
    assert_eq!(guided.next_due(regular, 1), [tile]);
    link.send(a_check());
    guided.next_due(regular, 0);
    guided.record(tile, &Outcome::Unchanged, regular);
    assert_eq!(link.report().checks[0].looked, [0, 0]);

    let first = regular + Duration::from_secs(5);
    assert_eq!(guided.next_due(first, 1), [tile]);
    fetcher.fetch(tile, None, &LANE).await;
    guided.record(tile, &Outcome::Unchanged, first);
    *tiles.0.lock().unwrap() = png([0xED, 0x1C, 0x24, 255]);
    let outcome = fetcher.fetch(tile, None, &LANE).await;
    guided.record(tile, &outcome, first + LOOK_GAP);
    let report = &link.report().checks[0];
    assert_eq!((report.looked, report.changed, report.pixels, report.uncounted), ([1, 1], 1, 1, 0));
}

/// Paint gone since the last visit is a change; a tile that was empty already isn't.
#[tokio::test]
async fn a_check_counts_a_tile_erased_before_it() {
    let tile = TileId::new(10, 20);
    for (last, before) in [(Outcome::Unchanged, 1), (Outcome::Empty, 0)] {
        let (mut scheduler, t0) = recording([tile]);
        scheduler.record(tile, &last, t0);
        let mut steering = Steering::new((0, 1), limits(), Vec::new(), a_check());
        let link = steering.link();
        let tiles = Painted(Mutex::new(Vec::new()));
        let fetcher = steering.comparing(&tiles);
        let mut guided = Guided { scheduler: &mut scheduler, steering: &mut steering };
        let first = t0 + Duration::from_secs(5);
        guided.next_due(first, 1);
        let outcome = fetcher.fetch(tile, None, &LANE).await;
        guided.record(tile, &outcome, first);
        let report = &link.report().checks[0];
        assert_eq!((report.looked, report.before), ([1, 0], before), "after {last:?}");
    }
}

/// A check of an area another shard records, or one past the limits, is over at once.
#[test]
fn a_check_with_nothing_to_look_at_is_done() {
    let (mut scheduler, t0) = recording([TileId::new(0, 0)]);
    let checks = [("elsewhere", [5, 6]), ("too large", [0, 2000])]
        .map(|(id, x)| CheckOrder { id: id.to_owned(), x, y: [0, 20] });
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), Orders { watches: Vec::new(), checks: checks.into() });
    Guided { scheduler: &mut scheduler, steering: &mut steering }.next_due(t0, 0);
    let done: Vec<_> = steering.link().report().checks.iter().map(|check| (check.done, check.tiles, check.refused)).collect();
    assert_eq!(done, [(true, 0, None), (true, 0, Some(Refusal::TooLarge))]);
}

/// A Museum giving each of `answers` in turn, then the last one for good, and counting them.
struct Museum {
    answers: Mutex<VecDeque<(StatusCode, String)>>,
    asked: tokio::sync::watch::Sender<usize>,
}

async fn answer(State(museum): State<Arc<Museum>>, headers: HeaderMap) -> Response {
    if headers.get(header::AUTHORIZATION).is_none_or(|token| token != "Bearer secret") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut answers = museum.answers.lock().unwrap();
    let next = if answers.len() > 1 { answers.pop_front().unwrap() } else { answers[0].clone() };
    museum.asked.send_modify(|asked| *asked += 1);
    let location = [(header::LOCATION, "/elsewhere")];
    (next.0, location, next.1).into_response()
}

/// Errors, web pages, half answers and floods all leave the watches as they were, and a
/// restart without a Museum still has them.
#[tokio::test]
async fn a_broken_museum_changes_nothing_and_a_restart_keeps_the_watches() {
    let nonsense = [
        (StatusCode::INTERNAL_SERVER_ERROR, String::new()),
        (StatusCode::FOUND, String::new()),
        (StatusCode::OK, "<html>Sign in</html>".to_owned()),
        (StatusCode::OK, "{}".to_owned()),
        (StatusCode::OK, r#"{"watches": [{"id": "w2"}], "checks": []}"#.to_owned()),
        (StatusCode::OK, " ".repeat(1 << 20)),
        (StatusCode::BAD_GATEWAY, String::new()),
    ];
    let count = nonsense.len() + 1;
    let orders = Orders { checks: Vec::new(), ..serde_json::from_str(ORDERS).unwrap() };
    let answers = [(StatusCode::OK, serde_json::to_string(&orders).unwrap())].into_iter().chain(nonsense).collect();
    let (asked, mut progress) = tokio::sync::watch::channel(0);
    let museum = Arc::new(Museum { answers: Mutex::new(answers), asked });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route("/recorder", post(answer)).with_state(museum);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let dir = tempfile::tempdir().unwrap();
    let saved = dir.path().join("watches.json");
    let tile = TileId::new(10, 20);
    let (mut scheduler, t0) = recording([tile]);
    let mut steering = Steering::new((0, 1), limits(), Vec::new(), saved_orders(&saved));
    let polling = tokio::spawn(poll(steering.link(), url, "secret".to_owned(), saved.clone(), Duration::from_millis(1)));
    // One more than the answers that matter, so the last of them has been read.
    progress.wait_for(|&asked| asked > count).await.unwrap();
    polling.abort();
    assert_eq!(wait_after(&mut steering, &mut scheduler, tile, t0), Duration::from_secs(30));

    let (mut scheduler, t0) = recording([tile]);
    let mut restarted = Steering::new((0, 1), limits(), Vec::new(), saved_orders(&saved));
    assert_eq!(wait_after(&mut restarted, &mut scheduler, tile, t0), Duration::from_secs(30));
    let after = t0 + HOUR + Duration::from_secs(1);
    assert_eq!(wait_after(&mut restarted, &mut scheduler, tile, after), EMPTY_PACE);
}
