//! What a page draws when its own history can't: the pyramid's top page while its level
//! loads, how its first capture appears, and what it draws once its history
//! loads again. Against a format-3 directory read from disk, or served by a test server where
//! a fetch must wait.

mod common;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_codec::pack::{Chunk, PackedManifest, decode_chunk, pack_key};
use wpa_publish::{Bucket, Uploader};
use wpa_player::camera::Camera;
use wpa_player::gpu::Slots;
use wpa_player::loader::{Fetched, Loader};
use common::{Server, wait_until};
use wpa_player::pages::{Beyond, Pages};
use wpa_player::playback::{Direction, Lead};
use wpa_player::view::Frame;
use wpa_pyramid::{PageId, TOP, sample_bytes};

const PALETTE: [[u8; 4]; 3] = [[0, 0, 0, 0], [255, 0, 0, 255], [0, 0, 255, 255]];
const TILES: TileBounds = TileBounds { x: [0, 2047], y: [0, 2047] };
const TOP_PAGE: PageId = PageId { level: TOP, x: 0, y: 0 };

/// Writes `page` with one segment from `start`: a keyframe of samples `1`, then an event at
/// `start + 500` that turns the first sample to `2`.
fn write_page(dir: &Path, page: PageId, start: u64) {
    let sample = sample_bytes(page.level);
    let keyframe = vec![1; PAGE_SAMPLES * sample];
    let mut segment = SegmentWriter::new(start, &keyframe, &PALETTE).unwrap();
    let mut changed = keyframe.clone();
    changed[..sample].fill(2);
    segment.push(start + 500, &changed).unwrap();
    let path = dir.join(segment_path(page, 0));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, segment.encode().unwrap()).unwrap();
    let index = PageIndex { segments: vec![[start, start + 500]] };
    fs::write(dir.join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
}

fn write_manifest(dir: &Path, start_ms: u64) {
    fs::write(dir.join(MANIFEST), serde_json::to_vec(&manifest(start_ms)).unwrap()).unwrap();
}

fn manifest(start_ms: u64) -> Manifest {
    Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms,
        end_ms: 10_000,
        tiles: TILES,
        activity: Activity { bucket_ms: 60_000, counts: Vec::new() },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    }
}

/// The drawing area of [`view_of`]'s views, in physical pixels.
const SCREEN: [f64; 2] = [1_000.0, 1_000.0];

/// Pages drawn into the slot pools the player gives a screen of `size`.
fn pages_for(size: [f64; 2]) -> Pages {
    Pages::new(Slots::for_screen(size))
}

/// A view of level 0 alone, around `page`.
fn view_of(page: PageId) -> Frame {
    let center = [f64::from(page.x) * 1_000.0 + 500.0, f64::from(page.y) * 1_000.0 + 500.0];
    let frame = Frame::new(&Camera { center, zoom: 1.0 }, SCREEN);
    assert_eq!(frame.grids.iter().map(|g| g.level).collect::<Vec<_>>(), [0]);
    frame
}

/// The player's side of the GPU: each page's slot contents as written, and the page table.
#[derive(Default)]
struct Screen {
    pages: HashMap<PageId, Vec<u8>>,
    table: Vec<u32>,
    /// The levels loaded beside the view's; none unless a test names them.
    beyond: Beyond,
}

impl Screen {
    /// One frame at `t`: take in what finished, then draw `frame`.
    fn draw(&mut self, pages: &mut Pages, loader: &mut Loader, frame: &Frame, t: u64) {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        let slots = &mut self.pages;
        self.table = pages.table(frame, None, &self.beyond, TILES, t, Lead::Still, loader, &mut |page, _, rect, bytes| {
            let sample = sample_bytes(page.level);
            let state = slots.entry(page).or_insert_with(|| vec![0; PAGE_SAMPLES * sample]);
            let row = rect.width as usize * sample;
            for (i, line) in bytes.chunks_exact(row).enumerate() {
                let at = ((rect.y as usize + i) * wpa_pyramid::PAGE as usize + rect.x as usize) * sample;
                state[at..at + row].copy_from_slice(line);
            }
        });
    }

