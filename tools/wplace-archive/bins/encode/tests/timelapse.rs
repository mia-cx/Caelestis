use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;
use wpa_codec::Decoder;
use wpa_codec::manifest::{
    FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::trends::{PIXEL_COUNTS, decode_pixel_counts};
use wpa_contracts::TileId;
use wpa_encode::PALETTE;
use wpa_pyramid::{PAGE, PAGE_SAMPLES, PageId, Reducer, TILE, TOP, sample_bytes};

const JOURNAL: &str = "revisions.jsonl";
/// Wplace's Red and Blue, and their indices on its palette.
const RED: [u8; 3] = [237, 28, 36];
const BLUE: [u8; 3] = [64, 147, 228];
const RED_INDEX: u8 = 7;
const BLUE_INDEX: u8 = 19;
/// Any colour at all, since it's only ever fully transparent.
const HIDDEN: [u8; 3] = [99, 123, 17];
const PIXELS: usize = (TILE * TILE) as usize;

fn object(
    store: &Path,
    depth: png::BitDepth,
    palette: &[[u8; 3]],
    alpha: &[u8],
    pair: [u8; 2],
) -> String {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, TILE, TILE);
    encoder.set_color(png::ColorType::Indexed);
    encoder.set_depth(depth);
    encoder.set_palette(palette.as_flattened());
    encoder.set_trns(alpha);
    let mut writer = encoder.write_header().unwrap();
    let data = match depth {
        png::BitDepth::Four => vec![(pair[0] << 4) | pair[1]; PIXELS / 2],
        png::BitDepth::Eight => pair.repeat(PIXELS / 2),
        _ => unreachable!(),
    };
    writer.write_image_data(&data).unwrap();
    writer.finish().unwrap();
    store_object(store, bytes)
}

/// A tile whose pixel `(x, y)` is `color(x, y)`, stored as an RGBA PNG.
fn painted(store: &Path, color: impl Fn(u32, u32) -> [u8; 4]) -> String {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, TILE, TILE);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    let data: Vec<u8> = (0..TILE * TILE)
        .flat_map(|i| color(i % TILE, i / TILE))
        .collect();
    writer.write_image_data(&data).unwrap();
    writer.finish().unwrap();
    store_object(store, bytes)
}

fn store_object(store: &Path, bytes: Vec<u8>) -> String {
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let shard = store.join("objects").join(&hash[..2]);
    fs::create_dir_all(&shard).unwrap();
    fs::write(shard.join(&hash), bytes).unwrap();
    hash
}

fn revision(tile: TileId, seen_ms: u64, modified_ms: Option<u64>, hash: Option<&str>) -> String {
    let record = serde_json::json!({
        "tile": tile.index(), "seen_ms": seen_ms, "modified_ms": modified_ms,
        "hash": hash, "etag": hash.map(|_| "etag"),
    });
    format!("{record}\n")
}

