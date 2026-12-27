//! What the player fetches first when it can't fetch everything at once: the pages and pages
//! table against a directory or packed archive served over HTTP by a server that can hold its answers,
//! so what is in flight stays put while the test looks.

mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::{Server, wait_until};
use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::pack::{Chunk, PackedManifest, decode_chunk, pack_key};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_player::camera::Camera;
use wpa_player::gpu::Slots;
use wpa_player::loader::{Fetched, Job, Loader};
use wpa_player::pages::{Beyond, Pages};
use wpa_player::playback::{Direction, Lead};
use wpa_player::view::Frame;
use wpa_publish::{Bucket, Uploader};
use wpa_pyramid::{PageId, TOP};

const PALETTE: [[u8; 4]; 2] = [[0, 0, 0, 0], [255, 0, 0, 255]];
/// Every page's segments start a second apart.
const STARTS: [u64; 4] = [1_000, 2_000, 3_000, 4_000];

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
    pages.table(frame, destination, &Beyond::default(), tiles, t, lead, loader, &mut |_, _, _, _| {});
    dropped
}

/// Criterion: the first scrub back from the moment it opened on shows the canvas as it was, if
/// coarsely, before any page in view has fetched its earlier segment. Those pages still fetch
/// nothing earlier until then.
#[test]
fn the_first_scrub_back_has_the_whole_canvas_to_show() {
    let view = Frame::new(&Camera { center: [5_000.0, 5_000.0], zoom: 1.0 / 1.25 }, [1_600.0, 900.0]);
    let top = PageId::new(TOP, 0, 0);
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[pages_of(&view), vec![top]].concat());
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let mut pages = Pages::new(Slots::MAX);
    let tiles = TileBounds { x: [0, 2047], y: [0, 2047] };
    let mut show = |loader: &mut Loader, t: u64, lead: Lead| {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        pages.table(&view, None, &Beyond::default(), tiles, t, lead, loader, &mut |_, _, _, _| {})
    };
    wait_until("the view and its neighbours load", || {
        let table = show(&mut loader, 4_500, Lead::Opened);
        table.iter().all(|&entry| entry >> 31 == 1 && entry >> 16 & 0xff == 0) && !loader.busy()
    });

    let table = show(&mut loader, 3_500, Lead::Still);
    let levels = view.grids.iter().flat_map(|grid| std::iter::repeat_n(grid.level, grid.cells()));
    for (entry, level) in table.into_iter().zip(levels) {
        assert_eq!(entry >> 16 & 0xff, u32::from(TOP - level), "level {level} draws from the top page");
    }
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
    let server = Server::new(dir.path().to_owned(), |path| path.ends_with(".seg"));
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::new(Slots::for_screen(size));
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

/// Even with spare connections, a paused viewport gets the bandwidth until it draws.
#[test]
fn paused_detail_finishes_before_neighbouring_times_start() {
    let view = Frame::new(&Camera { center: [5_500.0, 5_500.0], zoom: 1.0 }, [600.0, 600.0]);
    let page = pages_of(&view)[0];
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[page]);
    let server = Server::new(dir.path().to_owned(), |path| path.ends_with(".seg"));
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::default();
    loader.manifest();
    wait_until("current segment in flight", || {
        frame(&mut pages, &mut loader, &view, 2_500, Lead::Still);
        !server.held().is_empty()
    });
    // The local server's other requests can still be in transit.
    let started = loader.requests();
    server.holding(false);
    wait_until("detail draws and prefetch resumes", || {
        frame(&mut pages, &mut loader, &view, 2_500, Lead::Still);
        pages.settled() && !loader.busy()
    });
    assert_eq!(loader.requests() - started, 2, "both neighbours waited for the view");
    assert!(server.asked().contains(&segment_path(page, 0)));
    assert!(server.asked().contains(&segment_path(page, 2)));
}

