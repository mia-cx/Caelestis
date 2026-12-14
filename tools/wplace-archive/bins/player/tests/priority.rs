//! What the player fetches first when it can't fetch everything at once: the pages and pages
//! table against a format-3 directory served over HTTP by a server that can hold its answers,
//! so what is in flight stays put while the test looks.

use std::collections::BTreeSet;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_player::camera::Camera;
use wpa_player::loader::{Fetched, Job, Loader};
use wpa_player::pages::Pages;
use wpa_player::playback::{Direction, Lead};
use wpa_player::view::Frame;
use wpa_pyramid::PageId;

const PALETTE: [[u8; 4]; 2] = [[0, 0, 0, 0], [255, 0, 0, 255]];
/// Every page's segments start a second apart.
const STARTS: [u64; 4] = [1_000, 2_000, 3_000, 4_000];

/// Serves a directory, holding each segment's answer while `hold` is set.
struct Server {
    url: String,
    /// Each segment path asked for while held, in arrival order.
    held: Arc<Mutex<Vec<String>>>,
    hold: Arc<(Mutex<bool>, Condvar)>,
    /// Each page index asked for.
    indexes: Arc<Mutex<Vec<String>>>,
}

impl Server {
    fn new(root: PathBuf) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (held, indexes) = (
            Arc::<Mutex<Vec<String>>>::default(),
            Arc::<Mutex<Vec<String>>>::default(),
        );
        let hold = Arc::new((Mutex::new(false), Condvar::new()));
        let (h, i, gate) = (held.clone(), indexes.clone(), hold.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (root, held, indexes, gate) =
                    (root.clone(), h.clone(), i.clone(), gate.clone());
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    let path = line
                        .split(' ')
                        .nth(1)
                        .unwrap()
                        .trim_start_matches('/')
                        .to_owned();
                    while line != "\r\n" {
                        line.clear();
                        reader.read_line(&mut line).unwrap();
                    }
                    if path.ends_with(".seg") {
                        let (lock, released) = &*gate;
                        let mut holding = lock.lock().unwrap();
                        if *holding {
                            held.lock().unwrap().push(path.clone());
                        }
                        while *holding {
                            holding = released.wait(holding).unwrap();
                        }
                    } else if path.ends_with("index.json") {
                        indexes.lock().unwrap().push(path.clone());
                    }
                    let response = match fs::read(root.join(&path)) {
                        Ok(body) => {
                            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                            [head.into_bytes(), body].concat()
                        }
                        Err(_) => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
                    };
                    let _ = stream.write_all(&response);
                });
            }
        });
        Self {
            url,
            held,
            hold,
            indexes,
        }
    }

    fn holding(&self, hold: bool) {
        let (lock, released) = &*self.hold;
        *lock.lock().unwrap() = hold;
        released.notify_all();
    }

    fn held(&self) -> Vec<String> {
        self.held.lock().unwrap().clone()
    }
}