fn append(store: &Path, text: &str) {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(store.join(JOURNAL))
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

fn encode(store: &Path, out: &Path) -> Manifest {
    wpa_encode::encode(store, out).unwrap();
    serde_json::from_slice(&fs::read(out.join(MANIFEST)).unwrap()).unwrap()
}

fn index(out: &Path, page: PageId) -> PageIndex {
    serde_json::from_slice(&fs::read(out.join(index_path(page))).unwrap()).unwrap()
}

/// A page's samples at `at`; transparent when it has no history then.
fn samples_at(out: &Path, page: PageId, at: u64) -> Vec<u8> {
    let has_history = out.join(index_path(page)).exists();
    let segment = has_history.then(|| index(out, page).segment_at(at));
    let Some(segment) = segment.flatten() else {
        return vec![0; PAGE_SAMPLES * sample_bytes(page.level)];
    };
    let bytes = fs::read(out.join(segment_path(page, segment))).unwrap();
    let mut decoder = Decoder::new(&bytes, &PALETTE).unwrap();
    decoder.seek(at);
    decoder.state().to_vec()
}

#[test]
fn decoded_pages_follow_palette_tiles_and_tombstones() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(1041, 705);
    let red = object(
        store.path(),
        png::BitDepth::Four,
        &[HIDDEN, RED],
        &[0, 255],
        [1, 0],
    );
    let blue = object(
        store.path(),
        png::BitDepth::Eight,
        &[BLUE, RED],
        &[255, 255],
        [0, 1],
    );
    // The encoder must read while the archiver holds the store's exclusive lock.
    let lock = File::create(store.path().join("lock")).unwrap();
    lock.try_lock().unwrap();
    append(store.path(), &revision(tile, 200, Some(100), Some(&red)));
    append(store.path(), &revision(tile, 300, Some(250), Some(&blue)));
    append(store.path(), &revision(tile, 350, None, None));

    let manifest = encode(store.path(), out.path());
    // The tile was first seen at 200, though it says it changed at 100: the timelapse starts
    // when the archive first looked.
    assert_eq!((manifest.start_ms, manifest.end_ms), (200, 350));
    assert_eq!(manifest.palette, PALETTE);
    assert_eq!(
        manifest.tiles,
        TileBounds {
            x: [1041, 1041],
            y: [705, 705]
        }
    );
    // Red to blue and blue to gone; the first capture is the tile appearing, not activity.
    assert_eq!(manifest.activity.counts, [2_000_000]);
    assert!(manifest.unwatched.is_empty());

    let page = PageId::of_tile(tile);
    for (at, pair) in [
        (100, [0, 0]),
        (199, [0, 0]),
        (200, [RED_INDEX, 0]),
        (249, [RED_INDEX, 0]),
        (250, [BLUE_INDEX, RED_INDEX]),
        (350, [0, 0]),
    ] {
        assert!(
            samples_at(out.path(), page, at) == pair.repeat(PIXELS / 2),
            "at {at}"
        );
    }
}

/// The palette is the contract between shards, so it must be Wplace's, in Wplace's order:
/// the shared package's list with transparent moved from last to first.
#[test]
fn the_palette_is_wplaces_in_wplaces_order() {
    let shared =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/shared/src/palette.ts");
    let source = fs::read_to_string(shared).unwrap();
    // Entries read `['Black', '#000000', 'free'],`.
    let wplace: Vec<[u8; 4]> = source
        .lines()
        .filter_map(|line| {
            let (_, hex) = line.trim().strip_prefix("['")?.split_once("'#")?;
            hex.get(..6).map(str::to_owned)
        })
        .map(|hex| {
            let [_, r, g, b] = u32::from_str_radix(&hex, 16).unwrap().to_be_bytes();
            [r, g, b, 255]
        })
        .collect();
    assert_eq!(wplace.len(), 63);
    assert_eq!(PALETTE[0], [0; 4]);
    assert_eq!(PALETTE[1..], wplace);
}

#[test]
fn every_wplace_colour_encodes_as_its_wplace_index() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    // Transparent pixels carry any RGB; Wplace's own are black.
    let index = |x: u32, y: u32| (x + y) as usize % PALETTE.len();
    let colour = |x, y| match index(x, y) {
        0 => [1, 2, 3, 0],
        i => PALETTE[i],
    };
    let png = painted(store.path(), colour);
    append(store.path(), &revision(tile, 100, None, Some(&png)));

    assert_eq!(encode(store.path(), out.path()).palette, PALETTE);
    let expected: Vec<u8> = (0..TILE * TILE)
        .map(|i| index(i % TILE, i / TILE) as u8)
        .collect();
    assert!(samples_at(out.path(), PageId::of_tile(tile), 100) == expected);
}

#[test]
fn a_colour_off_wplaces_palette_fails_naming_its_tile() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    // One off Wplace's Red in the blue channel.
    let off = painted(store.path(), |x, _| {
        if x == 7 { [237, 28, 37, 255] } else { [0; 4] }
    });
    let tile = TileId::new(2, 3);
    append(store.path(), &revision(tile, 100, None, Some(&off)));

    let error = wpa_encode::encode(store.path(), out.path()).unwrap_err();
    let error = format!("{error:#}");
    assert!(error.contains("tile 2,3"), "{error}");
    assert!(
        error.contains("rgba(237, 28, 37, 255) isn't a colour on Wplace's palette"),
        "{error}"
    );
    assert!(!out.path().join(MANIFEST).exists());
}