/// A slow current response must still let playback fetch across the next boundary.
#[test]
fn playback_fetches_the_next_segment_while_detail_is_in_flight() {
    let view = Frame::new(&Camera { center: [5_500.0; 2], zoom: 1.0 }, [600.0; 2]);
    let page = pages_of(&view)[0];
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[page]);
    let server = Server::new(dir.path().to_owned(), move |path| path == segment_path(page, 1));
    for (direction, next) in [(Direction::Forward, 2), (Direction::Backward, 0)] {
        let mut loader = Loader::new(&server.url, || {});
        let mut pages = Pages::default();
        loader.manifest();
        frame(&mut pages, &mut loader, &view, 2_500, Lead::Still);
        wait_until("indexes loaded", || {
            for fetched in loader.drain() {
                assert_eq!(pages.receive(fetched), None);
            }
            !loader.busy()
        });
        server.holding(true);
        let started = loader.requests();
        for _ in 0..2 {
            frame(&mut pages, &mut loader, &view, 2_500, Lead::Ahead(direction, 500));
        }
        assert_eq!(loader.requests() - started, 2, "current and next, {direction:?}");
        wait_until("look-ahead starts", || server.asked().contains(&segment_path(page, next)));
        server.holding(false);
    }
}

/// A pending look-ahead range must not hold either visible level in the same response.
#[test]
fn packed_playback_draws_both_levels_while_future_ranges_wait() {
    let view = Frame::new(&Camera { center: [5_500.0; 2], zoom: 0.8 }, [600.0; 2]);
    let visible = pages_of(&view);
    assert_eq!(visible.len(), 2);
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &visible);
    let bucket = Bucket::with_env_keys(&format!("file://{}", dir.path().display()), "published").unwrap();
    let root = bucket.directory().unwrap();
    Uploader::new(dir.path().to_owned(), bucket).unwrap().upload().unwrap();
    let manifest: PackedManifest = serde_json::from_slice(&fs::read(root.join(MANIFEST)).unwrap()).unwrap();
    let future: Vec<_> = visible.iter().map(|&page| {
        let at = manifest.chunk(page).unwrap();
        let bytes = fs::read(root.join(pack_key(at.pack))).unwrap();
        let chunk: Chunk = decode_chunk(&bytes[at.offset as usize..at.range().end as usize]).unwrap();
        let segments = &chunk.pages[0].segments;
        assert_eq!(segments[1].at.range().end, segments[2].at.offset);
        segments[2].at
    }).collect();
    let server = Server::with_ranges(root, move |path, range| {
        range.is_some_and(|(start, end)| future.iter().any(|at| {
            path == pack_key(at.pack) && (start..=end).contains(&(at.offset as usize))
        }))
    });
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::default();
    loader.manifest();
    frame(&mut pages, &mut loader, &view, 2_500, Lead::Still);
    wait_until("both packed indexes loaded", || {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        !loader.busy()
    });
    let indexed = loader.requests();
    let mut drawn = HashSet::new();
    wait_until("both visible pages draw before look-ahead finishes", || {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        pages.table(&view, None, &Beyond::default(), manifest.timelapse.tiles, 2_500,
            Lead::Ahead(Direction::Forward, 500), &mut loader, &mut |page, _, _, _| { drawn.insert(page); });
        let held = server.held().len();
        if held == 0 {
            return false;
        }
        assert!(loader.requests() - indexed > held, "every response contains future bytes");
        visible.iter().all(|page| drawn.contains(page))
    });
    server.holding(false);
}

/// After switching recordings the app drains the old loader without drawing it.
/// Its deferred downloads must let the paused player go idle.
#[test]
fn leaving_a_recording_with_pending_detail_allows_repaints_to_stop() {
    let view = Frame::new(&Camera { center: [5_500.0; 2], zoom: 1.0 }, [600.0; 2]);
    let page = pages_of(&view)[0];
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[page]);
    let server = Server::new(dir.path().to_owned(), |path| path.ends_with(".seg"));
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::default();
    loader.manifest();
    wait_until("first two segments loaded", || {
        frame(&mut pages, &mut loader, &view, 1_500, Lead::Still);
        pages.settled() && !loader.busy()
    });
    server.holding(true);
    wait_until("third segment in flight", || {
        frame(&mut pages, &mut loader, &view, 3_500, Lead::Still);
        server.held().contains(&segment_path(page, 2))
    });
    pages.release_slots();
    for fetched in loader.drain() {
        assert_eq!(pages.receive(fetched), None);
    }
    server.holding(false);
    wait_until("outstanding detail arrives", || {
        let mut landed = false;
        for fetched in loader.drain() {
            landed |= matches!(fetched, Fetched::Segment(_, 2, Ok(Some(_))));
            assert_eq!(pages.receive(fetched), None);
        }
        landed
    });
    assert!(!loader.busy(), "inactive recording keeps requesting repaints");
    assert!(!server.asked().contains(&segment_path(page, 3)));

    wait_until("returning resumes prefetch", || {
        frame(&mut pages, &mut loader, &view, 3_500, Lead::Still);
        pages.settled() && !loader.busy()
    });
    assert!(server.asked().contains(&segment_path(page, 3)));
    assert_eq!(server.asked().iter().filter(|p| **p == segment_path(page, 2)).count(), 1);
}