    /// Draw frames at `t` until nothing is left to load.
    fn settle(&mut self, pages: &mut Pages, loader: &mut Loader, frame: &Frame, t: u64) {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            self.draw(pages, loader, frame, t);
            if pages.settled() && !loader.busy() {
                return;
            }
            assert!(Instant::now() < deadline, "the view never loads");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    /// The table entry for `page` in `frame`: how many levels up its stand-in is, or `None`
    /// when it draws nothing (see `gpu::entry`).
    fn up(&self, frame: &Frame, page: PageId) -> Option<u32> {
        let at = frame.grids.iter().flat_map(|g| g.pages()).position(|p| p == page).unwrap();
        let entry = self.table[at];
        (entry != 0).then_some(entry >> 16 & 0xff)
    }
}

/// Playing over a change flashes it. Jumping over it, or scrubbing, doesn't, and neither does
/// a page that comes back into view.
#[test]
fn only_what_plays_flashes() {
    let dir = tempfile::tempdir().unwrap();
    let (page, away) = (PageId::new(0, 5, 5), PageId::new(0, 900, 900));
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 1_000);
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let playing = Lead::Ahead(Direction::Forward, 1);
    // The page changes at 1,500.
    screen.settle(&mut pages, &mut loader, &view_of(page), 1_100);
    let first = vec![(0, vec![0])];
    let mut flashed = |view: PageId, t: u64, lead: Lead, jumped: bool| {
        pages.flash(true, jumped);
        pages.table(&view_of(view), None, &Beyond::default(), TILES, t, lead, &mut loader, &mut |_, _, _, _| {});
        pages.take_flashed().changed.into_iter().map(|((pool, _), samples)| (pool, samples)).collect::<Vec<_>>()
    };
    assert_eq!(flashed(page, 1_200, playing, false), []);
    assert_eq!(flashed(page, 1_600, playing, false), first);
    assert_eq!(flashed(page, 1_200, playing, true), [], "a loop starting over");
    assert_eq!(flashed(page, 1_600, playing, false), first);
    assert_eq!(flashed(page, 1_200, Lead::Still, false), [], "scrubbing");
    assert_eq!(flashed(away, 1_300, playing, false), []);
    assert_eq!(flashed(away, 1_600, playing, false), []);
    assert_eq!(flashed(page, 1_700, playing, false), [], "coming back into view");
}

/// A change flashes wherever it falls, also between one segment's last moment and the next one's
/// first.
#[test]
fn a_change_between_segments_flashes() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 1_000);
    // It opens as the first segment ended, but for the fourth sample.
    let mut next = vec![1; PAGE_SAMPLES];
    (next[0], next[3]) = (2, 2);
    let segment = SegmentWriter::new(2_000, &next, &PALETTE).unwrap();
    fs::write(dir.path().join(segment_path(page, 1)), segment.encode().unwrap()).unwrap();
    let index = PageIndex { segments: vec![[1_000, 1_500], [2_000, 2_000]] };
    fs::write(dir.path().join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let view = view_of(page);
    // Still, both segments load.
    screen.settle(&mut pages, &mut loader, &view, 1_600);
    let mut flashed = |t: u64| {
        pages.flash(true, false);
        let playing = Lead::Ahead(Direction::Forward, 10_000);
        pages.table(&view, None, &Beyond::default(), TILES, t, playing, &mut loader, &mut |_, _, _, _| {});
        pages.take_flashed().changed.into_iter().map(|((pool, _), samples)| (pool, samples)).collect::<Vec<_>>()
    };
    assert_eq!(flashed(1_900), []);
    assert_eq!(flashed(2_100), vec![(0, vec![3])]);
    assert_eq!(flashed(2_200), []);
}

/// Criterion: the pyramid's top page loads whatever the view, and a page in view whose own
/// level hasn't loaded yet draws from it rather than nothing, until its own arrives.
#[test]
fn a_page_still_loading_draws_from_the_top_page() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 1_000);
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());

    // Somewhere with no pages of its own: only the top page loads.
    let empty = view_of(PageId::new(0, 1_500, 1_500));
    screen.settle(&mut pages, &mut loader, &empty, 2_000);
    assert!(screen.pages.contains_key(&TOP_PAGE), "the top page is on the GPU");

    // Arriving at the page, its first frame draws it from the top page, TOP levels up.
    let view = view_of(page);
    screen.draw(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(u32::from(TOP)));

    // Once its own level loads, it draws itself.
    screen.settle(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(0));
}

