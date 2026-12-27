//! A card read from a timelapse as the publisher packs it, the way the Worker reads it: the
//! manifest, then each byte range the card wants.

use std::fs;
use std::path::Path;

use image_webp::WebPDecoder;
use wpa_card::{Card, Limits, SIZE, Shown, Theme};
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

/// A page of `fill` (palette indices), but for the sample at (500, 500), `marked`.
fn marked(fill: u8, marked: u8) -> Vec<u8> {
    let mut samples = vec![fill; PAGE_SAMPLES];
    samples[SAMPLE] = marked;
    samples
}

/// A timelapse of one page, published to the bucket's destination `name`: the page `before`
/// from its first capture at `times[0]`, and `after` from an event at `times[1]`; it ends at
/// `times[2]`.
fn publish(root: &Path, name: &str, times: [u64; 3], [before, after]: [&[u8]; 2]) -> Vec<u8> {
    let encoded = root.join(format!("encoded-{name}"));
    let page = PageId::new(0, PAGE_AT[0], PAGE_AT[1]);
    let mut writer = SegmentWriter::new(times[0], before, &PALETTE).unwrap();
    writer.push(times[1], after).unwrap();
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
    publish(root, "live", [1_000, 1_500, 2_000], [&marked(1, 2), &marked(1, 3)])
}

/// The card's WebP file, read from the bucket's destinations `names` (the chain, oldest first)
/// as the Worker reads its ranges.
fn draw(root: &Path, names: &[&str], manifests: &[&[u8]], place: Option<Place>, shown: Shown) -> Vec<u8> {
    let mut card = Card::new(manifests, place, shown).unwrap();
    render(root, names, &mut card)
}

fn render(root: &Path, names: &[&str], card: &mut Card) -> Vec<u8> {
    loop {
        let wants = card.wants();
        if wants.is_empty() {
            match card.render().unwrap() {
                Some(file) => return file,
                None => continue,
            }
        }
        for want in wants {
            let at = want.at;
            let pack = fs::read(root.join(format!("bucket/{}/packs/{}.pack", names[want.source], at.pack))).unwrap();
            card.feed(want.source, at.pack, at.offset, &pack[at.offset as usize..(at.offset + at.len) as usize]).unwrap();
        }
    }
}

/// A selection fills the map right to its bottom edge. The street credit must travel
/// with the file without covering that edge, including on later animation frames.
#[test]
fn street_credit_sits_below_the_whole_view() {
    let root = tempfile::tempdir().unwrap();
    // The sample at the centre changes from bare land to painted blue.
    let manifest = publish(root.path(), "live", [1_000, 1_500, 2_000], [&marked(1, 0), &marked(1, 3)]);
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let mut card = Card::new(&[&manifest], Some(marked_place()), shown).unwrap();
    card.street_tile(&[], 0.0, 0.0, 1920.0).unwrap();
    let file = render(root.path(), &["live"], &mut card);
    let mut decoder = WebPDecoder::new(std::io::Cursor::new(file)).unwrap();
    assert_eq!(decoder.dimensions(), (1920, 1128));
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    let mut banner = Vec::new();
    for (delay, colour) in [(1_000, [24, 21, 19]), (5_000, BLUE)] {
        assert_eq!(decoder.read_frame(&mut pixels).unwrap(), delay);
        let (map, credit) = pixels.split_at(1920 * 1080 * 4);
        let centre = (540 * 1920 + 960) * 4;
        assert_eq!(map[centre..centre + 3], colour);
        assert_eq!(&map[map.len() - 4..], &[255, 0, 0, 255]);
        assert!(credit.chunks_exact(4).any(|p| p != &credit[..4]));
        if banner.is_empty() {
            banner.extend_from_slice(credit);
        } else {
            assert!(banner == credit);
        }
    }
}