/// Criterion: with more wanted than the loader has room for, the level drawing most of the
/// view goes before its blend partner and what is on screen before what plays next, at most
/// 32 at a time; panning away drops every fetch still queued for the old view.
#[test]
fn the_view_now_goes_first_and_what_left_the_view_is_dropped() {
    // A quarter of the way from level 0 to level 1: level 0 draws most of it.
    the_level_drawing_most_goes_first([4_800.0, 3_600.0], 1.25, 0);
}

/// Criterion: the top page only stands in, so once the view's own pages are drawn the view
/// isn't loading, though the top page's segment still is.
#[test]
fn the_top_page_loading_holds_up_no_view() {
    let view = Frame::new(&Camera { center: [5_000.0, 5_000.0], zoom: 1.0 }, [800.0, 600.0]);
    let top = PageId { level: TOP, x: 0, y: 0 };
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &[pages_of(&view), vec![top]].concat());
    let top_segment = move |path: &str| (0..STARTS.len()).any(|n| path == segment_path(top, n));
    let server = Server::new(dir.path().to_owned(), top_segment);
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::new(Slots::for_screen(view.size));
    loader.manifest();
    wait_until("the view's own pages draw", || {
        frame(&mut pages, &mut loader, &view, 1_500, Lead::Still);
        pages.waiting() == 0 && !server.held().is_empty()
    });
    assert_eq!(pages.stalled(), 0, "the top page's segment, held, stalls nothing in view");
    server.holding(false);
}

/// Criterion: past halfway between two levels the coarser one draws most of the view, so its
/// pages go first.
#[test]
fn past_halfway_the_coarser_level_goes_first() {
    the_level_drawing_most_goes_first([5_800.0, 4_800.0], 1.8, 1);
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
    let server = Server::new(dir.path().to_owned(), |path| path.ends_with(".seg"));
    let mut loader = Loader::new(&server.url, || {});
    let mut pages = Pages::new(Slots::for_screen(size));
    loader.manifest();

    // One frame asks for the indexes. Drain them without drawing another frame:
    // the seek needs the segment times, not hundreds of decoded keyframes.
    frame(&mut pages, &mut loader, &view, 1_500, Lead::Still);
    wait_until("the view's indexes load", || {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        !loader.busy()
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
        let asked = server.asked();
        away_pages
            .iter()
            .all(|&page| asked.contains(&index_path(page)))
    });
}

/// Decoders at most, natively: one fewer than the cores, up to four.
const DECODERS: usize = 4;

/// A view, the pages and loader showing it, and the segments it fetched that wait for a
/// decoder.
struct Seeked {
    view: Frame,
    dir: tempfile::TempDir,
    pages: Pages,
    loader: Loader,
    fetched: HashSet<Job>,
}