/// A format-3 directory where every page of `pages` has four segments, one a second.
fn directory(dir: &Path, pages: &[PageId]) {
    let segments: Vec<[Vec<u8>; 4]> = [1, 4]
        .into_iter()
        .map(|sample| {
            STARTS.map(|start| {
                let state = vec![1; PAGE_SAMPLES * sample];
                SegmentWriter::new(start, &state, &PALETTE)
                    .unwrap()
                    .encode()
                    .unwrap()
            })
        })
        .collect();
    for &page in pages {
        let bytes = &segments[usize::from(page.level > 0)];
        for (n, bytes) in bytes.iter().enumerate() {
            let path = dir.join(segment_path(page, n));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
        let index = PageIndex {
            segments: STARTS.iter().map(|&s| [s, s + 999]).collect(),
        };
        fs::write(
            dir.join(index_path(page)),
            serde_json::to_vec(&index).unwrap(),
        )
        .unwrap();
    }
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: 1_000,
        end_ms: 4_999,
        tiles: TileBounds {
            x: [0, 2047],
            y: [0, 2047],
        },
        activity: Activity {
            bucket_ms: 60_000,
            counts: Vec::new(),
        },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    };
    fs::write(dir.join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
}

fn pages_of(frame: &Frame) -> Vec<PageId> {
    frame.grids.iter().flat_map(|g| g.pages()).collect()
}

/// One frame: take in what finished, then ask for the frame's pages. Returns the fetches the
/// loader dropped.
fn frame(pages: &mut Pages, loader: &mut Loader, frame: &Frame, t: u64, lead: Lead) -> Vec<Job> {
    flying(pages, loader, frame, None, t, lead)
}

/// [`frame`], in flight to `destination`.
fn flying(
    pages: &mut Pages,
    loader: &mut Loader,
    frame: &Frame,
    destination: Option<&Frame>,
    t: u64,
    lead: Lead,
) -> Vec<Job> {
    let mut dropped = Vec::new();
    for fetched in loader.drain() {
        if let Fetched::Dropped(job) = &fetched {
            dropped.push(job.clone());
        }
        assert_eq!(pages.receive(fetched), None);
    }
    let tiles = TileBounds {
        x: [0, 2047],
        y: [0, 2047],
    };
    pages.table(frame, destination, tiles, t, lead, loader, &mut |_, _, _, _| {});
    dropped
}

/// Criterion: in flight, the pages of the place it lands on go before those of the view it
/// passes.
#[test]
fn a_flight_loads_where_it_lands_first() {
    let size = [4_800.0, 3_600.0];
    let camera = |center| Camera { center, zoom: 1.0 / 1.25 };
    let passed = Frame::new(&camera([5_000.0, 5_000.0]), size);
    let landing = Frame::new(&camera([900_000.0, 900_000.0]), size);
    let (passed_pages, landing_pages) = (pages_of(&passed), pages_of(&landing));
    let first = landing_pages.iter().filter(|page| page.level == 0).count();
    assert!(first > 32, "{first} level-0 pages: more than fit in flight");

    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[passed_pages.clone(), landing_pages.clone()].concat());
    let server = Server::new(dir.path().to_owned());
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::default();
    loader.manifest();
    // Both views seen once, paused in the first second, so their indexes are in.
    for view in [&passed, &landing] {
        wait_until("the view loads", || {
            frame(&mut pages, &mut loader, view, 1_500, Lead::Still);
            pages.settled() && !loader.busy()
        });
    }

    // Seek to the third second mid-flight: both views want segment 2, more than fit.
    server.holding(true);
    for _ in 0..2 {
        flying(&mut pages, &mut loader, &passed, Some(&landing), 3_500, Lead::Still);
    }
    wait_until("32 requests arrive", || server.held().len() == 32);
    let landing_now: BTreeSet<String> = landing_pages
        .iter()
        .filter(|p| p.level == 0)
        .map(|&p| segment_path(p, 2))
        .collect();
    let held: BTreeSet<String> = server.held().into_iter().collect();
    assert!(held.is_subset(&landing_now), "only where it lands: {held:?}");
    server.holding(false);
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < deadline, "never: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Criterion: with more wanted than the loader has room for, the level drawing most of the
/// view goes before its blend partner and what is on screen before what plays next, at most
/// 32 at a time; panning away drops every fetch still queued for the old view.
#[test]
fn the_view_now_goes_first_and_what_left_the_view_is_dropped() {
    // A quarter of the way from level 0 to level 1: level 0 draws most of it.
    the_level_drawing_most_goes_first([4_800.0, 3_600.0], 1.25, 0);
}

/// Criterion: past halfway between two levels the coarser one draws most of the view, so its
/// pages go first.
#[test]
fn past_halfway_the_coarser_level_goes_first() {
    the_level_drawing_most_goes_first([9_600.0, 7_200.0], 1.8, 1);
}

/// Blending levels 0 and 1 at `scale` canvas pixels per screen pixel over `size`, the pages
/// of `drawn` fill the loader first.
fn the_level_drawing_most_goes_first(size: [f64; 2], scale: f64, drawn: u8) {
    let camera = Camera {
        center: [5_000.0, 5_000.0],
        zoom: 1.0 / scale,
    };
    let view = Frame::new(&camera, size);
    assert_eq!(
        view.grids.iter().map(|g| g.level).collect::<Vec<_>>(),
        [0, 1]
    );
    let in_view = pages_of(&view);
    let first = in_view.iter().filter(|page| page.level == drawn).count();
    assert!(first > 32, "{first} level-{drawn} pages: more than fit in flight");

    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &in_view);
    let server = Server::new(dir.path().to_owned());
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::default();
    loader.manifest();

    // Paused in the first second: every page and its next segment load.
    wait_until("the view loads", || {
        frame(&mut pages, &mut loader, &view, 1_500, Lead::Still);
        pages.settled() && !loader.busy()
    });

    // Seek to the third second, playing: every page wants segment 2 now and 3 next, more
    // than fit in flight.
    server.holding(true);
    let before = loader.requests();
    let playing = Lead::Ahead(Direction::Forward, 10_000);
    frame(&mut pages, &mut loader, &view, 3_500, playing);
    assert_eq!(
        pages.stalled(),
        in_view.len(),
        "every page waits for its segment"
    );
    frame(&mut pages, &mut loader, &view, 3_500, playing);
    assert_eq!(loader.requests() - before, 32, "32 in flight at most");
    wait_until("32 requests arrive", || server.held().len() == 32);
    let now: BTreeSet<String> = in_view
        .iter()
        .filter(|p| p.level == drawn)
        .map(|&p| segment_path(p, 2))
        .collect();
    let held: BTreeSet<String> = server.held().into_iter().collect();
    assert!(
        held.is_subset(&now),
        "only level {drawn}'s segments playing now: {held:?}"
    );

    // Pan far away: everything still queued for the old view is dropped.
    let away = Frame::new(
        &Camera {
            center: [900_000.0, 900_000.0],
            ..camera
        },
        size,
    );
    let mut dropped = frame(&mut pages, &mut loader, &away, 3_500, playing);
    dropped.extend(frame(&mut pages, &mut loader, &away, 3_500, playing));
    assert_eq!(dropped.len(), 2 * in_view.len() - 32, "{dropped:?}");
    assert!(
        dropped
            .iter()
            .all(|job| matches!(job, Job::Segment(page, _) if in_view.contains(page)))
    );

    // Once the old view's fetches finish, the new view's go out.
    server.holding(false);
    let away_pages = pages_of(&away);
    wait_until("the new view's indexes go out", || {
        frame(&mut pages, &mut loader, &away, 3_500, playing);
        let asked = server.indexes.lock().unwrap();
        away_pages
            .iter()
            .all(|&page| asked.contains(&index_path(page)))
    });
}