/// The first frame after a handoff must cover the view even with detail still in flight.
#[test]
fn a_new_recording_can_draw_as_soon_as_it_takes_over() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    let view = view_of(page);
    write_manifest(dir.path(), 1_000);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), PageId::new(3, 0, 0), 1_000);
    write_page(dir.path(), page, 1_000);
    let detail = segment_path(page, 0);
    let server = Server::new(dir.path().to_owned(), move |path| path == detail);
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    loader.manifest();
    let mut pages = pages_for(SCREEN);
    let mut screen = Screen::default();
    wait_until("the incoming recording can take over", || {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        pages.prepare_handoff(&view, TILES, 2_000, Lead::Still, &mut loader)
    });
    screen.draw(&mut pages, &mut loader, &view, 2_000);
    server.holding(false);
    assert_eq!(screen.up(&view, page), Some(u32::from(TOP)));
    assert_eq!(screen.pages[&TOP_PAGE][0], 2);
    screen.settle(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(0));
}

/// An unavailable overview must neither clear the old image while detail loads nor
/// leave it on screen forever when the new view has no history.
#[test]
fn a_missing_overview_waits_for_detail_or_a_confirmed_empty_view() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_manifest(dir.path(), 1_000);
    write_page(dir.path(), page, 1_000);
    for (overview, target) in [
        (Err(anyhow::anyhow!("offline")), page),
        (Ok(None), PageId::new(0, 9, 9)),
    ] {
        let view = view_of(target);
        let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
        loader.manifest();
        let mut pages = pages_for(SCREEN);
        let retry = overview.is_err();
        pages.receive(Fetched::Index(TOP_PAGE, overview));
        assert!(!pages.prepare_handoff(&view, TILES, 2_000, Lead::Still, &mut loader));
        assert_eq!(pages.next_frame().is_some(), retry);
        wait_until("detail or an empty view", || {
            for fetched in loader.drain() {
                assert_eq!(pages.receive(fetched), None);
            }
            pages.prepare_handoff(&view, TILES, 2_000, Lead::Still, &mut loader)
        });
        let mut screen = Screen::default();
        screen.draw(&mut pages, &mut loader, &view, 2_000);
        assert_eq!(screen.up(&view, target), (target == page).then_some(0));
    }
}

#[test]
fn confirmed_empty_detail_ends_the_handoff_even_while_the_overview_retries() {
    let dir = tempfile::tempdir().unwrap();
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    let view = view_of(PageId::new(0, 5, 5));
    let mut pages = pages_for(SCREEN);
    pages.receive(Fetched::Index(TOP_PAGE, Err(anyhow::anyhow!("offline"))));
    for page in view.grids[0].pages() {
        pages.receive(Fetched::Index(page, Ok(None)));
    }

    assert!(pages.prepare_handoff(&view, TILES, 2_000, Lead::Still, &mut loader));
    let mut screen = Screen::default();
    screen.draw(&mut pages, &mut loader, &view, 2_000);
    assert!(screen.table.iter().all(|&entry| entry == 0));
    assert!(pages.next_frame().is_some(), "normal drawing still retries the overview");
}

/// A flight destination can consume the entire upload budget with one colour page.
#[test]
fn a_flight_draws_the_visible_fallback_before_the_destination_at_handoff() {
    let dir = tempfile::tempdir().unwrap();
    write_manifest(dir.path(), 1_000);
    for x in [2, 20] {
        write_page(dir.path(), PageId::new(1, x, 2), 1_000);
    }
    let view = |x| Frame::new(&Camera { center: [x, 5_000.0], zoom: 0.5 }, SCREEN);
    let (here, landing) = (view(5_000.0), view(41_000.0));
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let mut pages = pages_for(SCREEN);
    let mut screen = Screen::default();
    for place in [&landing, &here] {
        screen.settle(&mut pages, &mut loader, place, 2_000);
    }
    pages.release_slots();
    assert!(pages.prepare_handoff(&here, TILES, 2_000, Lead::Still, &mut loader));
    let mut uploads = Vec::new();
    let mut fly = || pages.table(
        &here, Some(&landing), &Beyond::default(), TILES, 2_000, Lead::Still, &mut loader,
        &mut |page, _, _, _| uploads.push(page),
    );
    screen.table = fly();
    assert_eq!(screen.up(&here, PageId::new(1, 2, 2)), Some(0));
    fly();
    assert_eq!(uploads, [PageId::new(1, 2, 2), PageId::new(1, 20, 2)]);
}

