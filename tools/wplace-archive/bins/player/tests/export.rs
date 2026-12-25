//! Exports read through the loader from a timelapse directory, decoded back: exact palette
//! colours at level 0, the moments a range steps through with identical frames merged, a
//! coarse level's colours, the stamp, measuring, and cancelling.

use std::cell::RefCell;
use std::fs;
use std::path::Path;
use std::rc::Rc;
use std::time::{Duration, Instant};

use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_player::commands::{CANCELLED, Export};
use wpa_player::export::measure::{Measure, Meter, Samples};
use wpa_player::export::plan::{Format, Rect, Settings, Time, Timing};
use wpa_player::export::{Exporter, Job, Overlay, Source, Step, Video, stamp};
use wpa_pyramid::{PAGE, PageId, Reducer};

const PALETTE: [[u8; 4]; 4] = [
    [0, 0, 0, 0],
    [237, 28, 36, 255],
    [0, 0, 0, 255],
    [255, 255, 255, 255],
];

/// The canvas at version `v`: diagonal stripes of 2 × 2 blocks in the three colours, shifted by
/// `v`; each block is one colour, so a level-1 sample is exactly that colour.
fn index(v: u32, x: u32, y: u32) -> u8 {
    ((x / 2 + y / 2 + v) % 3 + 1) as u8
}

fn colour(v: u32, x: u32, y: u32) -> [u8; 4] {
    PALETTE[usize::from(index(v, x, y))]
}

/// Versions 0 from 1 s, 1 from 2 s (an event), 2 from 5 s (a new segment).
const VERSIONS: [(u64, u32, bool); 3] = [(1_000, 0, true), (2_000, 1, false), (5_000, 2, true)];

/// Tile (0, 0) at level 0 and the level-1 page over it; tile (1, 0) has no history.
fn timelapse(dir: &Path) -> Source {
    let level0 = PageId::new(0, 0, 0);
    let level1 = PageId::new(1, 0, 0);
    let reducer = Reducer::new(&PALETTE);
    let state = |v: u32| {
        (0..PAGE * PAGE)
            .map(|s| index(v, s % PAGE, s / PAGE))
            .collect::<Vec<u8>>()
    };
    let reduced = |v: u32| {
        let mut parent = vec![0; PAGE_SAMPLES * 4];
        let children = level1.children().unwrap();
        for child in children {
            let samples = (child == level0).then(|| state(v));
            reducer.reduce(child, samples.as_deref(), 0..PAGE, 0..PAGE, &mut parent);
        }
        parent
    };
    for (page, page_state) in [
        (level0, &state as &dyn Fn(u32) -> Vec<u8>),
        (level1, &reduced),
    ] {
        let mut segments: Vec<(u64, SegmentWriter)> = Vec::new();
        for (at, v, new_segment) in VERSIONS {
            if new_segment {
                segments.push((
                    at,
                    SegmentWriter::new(at, &page_state(v), &PALETTE).unwrap(),
                ));
            } else {
                segments
                    .last_mut()
                    .unwrap()
                    .1
                    .push(at, &page_state(v))
                    .unwrap();
            }
        }
        let mut index = PageIndex::default();
        for (n, (start, writer)) in segments.iter().enumerate() {
            let path = dir.join(segment_path(page, n));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, writer.encode().unwrap()).unwrap();
            index.segments.push([*start, writer.end_ms()]);
        }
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
        end_ms: 5_000,
        tiles: TileBounds {
            x: [0, 1],
            y: [0, 0],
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
    Source {
        base: dir.to_str().unwrap().to_owned(),
        manifest,
    }
}

fn export(settings: Settings) -> Vec<u8> {
    export_with_credit(settings, None)
}

fn export_with_credit(settings: Settings, credit: Option<Overlay>) -> Vec<u8> {
    let dir = tempfile::tempdir().unwrap();
    run(Exporter::new(settings, vec![timelapse(dir.path())], None, credit, || {}).unwrap())
}

/// The file `exporter` writes.
fn run(mut exporter: Exporter) -> Vec<u8> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match exporter.step(Duration::from_millis(50)) {
            Step::Working { .. } => std::thread::sleep(Duration::from_millis(1)),
            Step::Done(file) => return file,
            Step::Failed(error) => panic!("{error}"),
        }
        assert!(Instant::now() < deadline, "the export never finished");
    }
}