/// An encode from before the fixed palette numbered colours as it met them, so its pages
/// can't take more events: it has to be encoded again.
#[test]
fn appending_to_an_encode_with_another_palette_is_refused() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let line = revision(TileId::new(2, 3), 100, None, Some(&red));
    append(store.path(), &line);
    let mut manifest = encode(store.path(), out.path());
    manifest.palette = vec![[0; 4], [RED[0], RED[1], RED[2], 255]];
    fs::write(
        out.path().join(MANIFEST),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    append(store.path(), &revision(TileId::new(2, 3), 200, None, None));

    let error = format!(
        "{:#}",
        wpa_encode::encode(store.path(), out.path()).unwrap_err()
    );
    assert!(error.contains("another palette"), "{error}");
}

/// A timelapse encoded with a count a minute keeps that history, summed into quarter hours,
/// and goes on counting in quarter hours.
#[test]
fn a_minute_by_minute_activity_is_summed_into_quarter_hours() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let blue = object(store.path(), png::BitDepth::Four, &[BLUE], &[255], [0, 0]);
    append(store.path(), &revision(tile, 0, None, Some(&red)));
    let mut manifest = encode(store.path(), out.path());
    // As the encoder wrote it before: a count for each of the first 17 minutes.
    manifest.activity.bucket_ms = 60_000;
    manifest.activity.counts = (1..=17).collect();
    fs::write(out.path().join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
    append(store.path(), &revision(tile, 20 * 60_000, None, Some(&blue)));

    let manifest = encode(store.path(), out.path());
    assert_eq!(manifest.activity.bucket_ms, 15 * 60_000);
    assert_eq!(manifest.activity.counts, [(1..=15).sum(), 16 + 17 + 1_000_000]);
}

/// Every level ≥ 1 page over `tiles` at `at`, reduced from scratch from their level-0 pages.
fn reduced(out: &Path, palette: &[[u8; 4]], tiles: &[TileId], at: u64) -> Vec<(PageId, Vec<u8>)> {
    let reducer = Reducer::new(palette);
    let mut pages: HashMap<PageId, Vec<u8>> = tiles
        .iter()
        .map(|&tile| PageId::of_tile(tile))
        .map(|page| (page, samples_at(out, page, at)))
        .collect();
    let mut coarse = Vec::new();
    for level in 1..=TOP {
        let parents: BTreeSet<_> = tiles
            .iter()
            .map(|tile| PageId::new(level, tile.x >> level, tile.y >> level))
            .collect();
        for parent in parents {
            let mut page = vec![0; PAGE_SAMPLES * sample_bytes(level)];
            for child in parent.children().unwrap() {
                let samples = pages.get(&child).map(Vec::as_slice);
                reducer.reduce(child, samples, 0..PAGE, 0..PAGE, &mut page);
            }
            pages.insert(parent, page.clone());
            coarse.push((parent, page));
        }
    }
    coarse
}

/// The four tiles under one level-1 page change at one time, twice: every page above level 0
/// takes one state for each time, never one per child, so it holds no state a reader seeking
/// by time can't reach, and each state is the reduction of every change at its time.
#[test]
fn changes_at_one_time_make_one_state_of_each_page_above() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tiles = [(2, 2), (3, 2), (2, 3), (3, 3)].map(|(x, y)| TileId::new(x, y));
    let (red, blue) = (RED.map(u32::from), BLUE.map(u32::from));
    let solid = |[r, g, b]: [u32; 3]| move |_, _| [r, g, b, 255].map(|c| c as u8);
    let (first, later) = (61_000, 122_000);
    for (at, color) in [(first, red), (later, blue)] {
        for &tile in &tiles {
            let hash = painted(store.path(), solid(color));
            append(store.path(), &revision(tile, at, None, Some(&hash)));
        }
    }
    encode(store.path(), out.path());

    for level in 1..=TOP {
        let page = PageId::new(level, 2 >> level, 2 >> level);
        let index = index(out.path(), page);
        let starts = index.segments.iter().map(|[start, _]| *start);
        let mut times: Vec<u64> = starts.collect();
        for n in 0..index.segments.len() {
            let bytes = fs::read(out.path().join(segment_path(page, n))).unwrap();
            times.extend(Decoder::new(&bytes, &PALETTE).unwrap().event_times());
        }
        times.sort();
        assert_eq!(times, [first, later], "level {level}: a state per time");
    }
    for at in [first, later] {
        for (page, samples) in reduced(out.path(), &PALETTE, &tiles, at) {
            assert!(
                samples_at(out.path(), page, at) == samples,
                "{page:?} at {at}"
            );
        }
    }
}