/// Criterion: the top page is brought to the playhead only in a frame where a page stands in
/// from it, so seeking a loaded view writes nothing of it.
#[test]
fn the_top_page_follows_the_playhead_only_while_it_stands_in() {
    let dir = tempfile::tempdir().unwrap();
    let (here, there) = (PageId::new(0, 5, 5), PageId::new(0, 9, 9));
    for page in [TOP_PAGE, here, there] {
        write_page(dir.path(), page, 1_000);
    }
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let top_first = |screen: &Screen| screen.pages[&TOP_PAGE][0];

    // Loaded before the top page's event at 1.5 s, then past it: nothing stands in.
    let view = view_of(here);
    screen.settle(&mut pages, &mut loader, &view, 1_200);
    screen.draw(&mut pages, &mut loader, &view, 1_800);
    assert_eq!(screen.up(&view, here), Some(0));
    assert_eq!(top_first(&screen), 1, "the top page waits, unseen");

    // A page still loading stands in from it: then it shows the playhead's time.
    let away = view_of(there);
    screen.draw(&mut pages, &mut loader, &away, 1_800);
    assert_eq!(screen.up(&away, there), Some(u32::from(TOP)));
    assert_eq!(top_first(&screen), 2);
}

/// Criterion: the intermediate stand-in is brought to the playhead only in a frame where a
/// page stands in from it, so playing or scrubbing a loaded view writes nothing of it.
#[test]
fn the_stand_in_follows_the_playhead_only_while_it_stands_in() {
    let dir = tempfile::tempdir().unwrap();
    let (here, there) = (PageId::new(0, 1, 1), PageId::new(0, 6, 6));
    let coarse = PageId::new(3, 0, 0);
    for page in [TOP_PAGE, coarse, here, there] {
        write_page(dir.path(), page, 1_000);
    }
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let view = view_of(here);
    let mut pages = pages_for(SCREEN);
    let mut screen = Screen {
        beyond: Beyond { stand_in: view.stand_in(), finer: Vec::new() },
        ..Screen::default()
    };

    // Loaded before the event at 1.5 s, then past it: the view draws itself, so the stand-in waits.
    screen.settle(&mut pages, &mut loader, &view, 1_200);
    assert_eq!(screen.pages[&coarse][0], 1);
    screen.draw(&mut pages, &mut loader, &view, 1_800);
    assert_eq!(screen.up(&view, here), Some(0));
    assert_eq!(screen.pages[&here][0], 2);
    assert_eq!(screen.pages[&coarse][0], 1, "the stand-in waits while unseen");

    // Pan to an unloaded neighbour under the same stand-in: now it stands in and catches up.
    let away = view_of(there);
    screen.draw(&mut pages, &mut loader, &away, 1_800);
    assert_eq!(screen.up(&away, there), Some(3));
    assert_eq!(screen.pages[&coarse][0], 2);
}