/// An image of `area` at `scale` where each canvas pixel is `pixel(x, y)`.
fn expected(area: Rect, scale: u32, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
    let (w, h) = (area.width() * scale, area.height() * scale);
    (0..w * h)
        .flat_map(|i| pixel(area.x[0] + i % w / scale, area.y[0] + i / w / scale))
        .collect()
}

/// Every frame of an APNG as composed, with its delay in seconds.
fn play_apng(file: &[u8]) -> Vec<(Vec<u8>, f64)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(file));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    let width = reader.info().width as usize;
    let mut canvas = vec![0u8; width * reader.info().height as usize * 4];
    let mut frames = Vec::new();
    for _ in 0..reader.info().animation_control().unwrap().num_frames {
        let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut buffer).unwrap();
        let fc = *reader.info().frame_control().unwrap();
        for y in 0..fc.height as usize {
            let to = ((y + fc.y_offset as usize) * width + fc.x_offset as usize) * 4;
            let row = &buffer[y * fc.width as usize * 4..(y + 1) * fc.width as usize * 4];
            for (shown, pixel) in canvas[to..to + row.len()].chunks_exact_mut(4).zip(row.chunks_exact(4)) {
                if fc.blend_op == png::BlendOp::Source || pixel[3] == 255 {
                    shown.copy_from_slice(pixel);
                }
            }
        }
        frames.push((
            canvas.clone(),
            f64::from(fc.delay_num) / f64::from(fc.delay_den),
        ));
    }
    frames
}

/// Every frame of a GIF as composed, with its delay in hundredths of a second.
fn play_gif(file: &[u8]) -> Vec<(Vec<u8>, u16)> {
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    let mut decoder = options.read_info(std::io::Cursor::new(file)).unwrap();
    let width = usize::from(decoder.width());
    let mut canvas = vec![0u8; width * usize::from(decoder.height()) * 4];
    let mut frames = Vec::new();
    while let Some(frame) = decoder.read_next_frame().unwrap() {
        for (i, pixel) in frame.buffer.chunks_exact(4).enumerate() {
            if pixel[3] == 0 {
                continue;
            }
            let (x, y) = (i % usize::from(frame.width), i / usize::from(frame.width));
            let to = ((y + usize::from(frame.top)) * width + x + usize::from(frame.left)) * 4;
            canvas[to..to + 4].copy_from_slice(pixel);
        }
        frames.push((canvas.clone(), frame.delay));
        if frame.dispose == gif::DisposalMethod::Background {
            canvas.fill(0);
        }
    }
    frames
}

/// An area across the edge of tile (0, 0) into tile (1, 0), which has no history.
const EDGE: Rect = Rect {
    x: [990, 1010],
    y: [0, 4],
};

fn version_at(t: u64) -> u32 {
    VERSIONS
        .iter()
        .rev()
        .find(|(at, ..)| *at <= t)
        .map_or(0, |(_, v, _)| *v)
}

fn canvas(v: u32) -> impl Fn(u32, u32) -> [u8; 4] {
    move |x, y| if x < 1000 { colour(v, x, y) } else { [0; 4] }
}

/// A still at level 0 holds the palette's own colours, cropped to the selection exactly,
/// upscaled, and transparent where nothing was painted.
#[test]
fn a_png_at_level_0_holds_the_exact_colours_of_the_moment() {
    let t = 2_500;
    let settings = Settings {
        area: EDGE,
        format: Format::Png,
        level: 0,
        scale: 2,
        time: Time::Moment { at: t },
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let file = export(settings);
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&file));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    assert_eq!(reader.info().color_type, png::ColorType::Indexed);
    assert_eq!((reader.info().width, reader.info().height), (40, 8));
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut pixels).unwrap();
    assert_eq!(pixels, expected(EDGE, 2, canvas(version_at(t))));
}