/// The encoder updates coarse pages a rectangle at a time, event by event, and resumes
/// across runs. Each run's result must be byte-identical to reducing the canvas from scratch.
#[test]
fn encoding_event_by_event_matches_reducing_the_canvas_from_scratch() {
    const PAINT: [[u8; 4]; 6] = [
        [0, 0, 0, 0],
        [237, 28, 36, 255],
        [64, 147, 228, 255],
        [255, 255, 255, 255],
        [0, 0, 0, 255],
        [19, 230, 123, 255],
    ];
    let noise = |seed: u32| {
        move |x: u32, y: u32| {
            let hash = (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ seed)
                .wrapping_mul(2_654_435_761);
            PAINT[(hash >> 16) as usize % PAINT.len()]
        }
    };
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    // A, B and C share a level-1 page; D joins them from level 4 up.
    let tiles = [
        TileId::new(2, 3),
        TileId::new(3, 3),
        TileId::new(2, 2),
        TileId::new(9, 3),
    ];
    let [a, b, c, d] = tiles;
    let a1 = painted(store.path(), noise(1));
    // A strip with odd edges, so the rectangles above it don't fall on even samples.
    let a2 = painted(store.path(), |x, y| {
        let strip = (301..306).contains(&x) && (17..641).contains(&y);
        noise(if strip { 3 } else { 1 })(x, y)
    });
    let runs = [
        vec![
            (a, Some(a1)),
            (b, Some(painted(store.path(), noise(2)))),
            (a, Some(a2.clone())),
        ],
        vec![
            (c, Some(painted(store.path(), noise(4)))),
            (b, None),
            (d, Some(painted(store.path(), noise(5)))),
            (a, Some(a2)), // unchanged
        ],
    ];
    let mut at = 0;
    for (run, events) in runs.into_iter().enumerate() {
        for (tile, hash) in events {
            at += 1_000;
            append(store.path(), &revision(tile, at, None, hash.as_deref()));
        }
        let manifest = encode(store.path(), out.path());
        assert_eq!(manifest.format, FORMAT);
        for (page, expected) in reduced(out.path(), &manifest.palette, &tiles, at) {
            assert!(
                samples_at(out.path(), page, at) == expected,
                "page {page:?} after run {run}"
            );
        }
    }
}

/// Every output file after each of two runs, hashed, so a change to any byte of the format
/// fails here: format 3, a closed mip's keyframe lossy (libwebp method 2) where that is
/// smaller, each tile's first state dated at the start above level 0, and one state per time
/// above level 0. Its level 0 pages decode change for change as the format 2 encoder's did on
/// the same journal.
#[test]
fn output_is_byte_identical_to_the_format_3_encoder() {
    const GOLDEN: [&str; 2] = [
        "12eb2e321515fcd788a253f87a6b9038f510fc613579fb6a44c3cb8e806e54bf",
        "d5cea551e30d0a2b675c7bd32d24d283cf48b714b3899ec749f9e624db8bad3e",
    ];
    // Wplace's first five colours, with transparent.
    const GRAYS: [[u8; 4]; 6] = [
        [0, 0, 0, 0],
        [0, 0, 0, 255],
        [60, 60, 60, 255],
        [120, 120, 120, 255],
        [210, 210, 210, 255],
        [255, 255, 255, 255],
    ];
    // Each tile's first row starts with every colour in order, then noise.
    let noise = |seed: u32| {
        move |x: u32, y: u32| {
            if y == 0 && x < 6 {
                return GRAYS[x as usize];
            }
            let hash = (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ seed)
                .wrapping_mul(2_654_435_761);
            GRAYS[(hash >> 16) as usize % GRAYS.len()]
        }
    };
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let [a, b, c] = [TileId::new(2, 3), TileId::new(3, 3), TileId::new(9, 3)];
    let (a1, a2) = (
        painted(store.path(), noise(1)),
        painted(store.path(), noise(3)),
    );
    let runs = [
        vec![
            (a, Some(a1.clone())),
            (b, Some(painted(store.path(), noise(2)))),
            (a, Some(a2)),
        ],
        vec![
            (c, Some(painted(store.path(), noise(4)))),
            (b, None),
            (a, Some(a1)),
        ],
    ];
    let mut at = 0;
    for (run, events) in runs.into_iter().enumerate() {
        for (tile, hash) in events {
            at += 61_000;
            append(store.path(), &revision(tile, at, None, hash.as_deref()));
        }
        encode(store.path(), out.path());
        assert_eq!(output_hash(out.path()), GOLDEN[run], "run {run}");
    }
}