/// Criterion: a big seek spreads writes over frames, but every tile shown follows the
/// playhead even when it moves again before those writes finish.
#[test]
fn a_big_seek_spreads_its_writes_over_frames() {
    let dir = tempfile::tempdir().unwrap();
    let view = Frame::new(&Camera { center: [5_000.0, 5_000.0], zoom: 1.0 }, [5_000.0, 5_000.0]);
    assert_eq!(view.grids.iter().map(|g| g.level).collect::<Vec<_>>(), [0]);
    let in_view: Vec<PageId> = view.grids[0].pages().collect();
    // At 1.5 s each tile changes 1 MB, as does the first quarter of the 4 MB top page.
    // One central tile crosses a segment boundary, so its upload uses the fill budget.
    for &page in in_view.iter().chain([&TOP_PAGE]) {
        let mut state = vec![1; PAGE_SAMPLES * sample_bytes(page.level)];
        let mut segment = SegmentWriter::new(1_000, &state, &PALETTE).unwrap();
        state[..PAGE_SAMPLES].fill(2);
        let path = dir.path().join(segment_path(page, 0));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let segments = if page == PageId::new(0, 5, 5) {
            let next = SegmentWriter::new(1_500, &state, &PALETTE).unwrap();
            fs::write(dir.path().join(segment_path(page, 1)), next.encode().unwrap()).unwrap();
            vec![[1_000, 1_000], [1_500, 1_500]]
        } else {
            segment.push(1_500, &state).unwrap();
            vec![[1_000, 1_500]]
        };
        fs::write(path, segment.encode().unwrap()).unwrap();
        let index = PageIndex { segments };
        fs::write(dir.path().join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    }
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(view.size), Screen::default());
    screen.settle(&mut pages, &mut loader, &view, 1_200);
    assert!(in_view.len() > 20, "{} pages: more than one frame's 16 MiB", in_view.len());

    // Up to 16 MB of changed rows plus the one whole tile.
    let turned = |screen: &Screen| in_view.iter().filter(|page| screen.pages[page][0] == 2).count();
    let mut frames = Vec::new();
    while turned(&screen) < in_view.len() {
        let before = turned(&screen);
        screen.draw(&mut pages, &mut loader, &view, 1_800);
        frames.push(turned(&screen) - before);
        assert!(frames.len() <= in_view.len(), "never catches up: {frames:?}");
    }
    assert!(frames.iter().all(|&n| (1..=17).contains(&n)), "pages per frame: {frames:?}");
    assert!(frames.len() > 1, "spread over frames: {frames:?}");

    // Keep scrubbing across the change. Every displayed frame should show one moment.
    for t in [1_200, 1_800, 1_100, 1_900] {
        screen.draw(&mut pages, &mut loader, &view, t);
        for &page in &in_view {
            let shown = match screen.up(&view, page) {
                Some(0) => page,
                Some(up) if up == u32::from(TOP) => TOP_PAGE,
                other => panic!("unexpected source for {page:?}: {other:?}"),
            };
            assert_eq!(screen.pages[&shown][0], if t < 1_500 { 1 } else { 2 }, "{page:?} at {t}");
        }
    }
    screen.settle(&mut pages, &mut loader, &view, 1_200);
    assert!(in_view.iter().all(|&page| screen.up(&view, page) == Some(0)));
    assert_eq!(turned(&screen), 0);
}

/// A slow segment must not keep an old tile in front of a current stand-in.
#[test]
fn scrubbing_past_a_loading_segment_shows_the_playhead() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    let view = view_of(page);
    let stand_in = view.stand_in().unwrap();
    let coarse = PageId::new(3, 0, 0);
    for shown in [TOP_PAGE, coarse, page] {
        write_page(dir.path(), shown, 1_000);
    }
    let next = SegmentWriter::new(2_000, &vec![2; PAGE_SAMPLES], &PALETTE).unwrap();
    let held = segment_path(page, 1);
    fs::write(dir.path().join(&held), next.encode().unwrap()).unwrap();
    let index = PageIndex { segments: vec![[1_000, 1_500], [2_000, 2_000]] };
    fs::write(dir.path().join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    write_manifest(dir.path(), 1_000);
    let server = Server::new(dir.path().to_owned(), move |path| path == held);
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    loader.manifest();
    let mut pages = Pages::default();
    let mut screen = Screen { beyond: Beyond { stand_in: Some(stand_in), finer: Vec::new() }, ..Screen::default() };
    wait_until("the first segment draws while the next is in flight", || {
        screen.draw(&mut pages, &mut loader, &view, 1_000);
        screen.up(&view, page) == Some(0) && screen.pages.contains_key(&coarse) && !server.held().is_empty()
    });
    screen.draw(&mut pages, &mut loader, &view, 2_000);
    server.holding(false);
    assert_eq!(screen.up(&view, page), Some(3));
    assert_eq!(screen.pages[&coarse][0], 2);
    screen.settle(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(0));
    assert_eq!(screen.pages[&page][0], 2);
}