/// Seven frame times, starting blank before the tile's first capture. Both animation
/// formats keep the blank frame, merge only identical moments and hold the first for a second
/// and the last for five.
#[test]
fn an_animation_steps_through_the_range_merging_identical_frames() {
    let time = Time::Range {
        from: 0,
        to: 6_000,
        fps: 10,
        timing: Timing::Seconds(0.7),
    };
    let settings = |format| Settings {
        area: EDGE,
        format,
        level: 0,
        scale: 1,
        time,
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let mut moments = vec![expected(EDGE, 1, |_, _| [0; 4])];
    moments.extend([0, 1, 2].map(|v| expected(EDGE, 1, canvas(v))));

    let apng = play_apng(&export(settings(Format::Apng)));
    assert_eq!(
        apng.iter().map(|(c, _)| c.clone()).collect::<Vec<_>>(),
        moments
    );
    assert_eq!(
        apng.iter().map(|(_, s)| *s).collect::<Vec<_>>(),
        [1.0, 0.1, 0.3, 5.0]
    );

    let gif = play_gif(&export(settings(Format::Gif)));
    assert_eq!(
        gif.iter().map(|(c, _)| c.clone()).collect::<Vec<_>>(),
        moments
    );
    assert_eq!(
        gif.iter().map(|(_, d)| *d).collect::<Vec<_>>(),
        [100, 10, 30, 500]
    );
}

/// An animated image loops for ever, or plays once when asked to.
#[test]
fn an_animated_image_loops_or_plays_once() {
    let file = |format, loops| {
        export(Settings {
            area: EDGE,
            format,
            level: 0,
            scale: 1,
            time: Time::Range { from: 0, to: 6_000, fps: 50, timing: Timing::Seconds(0.1) },
            timestamp: false,
            flash: false,
            loops,
            tight: true,
        })
    };
    for loops in [true, false] {
        let apng = file(Format::Apng, loops);
        let reader = png::Decoder::new(std::io::Cursor::new(&apng)).read_info().unwrap();
        assert_eq!(reader.info().animation_control().unwrap().num_plays, u32::from(!loops));

        let gif = file(Format::Gif, loops);
        assert_eq!(gif.windows(11).any(|w| w == b"NETSCAPE2.0"), loops);

        let webp = file(Format::Awebp, loops);
        let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&webp)).unwrap();
        assert_eq!(matches!(decoder.loop_count(), image_webp::LoopCount::Forever), loops);
        let [mut shown, mut last] = [(); 2].map(|_| vec![0; decoder.output_buffer_size().unwrap()]);
        while decoder.read_frame(&mut shown).is_ok() {
            last.copy_from_slice(&shown);
        }
        assert_eq!(last, expected(EDGE, 1, canvas(2)));
    }
}

/// Flashing changes, what is painted turns white first and the export ends on the exact art. The
/// archive's own first capture isn't a change.
#[test]
fn flashed_changes_start_white_and_end_exact() {
    let settings = |format| Settings {
        area: EDGE,
        format,
        level: 0,
        scale: 1,
        time: Time::Range {
            from: 0,
            to: 6_000,
            fps: 10,
            timing: Timing::Seconds(0.7),
        },
        timestamp: false,
        flash: true,
        loops: true,
        tight: false,
    };
    let apng = play_apng(&export(settings(Format::Apng)));
    let gif = play_gif(&export(settings(Format::Gif)));
    let white = expected(EDGE, 1, |x, _| if x < 1000 { [255; 4] } else { [0; 4] });
    for frames in [
        apng.into_iter().map(|(frame, _)| frame).collect::<Vec<_>>(),
        gif.into_iter().map(|(frame, _)| frame).collect(),
    ] {
        assert_eq!(frames[0], expected(EDGE, 1, |_, _| [0; 4]));
        assert_eq!(frames[1], expected(EDGE, 1, canvas(0)));
        assert_eq!(frames[2], white);
        assert_eq!(frames[frames.len() - 1], expected(EDGE, 1, canvas(2)));
    }
}

/// Where one timelapse hands over to the next, their differences aren't painting.
#[test]
fn a_hand_over_between_timelapses_does_not_flash() {
    let dirs = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let older = timelapse(dirs[0].path());
    let mut newer = timelapse(dirs[1].path());
    // The older one shows version 1 from 2 s; the newer, blank here, takes over at 3 s.
    newer.manifest.start_ms = 3_000;
    fs::remove_dir_all(dirs[1].path()).unwrap();
    fs::create_dir_all(dirs[1].path()).unwrap();
    fs::write(dirs[1].path().join(MANIFEST), serde_json::to_vec(&newer.manifest).unwrap()).unwrap();
    let settings = Settings {
        area: EDGE,
        format: Format::Apng,
        level: 0,
        scale: 1,
        time: Time::Range { from: 2_000, to: 4_000, fps: 10, timing: Timing::Seconds(0.3) },
        timestamp: false,
        flash: true,
        loops: true,
        tight: false,
    };
    let frames = play_apng(&run(Exporter::new(settings, vec![older, newer], None, None, || {}).unwrap()));
    let shown: Vec<_> = frames.into_iter().map(|(frame, _)| frame).collect();
    assert_eq!(shown, [expected(EDGE, 1, canvas(1)), expected(EDGE, 1, |_, _| [0; 4])]);
}