/// Format 1 manifests have no `format` field; format 2 segments hold raw keyframes. Neither
/// can take format 3 segments.
#[test]
fn a_timelapse_in_an_older_format_is_refused() {
    for (format, field) in [(1, ""), (2, r#""format":2,"#)] {
        let store = tempdir().unwrap();
        let out = tempdir().unwrap();
        append(store.path(), &revision(TileId::new(2, 3), 100, None, None));
        let old = format!(
            r#"{{{field}"palette":[[0,0,0,0]],"start_ms":100,"end_ms":100,
            "tiles":{{"x":[2,2],"y":[3,3]}},"activity":{{"bucket_ms":60000,"counts":[0]}},
            "unwatched":[],"journal_offset":0}}"#
        );
        fs::write(out.path().join(MANIFEST), old).unwrap();
        let result = Command::new(env!("CARGO_BIN_EXE_wpa-encode"))
            .args([store.path(), out.path()])
            .output()
            .unwrap();
        assert!(!result.status.success());
        let error = String::from_utf8_lossy(&result.stderr);
        assert!(
            error.contains(&format!("format {format} timelapse")),
            "{error}"
        );
    }
}

#[test]
fn appending_matches_a_full_encode_and_preserves_closed_segments() {
    let store = tempdir().unwrap();
    let incremental = tempdir().unwrap();
    let full = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    let neighbor = TileId::new(3, 3);
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let blue = object(store.path(), png::BitDepth::Four, &[BLUE], &[255], [0, 0]);
    for (tile, at, hash) in [
        (neighbor, 6_000, &blue),
        (tile, 1_000, &red),
        (tile, 61_000, &blue),
        (tile, 121_000, &red),
        (tile, 181_000, &blue),
        (tile, 241_000, &blue), // A no-op advances the tile's clock, even across appends.
    ] {
        append(store.path(), &revision(tile, at, None, Some(hash)));
    }
    encode(store.path(), incremental.path());
    let level_zero = PageId::of_tile(tile);
    assert_eq!(
        index(incremental.path(), level_zero).segments,
        [[1_000, 121_000], [181_000, 181_000]]
    );
    let closed = incremental.path().join(segment_path(level_zero, 0));
    // A hard link tracks whether the encoder replaces the closed segment, even with identical bytes.
    let original = incremental.path().join("original.seg");
    fs::hard_link(&closed, &original).unwrap();

    append(
        store.path(),
        &revision(tile, 260_000, Some(200_000), Some(&red)),
    );
    append(store.path(), &revision(tile, 301_000, None, None));
    let appended = encode(store.path(), incremental.path());
    let rebuilt = encode(store.path(), full.path());
    assert_eq!(appended, rebuilt);
    // Five minutes of changes, all in the first quarter hour.
    assert_eq!(appended.activity.counts, [5_000_000]);
    assert_eq!(
        index(incremental.path(), level_zero).segments,
        [[1_000, 121_000], [181_000, 301_000]]
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            fs::metadata(closed).unwrap().ino(),
            fs::metadata(original).unwrap().ino()
        );
    }

    // Above level 0, the second run's late change (at 200,000) lands after the end the first
    // reached (241,000), so those levels agree with a full encode everywhere but between.
    let late = 200_000..=241_000;
    for tile in [tile, neighbor] {
        for level in [0, 1, TOP] {
            let page = PageId::new(level, tile.x >> level, tile.y >> level);
            for at in [
                0, 1_000, 6_000, 61_000, 121_000, 181_000, 200_000, 241_000, 301_000,
            ] {
                if level > 0 && late.contains(&at) {
                    continue;
                }
                assert!(
                    samples_at(incremental.path(), page, at) == samples_at(full.path(), page, at),
                    "page {page:?} at {at}"
                );
            }
        }
    }
}