/// Playback can fetch an upcoming first image without displaying it a frame early.
#[test]
fn playback_has_the_first_capture_ready_when_it_appears() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 3_000);
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let view = view_of(page);
    screen.settle(&mut pages, &mut loader, &view, 2_500);

    wait_until("forward look-ahead settles", || {
        for fetched in loader.drain() {
            assert_eq!(pages.receive(fetched), None);
        }
        screen.table = pages.table(&view, None, &screen.beyond, TILES, 2_500, Lead::Ahead(Direction::Forward, 500),
            &mut loader, &mut |_, _, _, _| {});
        assert_eq!(screen.up(&view, page), None);
        !loader.busy()
    });
    screen.draw(&mut pages, &mut loader, &view, 3_000);
    assert_eq!(screen.up(&view, page), Some(0), "the first frame draws at full resolution");
}

/// A tile first painted after the museum started stays blank on a backward seek.
#[test]
fn a_live_page_is_blank_before_its_first_capture() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    // The timelapse starts at 1 s; this page's history, and the top page's, at 3 s.
    write_page(dir.path(), TOP_PAGE, 3_000);
    write_page(dir.path(), page, 3_000);
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let view = view_of(page);

    screen.settle(&mut pages, &mut loader, &view, 1_000);
    assert_eq!(screen.up(&view, page), None);
    assert!(!screen.pages.contains_key(&TOP_PAGE));

    // After its event, the first sample changed.
    screen.settle(&mut pages, &mut loader, &view, 3_600);
    assert_eq!(screen.up(&view, page), Some(0));
    assert_eq!(screen.pages[&page][0], 2);
    assert!(screen.pages[&page][1..].iter().all(|&b| b == 1));
    screen.draw(&mut pages, &mut loader, &view, 2_999);
    assert_eq!(screen.up(&view, page), None);
}

/// A historical page must disappear again on a backward seek even with its slot populated.
#[test]
fn historical_artwork_appears_only_from_its_first_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 3_000);
    let mut manifest = manifest(1_000);
    manifest.source = Some(wpa_codec::manifest::Provenance {
        name: "Snapshots".into(), url: String::new(), maintainer: String::new(),
        maintainer_url: String::new(), note: String::new(),
    }.into());
    fs::write(dir.path().join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let view = view_of(page);

    screen.settle(&mut pages, &mut loader, &view, 2_999);
    assert_eq!(screen.up(&view, page), None);
    screen.settle(&mut pages, &mut loader, &view, 3_000);
    assert_eq!(screen.up(&view, page), Some(0));
    assert_eq!(screen.pages[&page][0], 1);
    screen.draw(&mut pages, &mut loader, &view, 2_999);
    assert_eq!(screen.up(&view, page), None);
}

/// Criterion: a page whose decoders were dropped while it was out of view, coming back,
/// draws its state at the playhead, not what its slot held when it left.
#[test]
fn a_page_back_in_view_draws_the_playhead_once_its_history_loads_again() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    write_page(dir.path(), TOP_PAGE, 1_000);
    write_page(dir.path(), page, 1_000);
    write_manifest(dir.path(), 1_000);
    let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
    loader.manifest();
    let (mut pages, mut screen) = (pages_for(SCREEN), Screen::default());
    let view = view_of(page);
    screen.settle(&mut pages, &mut loader, &view, 1_000);
    assert_eq!(screen.pages[&page][0], 1, "its keyframe");

    // Away long enough for its decoders to be dropped, then back after its event.
    let away = view_of(PageId::new(0, 1_500, 1_500));
    for _ in 0..1_500 {
        screen.draw(&mut pages, &mut loader, &away, 1_000);
    }
    screen.settle(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(0));
    assert_eq!(screen.pages[&page][0], 2, "its state after the event");
}