/// A video hands the page each distinct frame whole, its start moved back by the first frame's
/// hold, and only while the page's encoder has room.
#[test]
fn a_video_hands_its_frames_to_the_page_as_it_takes_them() {
    let dir = tempfile::tempdir().unwrap();
    let settings = Settings {
        area: EDGE,
        format: Format::Mp4,
        level: 0,
        scale: 1,
        time: Time::Range {
            from: 0,
            to: 6_000,
            fps: 10,
            timing: Timing::Seconds(0.7),
        },
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let taken = Rc::new(RefCell::new(Vec::new()));
    let room = Rc::new(RefCell::new(0));
    let mut exporter = Exporter::new(settings, vec![timelapse(dir.path())], None, None, || {})
        .unwrap()
        .with_video(Video {
            frame: Box::new({
                let (taken, room) = (taken.clone(), room.clone());
                move |rgba, starts, lasts| {
                    taken.borrow_mut().push((rgba, starts, lasts));
                    *room.borrow_mut() -= 1;
                }
            }),
            ready: Box::new({
                let room = room.clone();
                move || *room.borrow() > 0
            }),
        });
    assert_eq!(exporter.step(Duration::MAX), Step::Working { frame: 0, of: 7 });
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        *room.borrow_mut() = 1;
        match exporter.step(Duration::from_millis(50)) {
            Step::Working { .. } => std::thread::sleep(Duration::from_millis(1)),
            step => {
                assert_eq!(step, Step::Done(Vec::new()));
                break;
            }
        }
        assert!(Instant::now() < deadline, "the export never finished");
    }
    let blank = expected(EDGE, 1, |_, _| [0; 4]);
    let [first, second, third] = [0, 1, 2].map(|v| expected(EDGE, 1, canvas(v)));
    assert_eq!(
        *taken.borrow(),
        [(blank, 0, 1000), (first, 1000, 100), (second, 1100, 300), (third, 1400, 5000)]
    );
}

/// A lossless WebP of level 1 holds each 2 × 2 block's colour, its edges rounded outward to
/// whole samples.
#[test]
fn a_webp_at_level_1_holds_each_blocks_colour() {
    // Canvas columns 3..1027 and rows 1..6 are level-1 samples 1..514 and 0..3: long enough
    // for level 1 to be offered. Past sample 500 lies tile (1, 0), with no history.
    let area = Rect {
        x: [3, 1_027],
        y: [1, 6],
    };
    let settings = Settings {
        area,
        format: Format::Webp,
        level: 1,
        scale: 1,
        time: Time::Moment { at: 6_000 },
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let file = export(settings);
    let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&file)).unwrap();
    assert_eq!(decoder.dimensions(), (513, 3));
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    decoder.read_image(&mut pixels).unwrap();
    let samples = Rect {
        x: [1, 514],
        y: [0, 3],
    };
    assert_eq!(
        pixels,
        expected(samples, 1, |x, y| if x < 500 {
            colour(2, 2 * x, 2 * y)
        } else {
            [0; 4]
        })
    );
}

/// The stamp adds its own colours below the selection without changing the art's palette.
#[test]
fn the_stamp_keeps_the_export_indexed() {
    let area = Rect {
        x: [0, 300],
        y: [0, 40],
    };
    let t = 1_796_913_059_000;
    let settings = Settings {
        area,
        format: Format::Png,
        level: 0,
        scale: 1,
        time: Time::Moment { at: t },
        timestamp: true,
        flash: false,
        loops: true,
        tight: false,
    };
    let file = export(settings);
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&file));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    assert_eq!(reader.info().color_type, png::ColorType::Indexed);
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut pixels).unwrap();
    let at = |x: usize, y: usize| <[u8; 4]>::try_from(&pixels[(y * 300 + x) * 4..][..4]).unwrap();
    assert_eq!(at(299, 0), colour(2, 299, 0));
    assert_eq!(at(0, 39), colour(2, 0, 39));
    assert_eq!(at(0, 40), stamp::BAND);
    // The top of the first glyph, a 2, starts one font pixel in: (3 + 1) × 2 across, 3 × 2
    // down from the band's top at 40.
    assert_eq!(at(8, 46), stamp::TEXT);
}