/// An encode capped at 4 revisions stops after the 4th line and records the offset after it;
/// the next run carries on from there. Together they write what one uncapped encode does, so
/// no revision is lost or encoded twice.
#[test]
fn a_capped_encode_stops_at_its_cap_and_the_next_resumes_there() {
    let store = tempdir().unwrap();
    let capped = tempdir().unwrap();
    let full = tempdir().unwrap();
    let (tile, neighbor) = (TileId::new(2, 3), TileId::new(3, 3));
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let blue = object(store.path(), png::BitDepth::Four, &[BLUE], &[255], [0, 0]);
    let lines = [
        revision(tile, 1_000, None, Some(&red)),
        revision(neighbor, 6_000, None, Some(&blue)),
        revision(tile, 61_000, None, Some(&blue)),
        revision(tile, 121_000, None, Some(&red)),
        revision(neighbor, 130_000, None, Some(&red)),
        revision(tile, 181_000, None, None),
    ];
    for line in &lines {
        append(store.path(), line);
    }
    let after = |count: usize| lines[..count].iter().map(String::len).sum::<usize>() as u64;

    let mut runs = Vec::new();
    loop {
        let summary = wpa_encode::encode_up_to(store.path(), capped.path(), TOP, 4).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&fs::read(capped.path().join(MANIFEST)).unwrap()).unwrap();
        runs.push((summary.revisions, summary.capped, manifest.journal_offset));
        if !summary.capped {
            break;
        }
    }

    assert_eq!(runs, [(4, true, after(4)), (2, false, after(6))]);
    let whole = encode(store.path(), full.path());
    let manifest: Manifest =
        serde_json::from_slice(&fs::read(capped.path().join(MANIFEST)).unwrap()).unwrap();
    assert_eq!(manifest, whole);
    for tile in [tile, neighbor] {
        for level in [0, 1, TOP] {
            let page = PageId::new(level, tile.x >> level, tile.y >> level);
            for at in [0, 1_000, 6_000, 61_000, 121_000, 130_000, 181_000] {
                assert!(
                    samples_at(capped.path(), page, at) == samples_at(full.path(), page, at),
                    "page {page:?} at {at}"
                );
            }
        }
    }
}

#[test]
fn a_torn_line_is_read_only_after_its_newline_arrives() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let first = revision(tile, 100, None, Some(&red));
    let second = revision(tile, 200, None, None);
    let (partial, rest) = second.split_at(second.len() / 2);
    append(store.path(), &first);
    append(store.path(), partial);

    let before = encode(store.path(), out.path());
    assert_eq!(before.journal_offset, first.len() as u64);
    assert_eq!(before.end_ms, 100);
    assert!(
        samples_at(out.path(), PageId::of_tile(tile), 200)
            .iter()
            .all(|&pixel| pixel == RED_INDEX)
    );

    append(store.path(), rest);
    let after = encode(store.path(), out.path());
    assert_eq!(after.journal_offset, (first.len() + second.len()) as u64);
    assert_eq!(after.end_ms, 200);
    assert!(
        samples_at(out.path(), PageId::of_tile(tile), 200)
            .iter()
            .all(|&pixel| pixel == 0)
    );
}

#[test]
fn unwatched_gaps_use_the_latest_checkpoint_of_each_run_and_clip_to_the_timelapse() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    append(store.path(), &revision(tile, 150, None, None));
    append(store.path(), &revision(tile, 300, None, None));
    let watched = store.path().join("watched.jsonl");
    fs::write(
        &watched,
        concat!(
            "{\"from_ms\":180,\"to_ms\":220}\n",
            "{\"from_ms\":100,\"to_ms\":120}\n",
            "{\"from_ms\":180,\"to_ms\":210}\n",
            "{\"from_ms\":215,\"to_ms\":250}\n",
            "{\"from_ms\":350,\"to_ms\":400}\n",
            "{\"from_ms\":215,\"to_ms\":280}",
        ),
    )
    .unwrap();
    assert_eq!(
        encode(store.path(), out.path()).unwatched,
        [[150, 180], [250, 300]]
    );

    OpenOptions::new()
        .append(true)
        .open(watched)
        .unwrap()
        .write_all(b"\n")
        .unwrap();
    assert_eq!(
        encode(store.path(), out.path()).unwatched,
        [[150, 180], [280, 300]]
    );
}

