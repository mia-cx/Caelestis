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

/// The page: red, but for the sample at (500, 500), green at its first capture (1,000 ms),
/// blue from an event at 1,500 ms.
fn publish(root: &Path) -> Vec<u8> {
    let encoded = root.join("encoded");
    let page = PageId::new(0, PAGE_AT[0], PAGE_AT[1]);
    let state = |marked: u8| {
        let mut samples = vec![1u8; PAGE_SAMPLES];
        samples[SAMPLE] = marked;
        samples
    };
    let mut writer = SegmentWriter::new(1_000, &state(2), &PALETTE).unwrap();
    writer.push(1_500, &state(3)).unwrap();
    let path = encoded.join(segment_path(page, 0));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, writer.encode().unwrap()).unwrap();
    fs::write(encoded.join(index_path(page)), serde_json::to_vec(&PageIndex { segments: vec![[1_000, 1_500]] }).unwrap()).unwrap();
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: 1_000,
        end_ms: 2_000,
        tiles: TileBounds { x: [PAGE_AT[0]; 2], y: [PAGE_AT[1]; 2] },
        activity: Activity { bucket_ms: 60_000, counts: Vec::new() },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    };
    fs::write(encoded.join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
    let bucket = Bucket {
        endpoint: format!("file://{}", root.join("bucket").display()),
        name: "timelapse".to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    Uploader::new(encoded, bucket).unwrap().upload().unwrap();
    fs::read(root.join("bucket/timelapse").join(MANIFEST)).unwrap()
}

/// The card's frames, read as the Worker reads its ranges: each as RGB with its duration in
/// milliseconds (0 for a still).
fn render(root: &Path, manifest: &[u8], place: Option<Place>, shown: Shown, band: Option<&Band>) -> Vec<(Vec<u8>, u32)> {
    let mut card = Card::new(manifest, place, shown).unwrap();
    let mut rounds = 0;
    loop {
        let wants = card.wants();
        if wants.is_empty() {
            break;
        }
        for at in wants {
            let pack = fs::read(root.join(format!("bucket/timelapse/packs/{}.pack", at.pack))).unwrap();
            card.feed(at.pack, at.offset, &pack[at.offset as usize..(at.offset + at.len) as usize]).unwrap();
        }
        rounds += 1;
    }
    assert_eq!(rounds, 2, "the chunk, then the segment");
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

fn pixel(rgb: &[u8], [x, y]: [u32; 2]) -> [u8; 3] {
    let at = ((y * SIZE[0] + x) * 3) as usize;
    [rgb[at], rgb[at + 1], rgb[at + 2]]
}

/// Criterion: a card shows the link's view at its moment, as the player draws it: centred on
/// the place at its zoom (here 8 pixels a canvas pixel), each pixel the sample under it at
/// that moment; before the timelapse starts, its first capture.
#[test]
fn a_card_shows_the_view_at_the_moment() {
    let root = tempfile::tempdir().unwrap();
    let manifest = publish(root.path());
    // The centre of the marked sample, 8 card pixels to a canvas pixel.
    let centre = [0, 1].map(|i| f64::from(u32::from(PAGE_AT[i]) * PAGE + 500) + 0.5);
    let place = Place::of(&Camera { center: centre, zoom: 8.0 }, 1.0);
    let middle = [SIZE[0] / 2, SIZE[1] / 2];
    for (t, marked) in [(1_200, GREEN), (1_500, BLUE), (0, GREEN)] {
        let frames = render(root.path(), &manifest, Some(place), Shown::At(Some(t)), None);
        let rgb = &frames[0].0;
        assert_eq!(frames.len(), 1, "a still");
        assert_eq!(pixel(rgb, middle), marked, "at {t} ms");
        // Two samples left, still in the page: red.
        assert_eq!(pixel(rgb, [middle[0] - 16, middle[1]]), RED, "at {t} ms");
    }
}

/// Criterion: the band lays over the art at the bottom left and never moves or rescales it:
/// every pixel outside the band's chip is the same with or without it.
#[test]
fn the_band_covers_only_its_corner() {
    let root = tempfile::tempdir().unwrap();
    let manifest = publish(root.path());
    let place = Place::of(&Camera { center: [1_100_500.5, 671_500.5], zoom: 8.0 }, 1.0);
    let bare = &render(root.path(), &manifest, Some(place), Shown::At(None), None)[0].0;
    let band = Band { title: "Berlin, Germany", line: "2026-12-10 14:30 UTC · archive.caelest.is" };
    let banded = &render(root.path(), &manifest, Some(place), Shown::At(None), Some(&band))[0].0;
    let changed: Vec<[u32; 2]> = (0..SIZE[1])
        .flat_map(|y| (0..SIZE[0]).map(move |x| [x, y]))
        .filter(|&at| pixel(bare, at) != pixel(banded, at))
        .collect();
    assert!(!changed.is_empty(), "the band shows");
    assert!(changed.iter().all(|&[x, y]| x < SIZE[0] - 200 && y > SIZE[1] * 2 / 3), "the band stays in the bottom left");
}

/// Criterion: a span plays as a looping animation of the view: each frame the moment it
/// stands for, frames that change nothing merged into the one before, and the frames together
/// lasting the playback (a second here, at 12 frames a second) and one frame's hold at the end.
#[test]
fn a_span_loops_its_moments() {
    let root = tempfile::tempdir().unwrap();
    let manifest = publish(root.path());
    let place = Place::of(&Camera { center: [1_100_500.5, 671_500.5], zoom: 8.0 }, 1.0);
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let frames = render(root.path(), &manifest, Some(place), shown, None);
    let middle = [SIZE[0] / 2, SIZE[1] / 2];
    let colours: Vec<[u8; 3]> = frames.iter().map(|(rgb, _)| pixel(rgb, middle)).collect();
    assert_eq!(colours, [GREEN, BLUE], "the event at 1,500 ms is the only change");
    // 13 frames 83⅓ ms apart: green for the six before 1,500 ms, blue for the seven from it.
    let durations: Vec<u32> = frames.iter().map(|&(_, ms)| ms).collect();
    assert_eq!(durations, [500, 583]);
    assert!(frames.iter().all(|(rgb, _)| pixel(rgb, [middle[0] - 16, middle[1]]) == RED));
}