/// Every frame keeps every selected pixel, followed by the stamp and then the credit.
#[test]
fn the_stamp_sits_above_the_credit() {
    let settings = Settings {
        area: Rect {
            x: [0, 300],
            y: [0, 60],
        },
        format: Format::Apng,
        level: 0,
        scale: 1,
        time: Time::Range {
            from: 1_000,
            to: 5_000,
            fps: 10,
            timing: Timing::Seconds(0.3),
        },
        timestamp: true,
        flash: false,
        loops: true,
        tight: false,
    };
    let blue = [0, 0, 255, 255];
    let credit = Overlay {
        size: [250, 18],
        rgba: blue.repeat(250 * 18),
    };
    let area = settings.area;
    let frames = play_apng(&export_with_credit(settings, Some(credit)));
    assert_eq!(frames.len(), 3);
    for (v, (frame, _)) in (0..).zip(frames) {
        assert_eq!(frame.len(), 300 * (60 + 26 + 18) * 4);
        let (art, footer) = frame.split_at(60 * 300 * 4);
        assert!(art == expected(area, 1, |x, y| colour(v, x, y)));
        let (stamp, banner) = footer.split_at(26 * 300 * 4);
        assert!(stamp.chunks_exact(4).any(|p| p == stamp::TEXT));
        assert!(banner.chunks_exact(4).all(|p| p == blue));
    }
}

/// The size `exporter`'s file is measured at.
fn measure(exporter: Exporter, video: Option<Samples>) -> u64 {
    let mut meter = Meter::new(exporter, video);
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match meter.step(Duration::from_millis(50)) {
            Measure::Working => std::thread::sleep(Duration::from_millis(1)),
            Measure::Done(bytes) => return bytes,
            Measure::Failed(error) => panic!("{error}"),
        }
        assert!(Instant::now() < deadline, "the measurement never finished");
    }
}

/// The area [`busy`] paints.
const CANVAS: Rect = Rect { x: [100, 220], y: [100, 190] };

/// Tile (0, 0) through 100 s: noise is painted at the start, then a patch a second in bursts
/// between quiet stretches, from a few pixels to a fifth of the area, some of them erased.
fn busy(dir: &Path) -> Source {
    let page = PageId::new(0, 0, 0);
    let mut seed = 7u32;
    let mut random = |below: u32| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 8) % below
    };
    let mut state = vec![0; PAGE_SAMPLES];
    for y in CANVAS.y[0]..CANVAS.y[1] {
        for x in CANVAS.x[0]..CANVAS.x[1] {
            state[(y * PAGE + x) as usize] = random(4) as u8;
        }
    }
    let mut writers = vec![(1_000, SegmentWriter::new(1_000, &state, &PALETTE).unwrap())];
    for second in (2..100).filter(|second| second / 10 % 3 != 1) {
        let side = [2, 5, 12, 45][random(4) as usize];
        let [left, top] = [CANVAS.x[0] + random(120 - side), CANVAS.y[0] + random(90 - side)];
        let erases = random(5) == 0;
        for y in top..top + side {
            for x in left..left + side {
                state[(y * PAGE + x) as usize] = if erases { 0 } else { random(3) as u8 + 1 };
            }
        }
        if second == 50 {
            writers.push((50_000, SegmentWriter::new(50_000, &state, &PALETTE).unwrap()));
        } else {
            writers.last_mut().unwrap().1.push(second * 1_000, &state).unwrap();
        }
    }
    let mut index = PageIndex::default();
    for (n, (start, writer)) in writers.iter().enumerate() {
        let path = dir.join(segment_path(page, n));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, writer.encode().unwrap()).unwrap();
        index.segments.push([*start, writer.end_ms()]);
    }
    fs::write(dir.join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: 1_000,
        end_ms: 100_000,
        tiles: TileBounds { x: [0, 0], y: [0, 0] },
        activity: Activity { bucket_ms: 60_000, counts: Vec::new() },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    };
    fs::write(dir.join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
    Source { base: dir.to_str().unwrap().to_owned(), manifest }
}

