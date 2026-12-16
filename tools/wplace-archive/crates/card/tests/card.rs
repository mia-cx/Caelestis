//! A card read from a timelapse as the publisher packs it, the way the Worker reads it: the
//! manifest, then each byte range the card wants.

use std::fs;
use std::path::Path;

use image_webp::WebPDecoder;
use wpa_card::{Band, Card, SIZE, Shown};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_publish::{Bucket, Uploader};
use wpa_pyramid::{PAGE, PageId};
use wpa_view::Place;
use wpa_view::camera::Camera;

const PALETTE: [[u8; 4]; 4] = [[0, 0, 0, 0], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];
/// The page drawn, and the sample in it that changes.
const PAGE_AT: [u16; 2] = [1100, 671];
const SAMPLE: usize = 500 * PAGE as usize + 500;

/// A timelapse of one page, published to the bucket's destination `name`: `fill`, but for
/// the sample at (500, 500), `[before, after]` (palette indices) from its first capture at
/// `times[0]` and from an event at `times[1]`; it ends at `times[2]`.
fn publish(root: &Path, name: &str, times: [u64; 3], fill: u8, [before, after]: [u8; 2]) -> Vec<u8> {
    let encoded = root.join(format!("encoded-{name}"));
    let page = PageId::new(0, PAGE_AT[0], PAGE_AT[1]);
    let state = |marked: u8| {
        let mut samples = vec![fill; PAGE_SAMPLES];
        samples[SAMPLE] = marked;
        samples
    };
    let mut writer = SegmentWriter::new(times[0], &state(before), &PALETTE).unwrap();
    writer.push(times[1], &state(after)).unwrap();
    let path = encoded.join(segment_path(page, 0));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, writer.encode().unwrap()).unwrap();
    fs::write(encoded.join(index_path(page)), serde_json::to_vec(&PageIndex { segments: vec![[times[0], times[1]]] }).unwrap()).unwrap();
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: times[0],
        end_ms: times[2],
        tiles: TileBounds { x: [PAGE_AT[0]; 2], y: [PAGE_AT[1]; 2] },
        activity: Activity { bucket_ms: 60_000, counts: Vec::new() },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    };
    fs::write(encoded.join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
    let bucket = Bucket {
        endpoint: format!("file://{}", root.join("bucket").display()),
        name: name.to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    Uploader::new(encoded, bucket).unwrap().upload().unwrap();
    fs::read(root.join("bucket").join(name).join(MANIFEST)).unwrap()
}

/// The live timelapse: red, but for the marked sample, green at its first capture (1,000 ms),
/// blue from an event at 1,500 ms; it ends at 2,000 ms.
fn live(root: &Path) -> Vec<u8> {
    publish(root, "live", [1_000, 1_500, 2_000], 1, [2, 3])
}

/// The card's frames, read from the bucket's destinations `names` (the chain, oldest first) as
/// the Worker reads its ranges: each as RGB with its duration in milliseconds (0 for a still).
fn render(root: &Path, names: &[&str], manifests: &[&[u8]], place: Option<Place>, shown: Shown, band: Option<&Band>) -> Vec<(Vec<u8>, u32)> {
    let mut card = Card::new(manifests, place, shown).unwrap();
    loop {
        let wants = card.wants();
        if wants.is_empty() {
            break;
        }
        for want in wants {
            let at = want.at;
            let pack = fs::read(root.join(format!("bucket/{}/packs/{}.pack", names[want.source], at.pack))).unwrap();
            card.feed(want.source, at.pack, at.offset, &pack[at.offset as usize..(at.offset + at.len) as usize]).unwrap();
        }
    }
    let file = card.render(band).unwrap();
    let mut decoder = WebPDecoder::new(std::io::Cursor::new(file)).unwrap();
    assert_eq!(decoder.dimensions(), (SIZE[0], SIZE[1]));
    let channels = decoder.output_buffer_size().unwrap() / (SIZE[0] * SIZE[1]) as usize;
    let mut buffer = vec![0; decoder.output_buffer_size().unwrap()];
    let rgb = |buffer: &[u8]| -> Vec<u8> { buffer.chunks(channels).flat_map(|p| [p[0], p[1], p[2]]).collect() };
    if !decoder.is_animated() {
        decoder.read_image(&mut buffer).unwrap();
        return vec![(rgb(&buffer), 0)];
    }
    (0..decoder.num_frames())
        .map(|_| {
            let duration = decoder.read_frame(&mut buffer).unwrap();
            (rgb(&buffer), duration)
        })
        .collect()
}

/// The place centred on the middle of the marked sample, 8 card pixels to a canvas pixel.
fn marked_place() -> Place {
    let centre = [0, 1].map(|i| f64::from(u32::from(PAGE_AT[i]) * PAGE + 500) + 0.5);
    Place::of(&Camera { center: centre, zoom: 8.0 }, 1.0)
}

const MIDDLE: [u32; 2] = [SIZE[0] / 2, SIZE[1] / 2];
/// Two samples left of the marked one, still in the page.
const BESIDE: [u32; 2] = [SIZE[0] / 2 - 16, SIZE[1] / 2];

fn pixel(rgb: &[u8], [x, y]: [u32; 2]) -> [u8; 3] {
    let at = ((y * SIZE[0] + x) * 3) as usize;
    [rgb[at], rgb[at + 1], rgb[at + 2]]
}

/// Criterion: a card shows the link's view at its moment, as the player draws it: centred on
/// the place at its zoom, each pixel the sample under it at that moment; before the timelapse
/// starts, its first capture.
#[test]
fn a_card_shows_the_view_at_the_moment() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    for (t, marked) in [(1_200, GREEN), (1_500, BLUE), (0, GREEN)] {
        let frames = render(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(t)), None);
        assert_eq!(frames.len(), 1, "a still");
        assert_eq!(pixel(&frames[0].0, MIDDLE), marked, "at {t} ms");
        assert_eq!(pixel(&frames[0].0, BESIDE), RED, "at {t} ms");
    }
}