/// The frames of `file`, a card's: each as RGB with its duration in milliseconds (0 for a
/// still).
fn decode(file: Vec<u8>) -> Vec<(Vec<u8>, u32)> {
    let mut decoder = WebPDecoder::new(std::io::Cursor::new(file)).unwrap();
    // Even without streets, the full HD view is followed by the canvas credit.
    let (width, height) = decoder.dimensions();
    assert_eq!((width, height), (1920, 1128));
    let channels = decoder.output_buffer_size().unwrap() / (width * height) as usize;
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
        let frames = decode(draw(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(t))));
        assert_eq!(frames.len(), 1, "a still");
        assert_eq!(pixel(&frames[0].0, MIDDLE), marked, "at {t} ms");
        assert_eq!(pixel(&frames[0].0, BESIDE), RED, "at {t} ms");
    }
}

/// Criterion: the theme recolours what isn't art: the background through unpainted canvas and
/// the credits. Painted pixels stay as they were painted.
#[test]
fn a_theme_changes_everything_but_the_art() {
    let root = tempfile::tempdir().unwrap();
    // Red all around an unpainted sample.
    let manifest = publish(root.path(), "live", [1_000, 1_500, 2_000], [&marked(1, 0), &marked(1, 3)]);
    for (theme, background, surface) in [
        (Theme::Night, [0x14, 0x15, 0x18], [0x1b, 0x1c, 0x20]),
        (Theme::Day, [0xe6, 0xe7, 0xea], [0xfb, 0xfb, 0xfc]),
    ] {
        let mut card = Card::new(&[&manifest], Some(marked_place()), Shown::At(Some(1_200))).unwrap().with_theme(theme);
        let frames = decode(render(root.path(), &["live"], &mut card));
        assert_eq!(pixel(&frames[0].0, MIDDLE), background, "{theme:?} unpainted canvas");
        assert_eq!(pixel(&frames[0].0, BESIDE), RED, "{theme:?} art");
        assert_eq!(pixel(&frames[0].0, [0, SIZE[1]]), surface, "{theme:?} credits");
    }
}

/// Criterion: before the live timelapse starts, a card shows the older history chained before
/// it, as the player plays the two: its moments as it captured them, and in the gap between
/// the two its last; from the live timelapse's start, the live one.
#[test]
fn before_the_live_timelapse_a_card_shows_the_older_history() {
    let root = tempfile::tempdir().unwrap();
    // Blue, the marked sample red from 100 ms and green from 300 ms; it ends at 500 ms.
    let older = publish(root.path(), "older", [100, 300, 500], [&marked(3, 1), &marked(3, 2)]);
    let live = live(root.path());
    for (t, marked, beside) in [(200, RED, BLUE), (400, GREEN, BLUE), (700, GREEN, BLUE), (1_200, GREEN, RED)] {
        let shown = Shown::At(Some(t));
        let frames = decode(draw(root.path(), &["older", "live"], &[&older, &live], Some(marked_place()), shown));
        assert_eq!(pixel(&frames[0].0, MIDDLE), marked, "at {t} ms");
        assert_eq!(pixel(&frames[0].0, BESIDE), beside, "at {t} ms");
    }
}

/// Criterion: a span plays as a looping animation of the view: each frame the moment it
/// stands for, frames that change nothing merged into the one before, and a pause at each end.
/// Its last frame is the still of the span's end.
#[test]
fn a_span_loops_its_moments() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let frames = decode(draw(root.path(), &["live"], &[&manifest], Some(marked_place()), shown));
    let colours: Vec<[u8; 3]> = frames.iter().map(|(rgb, _)| pixel(rgb, MIDDLE)).collect();
    assert_eq!(colours, [GREEN, BLUE], "the event at 1,500 ms is the only change");
    // Both colours would last less than a second at this speed.
    let durations: Vec<u32> = frames.iter().map(|&(_, ms)| ms).collect();
    assert_eq!(durations, [1_000, 5_000]);
    let end = decode(draw(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(2_000))));
    assert!(frames.last().unwrap().0 == end[0].0, "the last frame is the end's still");
}

