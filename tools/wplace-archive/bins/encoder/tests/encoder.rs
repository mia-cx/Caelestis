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
    let line =
        serde_json::json!({ "tile": tile.index(), "seen_ms": at_ms, "hash": hash, "etag": "e" });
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
        index,
        store: root.path().join("store"),
        timelapse: root.path().join("timelapse"),
    }
}

#[cfg(unix)]
#[tokio::test]
async fn sigterm_stops_the_encoder_within_the_pod_grace_period() {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::process::Command;

    let dir = tempdir().unwrap();
    let root = dir.path().display();
    let config = dir.path().join("encoder.toml");
    capture(&dir.path().join("store"), TileId::new(0, 0), 60_000);
    fs::write(
        &config,
        format!(
            r#"
every = "1h"
timelapse = "{root}/top"
bucket = "local"
endpoint = "file://{root}/bucket"
[[shards]]
index = 0
store = "{root}/store"
timelapse = "{root}/shard"
"#
        ),
    )
    .unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_wpa-encoder"))
        .arg(config)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    tokio::time::timeout(Duration::from_secs(30), async {
        lines.next_line().await.unwrap().expect("encoder started");
        let pid = child.id().unwrap().to_string();
        assert!(
            Command::new("kill")
                .args(["-TERM", &pid])
                .status()
                .await
                .unwrap()
                .success()
        );
        assert!(child.wait().await.unwrap().success());
    })
    .await
    .expect("encoder stopped");
}

/// A shard whose journal can't be read fails its encode, and the other shard is still
/// encoded, its backlog a batch a round with no wait between. The archive has one clock, so nothing is published until every shard has
/// encoded; once the broken one is fixed, the next round publishes both, up to the earlier
/// of their ends.
#[test]
fn an_encoder_keeps_encoding_when_a_shard_fails_and_publishes_once_all_have() {
    let (broken, healthy, own, bucket) = (
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
    );
    let config = wpa_config::Encoder {
        every: Duration::from_secs(3600),
        timelapse: own.path().to_owned(),
        encode_every: Duration::from_secs(300),
        max_revisions: 1,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &broken), shard(1, &healthy)],
    };
    fs::create_dir_all(broken.path().join("store")).unwrap();
    append(&broken.path().join("store"), "not a revision\n");
    // Shard 1 is in the canvas's lower half.
    capture(
        &healthy.path().join("store"),
        TileId::new(900, 1400),
        60_000,
    );
    capture(
        &healthy.path().join("store"),
        TileId::new(900, 1400),
        90_000,
    );
    let manifest = || -> Option<wpa_codec::pack::PackedManifest> {
        let path = bucket.path().join("timelapse/manifest.json");
        Some(serde_json::from_slice(&fs::read(path).ok()?).unwrap())
    };
    let mut encoder = Encoder::new(&config).unwrap();

    let now = Instant::now();
    assert!(
        encoder.round(now),
        "the healthy shard has more, whatever the other did"
    );
    while encoder.round(now) {}
    assert!(healthy.path().join("timelapse/manifest.json").exists());
    assert!(manifest().is_none(), "the archive waits for every shard");

    fs::remove_file(broken.path().join("store/revisions.jsonl")).unwrap();
    capture(&broken.path().join("store"), TileId::new(2, 3), 60_000);
    encoder.round(now);
    let published = manifest().expect("published once every shard has encoded");
    assert_eq!(published.timelapse.end_ms, 60_000, "the earlier end");
    let keys: Vec<_> = fs::read_dir(bucket.path().join("timelapse"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(keys.len(), 2, "one manifest and its packs: {keys:?}");
}

/// A publish that fails waits `encode_every` before trying again, twice as long after each
/// further failure, and never longer than `every`, while every round still encodes.
#[test]
fn a_failed_publish_backs_off_up_to_the_publish_interval() {
    const MINUTE: Duration = Duration::from_secs(60);
    /// Longer than any round takes.
    const STEP: Duration = Duration::from_secs(30);
    let (root, own, bucket) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let config = wpa_config::Encoder {
        every: 20 * MINUTE,
        timelapse: own.path().to_owned(),
        encode_every: 5 * MINUTE,
        max_revisions: 1000,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &root)],
    };
    let store = root.path().join("store");
    capture(&store, TileId::new(2, 3), 60_000);
    let mut encoder = Encoder::new(&config).unwrap();
    // A file in the bucket's directory's place: every upload fails until it is back.
    let (destination, parked) = (
        bucket.path().join("timelapse"),
        bucket.path().join("parked"),
    );
    let down = || {
        fs::rename(&destination, &parked).unwrap();
        fs::write(&destination, "").unwrap();
    };
    let up = || {
        fs::remove_file(&destination).unwrap();
        fs::rename(&parked, &destination).unwrap();
    };
    let published = || -> Option<u64> {
        let bytes = fs::read(destination.join("manifest.json")).ok()?;
        let manifest: wpa_codec::pack::PackedManifest = serde_json::from_slice(&bytes).unwrap();
        Some(manifest.upload)
    };
    // Each wait counts from when the upload before ended, a moment after its round began:
    // the `n`th round comes `n` steps after its minute.
    let start = Instant::now();
    let at = |minutes: u32, n: u32| start + minutes * MINUTE + n * STEP;
    let fail_at = |encoder: &mut Encoder, at: Instant| {
        down();
        encoder.round(at);
        up();
    };
    // Fails at 0 and 5 minutes, so the next try is 10 minutes after.
    fail_at(&mut encoder, at(0, 0));
    fail_at(&mut encoder, at(5, 1));
    encoder.round(at(15, 0));
    assert_eq!(published(), None, "not yet due");
    encoder.round(at(15, 2));
    let first = published().expect("published once due");

    // Next due at 35: failures there and at 40, 50 and 70 wait 5, 10, 20 and then 20, not 40.
    capture(&store, TileId::new(2, 3), 120_000);
    capture(&store, TileId::new(5, 3), 120_000);
    for (minutes, n) in [(35, 3), (40, 4), (50, 5), (70, 6)] {
        fail_at(&mut encoder, at(minutes, n));
    }
    encoder.round(at(90, 0));
    assert_eq!(published(), Some(first), "not yet due");
    encoder.round(at(90, 7));
    assert!(
        published() > Some(first),
        "the wait stops growing at the interval"
    );
}