#[test]
fn retry_finishes_publishing_a_batch_without_counting_its_revisions_twice() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 3);
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    let blue = object(store.path(), png::BitDepth::Four, &[BLUE], &[255], [0, 0]);
    append(store.path(), &revision(tile, 100, None, Some(&red)));
    append(store.path(), &revision(tile, 120, None, Some(&blue)));
    let obstruction = out.path().join(index_path(PageId::of_tile(tile)));
    fs::create_dir_all(&obstruction).unwrap();

    let failed = Command::new(env!("CARGO_BIN_EXE_wpa-encode"))
        .args([store.path(), out.path()])
        .output()
        .unwrap();
    assert!(!failed.status.success());
    assert!(!out.path().join(MANIFEST).exists());
    fs::remove_dir(obstruction).unwrap();

    let manifest = encode(store.path(), out.path());
    assert_eq!(manifest.activity.counts, [1_000_000]);
    assert!(
        samples_at(out.path(), PageId::of_tile(tile), 100)
            .iter()
            .all(|&pixel| pixel == RED_INDEX)
    );
}

/// Every file under `out` but the lock and the overpaint counting's files, hashed with its
/// path, so two encodes compare byte for byte. The tile times are a hash map, whose order
/// changes from run to run. The golden hashes predate overpaint counting, which leaves the
/// timelapse itself as it was.
fn output_hash(out: &Path) -> String {
    let mut files = Vec::new();
    let mut dirs = vec![out.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap();
            if name == PIXEL_COUNTS || name == ".encode-today" {
                continue;
            }
            if path.is_dir() {
                dirs.push(path);
            } else if !path.ends_with(".encode-lock") {
                files.push(path);
            }
        }
    }
    files.sort();
    let mut hasher = blake3::Hasher::new();
    for path in files {
        let mut bytes = fs::read(&path).unwrap();
        if path.ends_with(".encode-tile-times.json") {
            let times: BTreeMap<u32, u64> = serde_json::from_slice(&bytes).unwrap();
            bytes = serde_json::to_vec(&times).unwrap();
        }
        let name = path.strip_prefix(out).unwrap().to_str().unwrap();
        hasher.update(name.as_bytes());
        hasher.update(&(bytes.len() as u64).to_le_bytes());
        hasher.update(&bytes);
    }
    hasher.finalize().to_hex().to_string()
}

/// Changes that share a time replay as one global sort orders them: unit by unit in Morton
/// order, and within a unit in journal order, whatever page they meet in. A late change in a
/// second run lands, above level 0, after the end the first run reached. The hashes pin
/// every output byte of both runs.
#[test]
fn ties_and_late_changes_replay_as_one_global_order() {
    const GOLDEN: [&str; 2] = [
        "14768ff5ed7d556f1fa9c0a89fead1db5da1135c7d580841c7186d520fb50458",
        "77abec6341fb63328683e7a97a75ddc56e2fb081638fc67d8a85ea55925bee82",
    ];
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    // A and B share a level-1 page, B before A in Morton order; C shares their unit; D is the
    // next unit over, E the one after, both under their level-7 page.
    let [a, b, c, d, e] =
        [(3, 2), (2, 2), (40, 41), (64, 0), (0, 64)].map(|(x, y)| TileId::new(x, y));
    let paint = |seed: u32| {
        painted(store.path(), move |x, y| {
            let hash = (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ seed)
                .wrapping_mul(2_654_435_761);
            PALETTE[1 + (hash >> 16) as usize % 4]
        })
    };
    let runs = [
        vec![
            (e, 1_000, None, Some(paint(1))),
            (a, 1_000, None, Some(paint(2))),
            (d, 1_000, None, Some(paint(3))),
            (b, 1_000, None, Some(paint(4))),
            (c, 1_000, None, Some(paint(5))),
            (a, 2_000, None, Some(paint(6))),
            (b, 5_000, None, Some(paint(7))),
            (e, 2_000, None, None),
        ],
        vec![
            // Late: before B's last change, which already moved their level-1 page on.
            (a, 9_000, Some(3_000), Some(paint(8))),
            (d, 9_000, Some(3_000), Some(paint(9))),
            (b, 6_000, None, Some(paint(10))),
            (c, 6_000, None, Some(paint(11))),
            (b, 6_000, None, Some(paint(12))),
        ],
    ];
    for (run, events) in runs.into_iter().enumerate() {
        for (tile, seen_ms, modified_ms, hash) in events {
            append(
                store.path(),
                &revision(tile, seen_ms, modified_ms, hash.as_deref()),
            );
        }
        encode(store.path(), out.path());
        assert_eq!(output_hash(out.path()), GOLDEN[run], "run {run}");
    }
}