/// The snapshot honours the archive cut, draws without history, and cannot
/// replace earlier frames. Damage to the optional copy falls back to history.
#[test]
fn current_image_is_independent_of_the_recording() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(6, 0, 0);
    write_manifest(dir.path(), 1_000);
    let mut state = vec![0; PAGE_SAMPLES * 4];
    for (i, pixel) in state.chunks_exact_mut(4).enumerate() {
        pixel[3] = (i.wrapping_mul(2654435761) >> 17) as u8;
    }
    let mut segment = SegmentWriter::new(1_000, &state, &[]).unwrap();
    state.fill(255);
    segment.push(2_000, &state).unwrap();
    state.fill(0);
    segment.push(11_000, &state).unwrap();
    let path = dir.path().join(segment_path(page, 0));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, segment.encode().unwrap()).unwrap();
    let index = PageIndex { segments: vec![[1_000, 11_000]] };
    fs::write(dir.path().join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    let bucket = Bucket::with_env_keys(&format!("file://{}", dir.path().display()), "published").unwrap();
    let root = bucket.directory().unwrap();
    let uploader = Uploader::new(dir.path().to_owned(), bucket).unwrap().with_shards(vec![dir.path().to_owned()]);
    uploader.upload().unwrap();
    assert_eq!(uploader.upload().unwrap().bytes, 0);
    let manifest: PackedManifest = serde_json::from_slice(&fs::read(root.join(MANIFEST)).unwrap()).unwrap();
    let at = manifest.chunk(page).unwrap();
    let bytes = fs::read(root.join(pack_key(at.pack))).unwrap();
    let chunk: Chunk = decode_chunk(&bytes[at.offset as usize..][..at.len as usize]).unwrap();
    let image = chunk.pages[0].latest.expect("a compact image of the visible state");
    let recording = chunk.pages[0].segments[0].at;
    let view = Frame::new(&Camera { center: [32_000.0; 2], zoom: 1.0 / 64.0 }, [600.0; 2]);
    for broken in [recording, image] {
        let file = root.join(pack_key(broken.pack));
        let original = fs::read(&file).unwrap();
        let mut damaged = original.clone();
        damaged[broken.offset as usize] = 0;
        fs::write(&file, damaged).unwrap();
        let mut loader = Loader::new(root.to_str().unwrap(), || {});
        loader.manifest();
        let mut pages = Pages::default();
        let mut pixels = None;
        let mut errors = Vec::new();
        let beyond = Beyond { stand_in: view.stand_in(), finer: Vec::new() };
        wait_until("latest visible frame", || {
            errors.extend(loader.drain().into_iter().filter_map(|f| pages.receive(f)));
            pages.table(&view, None, &beyond, TILES, 10_000, Lead::Still, &mut loader, &mut |_, _, _, bytes| {
                pixels = Some(bytes[3]);
            });
            pixels.is_some()
        });
        assert_eq!(pixels, Some(255), "the future transparent state must stay hidden");
        assert_eq!(errors.len(), usize::from(broken == image), "{errors:?}");
        let mut screen = Screen { beyond, ..Screen::default() };
        if broken == recording {
            // Seek before the preview without letting the recording arrive.
            screen.table = pages.table(&view, None, &screen.beyond, TILES, 1_000, Lead::Still, &mut loader, &mut |_, _, _, _| {});
            assert_eq!(screen.up(&view, page), None, "the newer preview must disappear on the first frame");
            draw_regional_preview_without_overview(root.to_str().unwrap(), page);
        }
        fs::write(file, original).unwrap();
        screen.settle(&mut pages, &mut loader, &view, 1_000);
        assert_eq!(screen.pages[&page][3], 0);
    }
}