/// A restarted encoder publishes `every` after the last publish that succeeded, not at once.
#[test]
fn a_restart_keeps_the_publish_schedule() {
    const HOUR: Duration = Duration::from_secs(3600);
    let (root, own, bucket) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let config = wpa_config::Encoder {
        every: HOUR,
        timelapse: own.path().to_owned(),
        encode_every: Duration::from_secs(300),
        max_revisions: 1000,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &root)],
    };
    let published = || -> u64 {
        let bytes = fs::read(bucket.path().join("timelapse/manifest.json")).unwrap();
        serde_json::from_slice::<wpa_codec::pack::PackedManifest>(&bytes)
            .unwrap()
            .upload
    };
    let store = root.path().join("store");
    capture(&store, TileId::new(2, 3), 60_000);
    Encoder::new(&config).unwrap().round(Instant::now());
    let first = published();

    capture(&store, TileId::new(5, 3), 120_000);
    let mut restarted = Encoder::new(&config).unwrap();
    let now = Instant::now();
    restarted.round(now);
    assert_eq!(published(), first, "the last publish was just now");
    restarted.round(now + HOUR);
    assert!(published() > first, "due an hour after it");
}

/// An encoder whose schedule a power loss left empty starts, and publishes at once.
#[test]
fn an_empty_schedule_publishes_at_once() {
    let (root, own, bucket) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let config = wpa_config::Encoder {
        every: Duration::from_secs(3600),
        timelapse: own.path().to_owned(),
        encode_every: Duration::from_secs(300),
        max_revisions: 1000,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &root)],
    };
    capture(&root.path().join("store"), TileId::new(2, 3), 60_000);
    fs::write(own.path().join(".publish-due"), "").unwrap();
    Encoder::new(&config).unwrap().round(Instant::now());
    assert!(bucket.path().join("timelapse/manifest.json").exists());
}

/// An encoder restarted while the bucket is down keeps the failed publishes' wait, and the
/// next failure waits twice as long as the last, rather than trying again at once.
#[test]
fn a_restart_keeps_the_wait_after_failed_publishes() {
    const MINUTE: Duration = Duration::from_secs(60);
    /// Longer than any round takes.
    const SLACK: Duration = Duration::from_secs(30);
    let (root, own, bucket) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let config = wpa_config::Encoder {
        every: 60 * MINUTE,
        timelapse: own.path().to_owned(),
        encode_every: 5 * MINUTE,
        max_revisions: 1000,
        bucket: "timelapse".to_owned(),
        endpoint: format!("file://{}", bucket.path().display()),
        shards: vec![shard(0, &root)],
    };
    capture(&root.path().join("store"), TileId::new(2, 3), 60_000);
    let (destination, parked) = (
        bucket.path().join("timelapse"),
        bucket.path().join("parked"),
    );
    // A file in the bucket's directory's place: every upload fails until it is back.
    let down = || {
        fs::rename(&destination, &parked).unwrap();
        fs::write(&destination, "").unwrap();
    };
    let up = || {
        fs::remove_file(&destination).unwrap();
        fs::rename(&parked, &destination).unwrap();
    };
    let mut encoder = Encoder::new(&config).unwrap();
    down();
    // Fails at 0 and 5 minutes, so the next try is at 15.
    let start = Instant::now();
    encoder.round(start);
    encoder.round(start + 5 * MINUTE + SLACK);

    up();
    let mut restarted = Encoder::new(&config).unwrap();
    down();
    restarted.round(start + 14 * MINUTE);
    restarted.round(start + 15 * MINUTE + 2 * SLACK);
    // Three failures: the next try waits 20 minutes.
    up();
    restarted.round(start + 35 * MINUTE + SLACK);
    assert!(
        !destination.join("manifest.json").exists(),
        "not due until 35 minutes after the third failure ended"
    );
    restarted.round(start + 35 * MINUTE + 3 * SLACK);
    assert!(destination.join("manifest.json").exists(), "due then");
}