/// A size is measured to within a quarter of the file's, whatever the settings have a frame draw
/// and however unevenly things change. A still's is exact.
#[test]
fn a_measured_size_is_near_the_files() {
    let dir = tempfile::tempdir().unwrap();
    busy(dir.path());
    let dir = dir.path();
    let source = || {
        let manifest = serde_json::from_slice(&fs::read(dir.join(MANIFEST)).unwrap()).unwrap();
        Source { base: dir.to_str().unwrap().to_owned(), manifest }
    };
    let time = Time::Range { from: 1_000, to: 100_000, fps: 10, timing: Timing::Seconds(20.0) };
    let animation = |format| Settings {
        area: CANVAS,
        format,
        level: 0,
        scale: 1,
        time,
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let map = || Some([40, 90, 160, 255].repeat(CANVAS.pixels() as usize));
    let credit = || Some(Overlay { size: [2, 1], rgba: [20, 30, 40, 255].repeat(2) });
    let mut cases = Vec::new();
    for format in [Format::Apng, Format::Gif, Format::Awebp] {
        cases.extend([
            (animation(format), None, None),
            (Settings { flash: true, ..animation(format) }, None, credit()),
            (Settings { flash: true, scale: 2, timestamp: true, ..animation(format) }, map(), credit()),
        ]);
    }
    std::thread::scope(|scope| {
        for (settings, map, credit) in &cases {
            scope.spawn(move || {
                let make = || {
                    let credit = credit.as_ref().map(|c| Overlay { size: c.size, rgba: c.rgba.clone() });
                    Exporter::new(settings.clone(), vec![source()], map.clone(), credit, || {}).unwrap()
                };
                let [measured, actual] = [measure(make(), None), run(make()).len() as u64].map(|bytes| bytes as f64);
                let off = measured / actual;
                assert!((0.75..=1.25).contains(&off), "{off:.2} of {actual} bytes: {settings:?}");
            });
        }
    });
    let still = Settings { time: Time::Moment { at: 60_000 }, ..animation(Format::Png) };
    let make = || Exporter::new(still.clone(), vec![source()], None, None, || {}).unwrap();
    assert_eq!(measure(make(), None), run(make()).len() as u64);
}

/// An MP4 is measured by the page: a stretch's changes come one after the other, from the frame
/// before the first, which is encoded whole.
#[test]
fn a_measured_video_hands_the_page_unbroken_stretches() {
    let dir = tempfile::tempdir().unwrap();
    let settings = Settings {
        area: EDGE,
        format: Format::Mp4,
        level: 0,
        scale: 1,
        time: Time::Range { from: 0, to: 6_000, fps: 10, timing: Timing::Seconds(0.7) },
        timestamp: false,
        flash: false,
        loops: true,
        tight: false,
    };
    let taken = Rc::new(RefCell::new(Vec::new()));
    let video = Samples {
        frame: Box::new({
            let taken = taken.clone();
            move |rgba, whole, counts| taken.borrow_mut().push((rgba, whole, counts))
        }),
        ready: Box::new(|| true),
    };
    let exporter = Exporter::new(settings, vec![timelapse(dir.path())], None, None, || {}).unwrap();
    measure(exporter, Some(video));
    let blank = expected(EDGE, 1, |_, _| [0; 4]);
    let [first, second, third] = [0, 1, 2].map(|v| expected(EDGE, 1, canvas(v)));
    // It is too short to start over from a whole frame, so the one before counts for none.
    assert_eq!(
        *taken.borrow(),
        [
            (blank.clone(), true, 1.0),
            (blank, true, 0.0),
            (first, false, 1.0),
            (second, false, 1.0),
            (third, false, 1.0),
        ]
    );
}

/// Cancelling stops an export and tells the page so, once.
#[test]
fn a_cancelled_export_reports_it_and_stops() {
    let dir = tempfile::tempdir().unwrap();
    let progress = Rc::new(RefCell::new(0));
    let done = Rc::new(RefCell::new(Vec::new()));
    let time = Time::Range {
        from: 0,
        to: 6_000,
        fps: 10,
        timing: Timing::Seconds(60.0),
    };
    let export = Export {
        settings: Settings {
            area: EDGE,
            format: Format::Gif,
            level: 0,
            scale: 1,
            time,
            timestamp: false,
            flash: false,
            loops: true,
            tight: false,
        },
        basemap: None,
        credit: None,
        video: None,
        progress: Box::new({
            let progress = progress.clone();
            move |_, _| *progress.borrow_mut() += 1
        }),
        done: Box::new({
            let done = done.clone();
            move |result| done.borrow_mut().push(result)
        }),
    };
    let job = Job::start(export, vec![timelapse(dir.path())], || {}).unwrap();
    let job = job
        .work(Duration::ZERO)
        .expect("its pages are still loading");
    let reported = *progress.borrow();
    job.cancel();
    assert_eq!(*done.borrow(), [Err(CANCELLED.to_owned())]);
    assert_eq!(*progress.borrow(), reported);
}
