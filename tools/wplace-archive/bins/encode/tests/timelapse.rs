use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;
use wpa_codec::Decoder;
use wpa_codec::manifest::{MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path};
use wpa_contracts::TileId;
use wpa_pyramid::{PAGE_SAMPLES, PageId, TILE, TOP};

const JOURNAL: &str = "revisions.jsonl";
const RED: [u8; 3] = [224, 52, 48];
const BLUE: [u8; 3] = [49, 89, 219];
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
    let result = Command::new(env!("CARGO_BIN_EXE_wpa-encode"))
        .args([store, out])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&fs::read(out.join(MANIFEST)).unwrap()).unwrap()
}

fn index(out: &Path, page: PageId) -> PageIndex {
    serde_json::from_slice(&fs::read(out.join(index_path(page))).unwrap()).unwrap()
}

fn samples_at(out: &Path, page: PageId, at: u64) -> Vec<u8> {
    let Some(segment) = index(out, page).segment_at(at) else {
        return vec![0; PAGE_SAMPLES];
    };
    let bytes = fs::read(out.join(segment_path(page, segment))).unwrap();
    let mut decoder = Decoder::new(&bytes).unwrap();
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
        &[128, 255],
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
    assert_eq!(
        manifest.palette,
        [[0, 0, 0, 0], [224, 52, 48, 255], [49, 89, 219, 128]]
    );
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

    for level in [0, 4] {
        let page = PageId::new(level, tile.x >> level, tile.y >> level);
        for (at, pair) in [
            (100, [0, 0]),
            (199, [0, 0]),
            (200, [1, 0]),
            (249, [1, 0]),
            (250, [2, 1]),
            (350, [0, 0]),
        ] {
            let mut expected = vec![0; PAGE_SAMPLES];
            page.window(tile)
                .unwrap()
                .copy(&pair.repeat(PIXELS / 2), &mut expected);
            assert!(
                samples_at(out.path(), page, at) == expected,
                "level {level} at {at}"
            );
        }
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
        [[1_000, 61_000], [121_000, 181_000]]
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
    assert_eq!(
        appended.activity.counts,
        [0, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000]
    );
    assert_eq!(
        index(incremental.path(), level_zero).segments,
        [[1_000, 61_000], [121_000, 181_000], [241_000, 301_000]]
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            fs::metadata(closed).unwrap().ino(),
            fs::metadata(original).unwrap().ino()
        );
    }

    for tile in [tile, neighbor] {
        for level in [0, 1, TOP] {
            let page = PageId::new(level, tile.x >> level, tile.y >> level);
            for at in [
                0, 1_000, 6_000, 61_000, 121_000, 181_000, 200_000, 241_000, 301_000,
            ] {
                assert!(
                    samples_at(incremental.path(), page, at) == samples_at(full.path(), page, at),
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
            .all(|&pixel| pixel == 1)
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
            .all(|&pixel| pixel == 1)
    );
}
