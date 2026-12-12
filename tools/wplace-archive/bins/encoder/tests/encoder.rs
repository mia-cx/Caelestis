//! The encoder over two shard stores, publishing into a local directory standing in for the
//! bucket.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use tempfile::{TempDir, tempdir};
use wpa_contracts::TileId;
use wpa_encoder::Encoder;

const TILE: u32 = 1000;
const RED: [u8; 3] = [237, 28, 36];

/// Record that `tile` became all red at `at_ms` in `store`, writing its files directly.
fn capture(store: &Path, tile: TileId, at_ms: u64) {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&RED.repeat((TILE * TILE) as usize))
        .unwrap();
    writer.finish().unwrap();
    let hash = blake3::hash(&png).to_hex().to_string();
    let objects = store.join("objects").join(&hash[..2]);
    fs::create_dir_all(&objects).unwrap();
    fs::write(objects.join(&hash), png).unwrap();
    let line = serde_json::json!({ "tile": tile.index(), "seen_ms": at_ms, "hash": hash, "etag": "e" });
    append(store, &format!("{line}\n"));
}

fn append(store: &Path, text: &str) {
    let journal = store.join("revisions.jsonl");
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(journal)
        .unwrap();
    file.write_all(text.as_bytes()).unwrap();
}

/// A shard's store and timelapse directory.
fn shard(index: u32, root: &TempDir) -> wpa_config::EncodedStore {
    wpa_config::EncodedStore {
        index: Some(index),
        store: root.path().join("store"),
        timelapse: root.path().join("timelapse"),
    }
}

/// A shard whose journal can't be read fails its encode, and the other shard is still
/// encoded and uploaded in the same round. Once the broken one is fixed, its next upload
/// publishes it too.
#[test]
fn an_encoder_with_two_shards_keeps_going_when_one_fails() {
    let (broken, healthy, bucket) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let config = wpa_config::Encoder {
        every: Duration::from_secs(3600),
        encode_every: Duration::from_secs(300),
        max_revisions: 1000,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &broken), shard(1, &healthy)],
    };
    fs::create_dir_all(broken.path().join("store")).unwrap();
    append(&broken.path().join("store"), "not a revision\n");
    capture(&healthy.path().join("store"), TileId::new(900, 1400), 60_000);
    let published = |index: u32| {
        bucket
            .path()
            .join(format!("timelapse/shards/{index}/manifest.json"))
    };
    let mut encoder = Encoder::new(&config).unwrap();

    let now = Instant::now();
    assert!(!encoder.round(now), "nothing left to encode");
    assert!(published(1).exists());
    assert!(!published(0).exists());

    fs::remove_file(broken.path().join("store/revisions.jsonl")).unwrap();
    capture(&broken.path().join("store"), TileId::new(2, 3), 60_000);
    encoder.round(now + config.every);
    assert!(published(0).exists());
}