/// A view of level 0 a quarter of the way to level 1, small enough that every page's segment
/// starts fetching at once, seeked to its third second. Returns once every segment fetched
/// (2 of each page, and 3 of those that fit beside them) waits for a decoder, the segment 2s
/// of `last` pages landing after the rest, none yet handed to one.
fn seeked(last: impl Fn(&PageId) -> bool) -> Seeked {
    let camera = Camera { center: [5_000.0, 5_000.0], zoom: 1.0 / 1.25 };
    let view = Frame::new(&camera, [2_400.0, 1_800.0]);
    let in_view = pages_of(&view);
    let level = |l| in_view.iter().filter(|page| page.level == l).count();
    assert!(
        (DECODERS + 1..=32).contains(&level(0)) && level(1) <= 16,
        "{} and {} pages: more than the decoders, fewer than the requests in flight",
        level(0),
        level(1)
    );
    let dir = tempfile::tempdir().unwrap();
    directory(dir.path(), &in_view);
    let held: BTreeSet<String> = in_view.iter().filter(|p| last(p)).map(|&p| segment_path(p, 2)).collect();
    let server = Server::new(dir.path().to_owned(), move |path| held.contains(path));
    let wakes = Arc::new(AtomicUsize::new(0));
    let woken = wakes.clone();
    let mut loader = Loader::new(&server.url, move || {
        woken.fetch_add(1, Ordering::SeqCst);
    });
    let mut pages = Pages::new(Slots::for_screen(view.size));
    loader.manifest();
    wait_until("the view loads", || {
        frame(&mut pages, &mut loader, &view, 1_500, Lead::Still);
        pages.settled() && !loader.busy()
    });

    // Seek to the third second: one frame asks for the segments playing and next, the next
    // fetches them. No more frames run, so what lands waits for a decoder. Each request wakes
    // the player once it lands.
    server.holding(true);
    let (woke, requests, asked) = (wakes.load(Ordering::SeqCst), loader.requests(), server.asked().len());
    for _ in 0..2 {
        frame(&mut pages, &mut loader, &view, 3_500, Lead::Still);
    }
    let (landed, made) = (|| wakes.load(Ordering::SeqCst) - woke, loader.requests() - requests);
    let held = in_view.iter().filter(|p| last(p)).count();
    wait_until("the rest land", || server.held().len() == held && landed() == made - held);
    server.holding(false);
    wait_until("the last land", || landed() == made);
    let jobs: HashMap<String, Job> = in_view
        .iter()
        .flat_map(|&page| (2..4).map(move |n| (segment_path(page, n), Job::Segment(page, n))))
        .collect();
    let fetched = server.asked()[asked..].iter().map(|path| jobs[path].clone()).collect();
    Seeked { view, dir, pages, loader, fetched }
}

/// Criterion: segments fetched go to a decoder in the order the view needs them, not the
/// order they land: the level drawing most of the view decodes first even when its blend
/// partner's segments landed before.
#[test]
fn the_level_drawing_most_decodes_first_whatever_landed_first() {
    let Seeked { dir: _dir, mut loader, .. } = seeked(|page| page.level == 0);
    // The first drain hands each free decoder a segment; the first to return any decoded
    // returns only those, as the drain that does hands out the next.
    let mut decoded = Vec::new();
    wait_until("a segment decodes", || {
        let fetched = loader.drain().into_iter();
        decoded.extend(fetched.filter_map(|f| match f {
            Fetched::Segment(page, n, decoder) => Some((page.level, n, decoder.unwrap().is_some())),
            _ => None,
        }));
        !decoded.is_empty()
    });
    assert!(decoded.iter().all(|&decoded| decoded == (0, 2, true)), "{decoded:?}");
}

/// Criterion: a segment fetched for a view panned away from before a decoder was free for it
/// is dropped, not decoded ahead of the new view.
#[test]
fn segments_fetched_for_a_view_panned_away_from_are_not_decoded() {
    let Seeked { view, dir: _dir, mut pages, mut loader, fetched } = seeked(|_| false);
    let away = Frame::new(&Camera { center: [900_000.0, 900_000.0], zoom: 1.0 / 1.25 }, [2_400.0, 1_800.0]);
    assert!(pages_of(&away).iter().all(|page| !pages_of(&view).contains(page)));
    // This frame's drain hands the free decoders a segment each; its focus is the new view.
    let mut dropped = frame(&mut pages, &mut loader, &away, 3_500, Lead::Still);
    dropped.extend(frame(&mut pages, &mut loader, &away, 3_500, Lead::Still));
    let dropped: HashSet<Job> = dropped.into_iter().filter(|job| fetched.contains(job)).collect();
    assert!(
        dropped.len() >= fetched.len() - DECODERS,
        "{} of the {} fetched dropped",
        dropped.len(),
        fetched.len()
    );
}