/// Criterion: before the live timelapse starts, a card shows the older history chained before
/// it, as the player plays the two: its moments as it captured them, and in the gap between
/// the two its last; from the live timelapse's start, the live one.
#[test]
fn before_the_live_timelapse_a_card_shows_the_older_history() {
    let root = tempfile::tempdir().unwrap();
    // Blue, the marked sample red from 100 ms and green from 300 ms; it ends at 500 ms.
    let older = publish(root.path(), "older", [100, 300, 500], 3, [1, 2]);
    let live = live(root.path());
    for (t, marked, beside) in [(200, RED, BLUE), (400, GREEN, BLUE), (700, GREEN, BLUE), (1_200, GREEN, RED)] {
        let shown = Shown::At(Some(t));
        let frames = render(root.path(), &["older", "live"], &[&older, &live], Some(marked_place()), shown, None);
        assert_eq!(pixel(&frames[0].0, MIDDLE), marked, "at {t} ms");
        assert_eq!(pixel(&frames[0].0, BESIDE), beside, "at {t} ms");
    }
}

/// Criterion: the band lays over the art at the bottom left and never moves or rescales it:
/// every pixel outside the band's chip is the same with or without it.
#[test]
fn the_band_covers_only_its_corner() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let place = Place::of(&Camera { center: [1_100_500.5, 671_500.5], zoom: 8.0 }, 1.0);
    let still = |band| render(root.path(), &["live"], &[&manifest], Some(place), Shown::At(None), band).remove(0).0;
    let bare = still(None);
    let band = Band { title: "Berlin, Germany", line: "2026-12-10 14:30 UTC · archive.caelest.is" };
    let banded = still(Some(&band));
    let changed: Vec<[u32; 2]> = (0..SIZE[1])
        .flat_map(|y| (0..SIZE[0]).map(move |x| [x, y]))
        .filter(|&at| pixel(&bare, at) != pixel(&banded, at))
        .collect();
    assert!(!changed.is_empty(), "the band shows");
    assert!(changed.iter().all(|&[x, y]| x < SIZE[0] - 200 && y > SIZE[1] * 2 / 3), "the band stays in the bottom left");
}

/// Criterion: a span plays as a looping animation of the view: each frame the moment it
/// stands for, frames that change nothing merged into the one before, and the frames together
/// lasting the playback (a second here, at 12 frames a second) and one frame's hold at the end.
/// Its last frame is the still of the span's end.
#[test]
fn a_span_loops_its_moments() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let frames = render(root.path(), &["live"], &[&manifest], Some(marked_place()), shown, None);
    let colours: Vec<[u8; 3]> = frames.iter().map(|(rgb, _)| pixel(rgb, MIDDLE)).collect();
    assert_eq!(colours, [GREEN, BLUE], "the event at 1,500 ms is the only change");
    // 13 frames 83⅓ ms apart: green for the six before 1,500 ms, blue for the seven from it.
    let durations: Vec<u32> = frames.iter().map(|&(_, ms)| ms).collect();
    assert_eq!(durations, [500, 583]);
    let end = render(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(2_000)), None);
    assert!(frames.last().unwrap().0 == end[0].0, "the last frame is the end's still");
}