/// A tile's pixel changes count per UTC day, and a change to a pixel already changed that
/// day is an overpaint, even when the earlier change was in an earlier encode. A new day
/// starts afresh; the first capture of a tile counts nothing.
#[test]
fn overpaints_count_pixels_changed_again_the_same_day_across_encodes() {
    const DAY_MS: u64 = 86_400_000;
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(40, 50);
    // Red everywhere but the listed pixels of the top row, which are blue.
    let image = |blue: &'static [u32]| {
        painted(store.path(), move |x, y| {
            let [r, g, b] = if y == 0 && blue.contains(&x) {
                BLUE
            } else {
                RED
            };
            [r, g, b, 255]
        })
    };
    let day = 20_435 * DAY_MS;
    let at = |hours: u64| day + hours * 3_600_000;
    for (hours, blue) in [(1, &[][..]), (2, &[0][..]), (3, &[][..])] {
        append(
            store.path(),
            &revision(tile, at(hours), None, Some(&image(blue))),
        );
    }
    encode(store.path(), out.path());
    append(
        store.path(),
        &revision(tile, at(4), None, Some(&image(&[0]))),
    );
    append(
        store.path(),
        &revision(tile, at(25), None, Some(&image(&[]))),
    );
    encode(store.path(), out.path());

    let mut per_day = BTreeMap::<u32, (u32, u32)>::new();
    for entry in fs::read_dir(out.path().join(PIXEL_COUNTS)).unwrap() {
        for count in decode_pixel_counts(&fs::read(entry.unwrap().path()).unwrap()).unwrap() {
            assert_eq!(count.tile, tile.index());
            let total = per_day.entry(count.day).or_default();
            *total = (total.0 + count.pixels, total.1 + count.overpaints);
        }
    }
    assert_eq!(
        per_day,
        BTreeMap::from([(20_435, (3, 2)), (20_436, (1, 0))])
    );
}

/// A tile first captured fully transparent and painted later in the same encode: every
/// level above replays its paint at the paint's own time, not one state behind.
#[test]
fn a_transparent_first_capture_keeps_the_levels_above_in_step() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let tile = TileId::new(2, 2);
    let solid = |[r, g, b]: [u8; 3], a: u8| move |_, _| [r, g, b, a];
    let states = [
        (1_000, painted(store.path(), solid(HIDDEN, 0))),
        (2_000, painted(store.path(), solid(RED, 255))),
        (3_000, painted(store.path(), solid(BLUE, 255))),
    ];
    for (at, hash) in &states {
        append(store.path(), &revision(tile, *at, None, Some(hash)));
    }
    encode(store.path(), out.path());

    for (at, _) in states {
        for (page, samples) in reduced(out.path(), &PALETTE, &[tile], at) {
            assert!(
                samples_at(out.path(), page, at) == samples,
                "{page:?} at {at}"
            );
        }
    }
}

/// A run whose captures all predate the end the last run reached (a concurrent write landing
/// late in the journal) moves the end past the time its coarse changes are placed at, so a
/// publish cut at the end shows them with level 0.
#[test]
fn a_late_capture_moves_the_end_over_its_coarse_changes() {
    let store = tempdir().unwrap();
    let out = tempdir().unwrap();
    let (early, late) = (TileId::new(2, 2), TileId::new(9, 9));
    let red = object(store.path(), png::BitDepth::Four, &[RED], &[255], [0, 0]);
    append(store.path(), &revision(early, 5_000, None, Some(&red)));
    encode(store.path(), out.path());
    append(store.path(), &revision(late, 4_000, None, Some(&red)));
    let manifest = encode(store.path(), out.path());

    for level in 1..=TOP {
        let page = PageId::of_tile(late).ancestor(level);
        for [_, end] in index(out.path(), page).segments {
            assert!(
                end <= manifest.end_ms,
                "level {level} ends at {end}, after {}",
                manifest.end_ms
            );
        }
    }
}