/// Flashing, a change turns white, then fades to its colour, and the animation still ends on the
/// span's last moment.
#[test]
fn a_change_flashes_in_the_animation() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let mut card = Card::new(&[&manifest], Some(marked_place()), shown).unwrap().with_flash(true);
    let frames = decode(render(root.path(), &["live"], &mut card));
    let colours: Vec<[u8; 3]> = frames.iter().map(|(rgb, _)| pixel(rgb, MIDDLE)).collect();
    assert_eq!(colours[..2], [GREEN, [255; 3]]);
    assert_eq!(colours.last(), Some(&BLUE));
    // Blue has no red of its own: the white leaving it.
    assert!(colours[1..].windows(2).all(|pair| pair[0][0] > pair[1][0]), "{colours:?}");
    let end = decode(draw(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(2_000))));
    assert!(frames.last().unwrap().0 == end[0].0, "the last frame is the end's still");
}

/// An animation too large for a file is drawn at half the size, and one still too large, or with
/// more history than there is memory for, is the still of the span's end.
#[test]
fn an_animation_over_its_limits_gives_way() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 };
    let within = |limits: Limits| {
        let mut card = Card::new(&[&manifest], Some(marked_place()), shown).unwrap().with_limits(limits);
        render(root.path(), &["live"], &mut card)
    };
    let full = within(Limits::default());
    let half = within(Limits { file: full.len() - 1, ..Limits::default() });
    let mut decoder = WebPDecoder::new(std::io::Cursor::new(&half)).unwrap();
    assert_eq!(decoder.dimensions(), (960, 564));
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    for colour in [GREEN, BLUE] {
        decoder.read_frame(&mut pixels).unwrap();
        let middle = (270 * 960 + 480) * 4;
        assert_eq!(pixels[middle..middle + 3], colour);
    }
    let end = draw(root.path(), &["live"], &[&manifest], Some(marked_place()), Shown::At(Some(2_000)));
    assert!(within(Limits { file: half.len() - 1, ..Limits::default() }) == end);
    assert!(within(Limits { segments: 0, ..Limits::default() }) == end);
}

/// A span played over ten minutes steps a second and more at a time, which would hold a flash
/// white that long: it plays without.
#[test]
fn a_long_animation_does_not_flash() {
    let root = tempfile::tempdir().unwrap();
    let manifest = live(root.path());
    let shown = Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 / 600.0 };
    let mut card = Card::new(&[&manifest], Some(marked_place()), shown).unwrap().with_flash(true);
    let flashing = render(root.path(), &["live"], &mut card);
    assert!(flashing == draw(root.path(), &["live"], &[&manifest], Some(marked_place()), shown));
}

/// Criterion: a frame costs what changed in it, not the area its changes span. Two samples at
/// opposite corners of a detailed view change at once; the animation's frame of them adds a
/// small part of a still's bytes, and still shows the view exactly as at that moment.
#[test]
fn changes_far_apart_cost_what_changed() {
    let root = tempfile::tempdir().unwrap();
    // Every sample one of the three colours, at random, as busy art is.
    let mut seed = 1u32;
    let before: Vec<u8> = (0..PAGE_SAMPLES)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8 % 3 + 1
        })
        .collect();
    // Near the card's top left and bottom right corners.
    let corners = [466 * PAGE as usize + 430, 534 * PAGE as usize + 570];
    let mut after = before.clone();
    for at in corners {
        after[at] = after[at] % 3 + 1;
    }
    let manifest = publish(root.path(), "live", [1_000, 1_500, 2_000], [&before, &after]);
    let draw = |shown| draw(root.path(), &["live"], &[&manifest], Some(marked_place()), shown);
    let file = draw(Shown::Span { start: 1_000, end: 2_000, speed: 1_000.0 });
    let [start, end] = [1_000, 2_000].map(|t| draw(Shown::At(Some(t))));
    assert!(file.len() < start.len() + start.len() / 20, "{} bytes, a still {}", file.len(), start.len());
    let frames = decode(file);
    assert_eq!(frames.len(), 2);
    assert!(frames[0].0 == decode(start)[0].0, "the first frame is the start's still");
    assert!(frames[1].0 == decode(end)[0].0, "the last frame is the end's still");
}