/// At a closer zoom the same preview is the only available fallback. Hold
/// detail responses while the regional recording is damaged and the top absent.
fn draw_regional_preview_without_overview(root: &str, region: PageId) {
    let view = Frame::new(&Camera { center: [28_000.0; 2], zoom: 1.0 / 8.0 }, [600.0; 2]);
    let mut screen = Screen { beyond: Beyond { stand_in: view.stand_in(), finer: Vec::new() }, ..Screen::default() };
    let mut pages = Pages::default();
    let mut loader = Loader::new(root, || {});
    loader.manifest();
    pages.receive(Fetched::Index(TOP_PAGE, Ok(None)));
    wait_until("regional preview covers pending detail", || {
        for fetched in loader.drain() {
            if matches!(fetched, Fetched::Index(page, _) if page.level < region.level) {
                continue;
            }
            assert_eq!(pages.receive(fetched), None);
        }
        screen.table = pages.table(&view, None, &screen.beyond, TILES, 10_000, Lead::Still, &mut loader, &mut |_, _, _, _| {});
        screen.up(&view, PageId::new(3, 3, 3)) == Some(3)
    });
    pages.release_slots();
    // A paused switch can use the preview, even while flying to a different zoom.
    let landing = view_of(PageId::new(0, 5, 5));
    let beyond = Beyond { stand_in: landing.stand_in(), finer: Vec::new() };
    assert!(pages.prepare_handoff(&view, TILES, 10_000, Lead::Still, &mut loader));
    screen.table = pages.table(&view, Some(&landing), &beyond, TILES, 10_000, Lead::Still, &mut loader, &mut |_, _, _, _| {});
    assert_eq!(screen.up(&view, PageId::new(3, 3, 3)), Some(3), "paused handoff lost its regional preview");
    pages.release_slots();
    let playing = Lead::Ahead(Direction::Backward, 500);
    assert!(!pages.prepare_handoff(&view, TILES, 10_000, playing, &mut loader),
        "playback must keep the outgoing image while only a paused preview is ready");
}

/// Criterion: a page whose segment is still loading draws from the stand-in three levels up
/// once that has loaded, not from the top page's one pixel, and from itself once it lands.
#[test]
fn a_page_still_loading_draws_from_the_stand_in_three_levels_up() {
    for overview in [true, false] {
        draw_while_detail_is_held(overview);
    }
}

fn draw_while_detail_is_held(overview: bool) {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 5, 5);
    let view = view_of(page);
    let stand_in = view.stand_in().unwrap();
    assert_eq!(stand_in.level, 3);
    for shown in [TOP_PAGE, PageId::new(3, 0, 0), page] {
        write_page(dir.path(), shown, 1_000);
    }
    write_manifest(dir.path(), 1_000);
    let held = segment_path(page, 0);
    let server = Server::new(dir.path().to_owned(), move |path| path == held);
    server.holding(true);
    let mut loader = Loader::new(&server.url, || {});
    loader.manifest();
    let mut pages = Pages::default();
    if !overview {
        pages.receive(Fetched::Index(TOP_PAGE, Ok(None)));
    }
    let mut screen = Screen { beyond: Beyond { stand_in: Some(stand_in), finer: Vec::new() }, ..Screen::default() };

    wait_until("the stand-in draws", || {
        screen.draw(&mut pages, &mut loader, &view, 2_000);
        screen.up(&view, page) == Some(3)
    });
    server.holding(false);
    screen.settle(&mut pages, &mut loader, &view, 2_000);
    assert_eq!(screen.up(&view, page), Some(0));
}

/// Criterion: the level below the view loads ahead around where a zoom in lands, so the
/// first frame zoomed in draws the page there itself; without it, the page stands in from
/// its parent.
#[test]
fn zooming_in_lands_on_pages_loaded_ahead() {
    let dir = tempfile::tempdir().unwrap();
    let page = PageId::new(0, 10, 10);
    for shown in [TOP_PAGE, page.parent().unwrap(), page] {
        write_page(dir.path(), shown, 1_000);
    }
    write_manifest(dir.path(), 1_000);
    // Levels 1 and 2 over the page, then zoomed in 2× on the centre, level 0 alone.
    let center = [10_500.0, 10_500.0];
    let out = Frame::new(&Camera { center, zoom: 0.5 }, [1_000.0, 1_000.0]);
    let into = Frame::new(&Camera { center, zoom: 1.0 }, [1_000.0, 1_000.0]);
    assert_eq!(out.grids[0].level, 1);

    for (finer, up) in [(out.finer(None), 0), (Vec::new(), 1)] {
        let mut loader = Loader::new(dir.path().to_str().unwrap(), || {});
        loader.manifest();
        let mut pages = Pages::default();
        let mut screen = Screen { beyond: Beyond { stand_in: None, finer }, ..Screen::default() };
        screen.settle(&mut pages, &mut loader, &out, 2_000);
        screen.beyond = Beyond::default();
        screen.draw(&mut pages, &mut loader, &into, 2_000);
        assert_eq!(screen.up(&into, page), Some(up));
    }
}
