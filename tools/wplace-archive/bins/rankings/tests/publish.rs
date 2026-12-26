//! Made-up records, written by the recorder's own logs, as they come out in a bucket.
//!
//! The bucket is also what `apps/museum/src/lib/rankings/source.test.ts` reads, from
//! `apps/museum/src/lib/fixtures/rankings`. After a change of format, write it anew with
//! `UPDATE_FIXTURE=1 cargo test -p wpa-rankings`.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use flate2::read::GzDecoder;
use serde_json::{Value, json};
use tempfile::TempDir;
use wpa_leaderboards::alliance_log::{AllianceLog, Image, Images, store_image};
use wpa_leaderboards::board::{Board, RegionId};
use wpa_leaderboards::clock::{DAY, HOUR, MINUTE, SECOND};
use wpa_leaderboards::log::{Log, Sweep};
use wpa_publish::mock::{MockBucket, Op};
use wpa_rankings::pack::{KEEP, Manifest, Part};
use wpa_rankings::Publisher;

/// 2026-12-26T00:00:00Z, the reset the records go across.
const RESET: u64 = 1_798_243_200_000;
const PLAYERS: Board = Board::Worldwide { kind: "player", period: "today" };
const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../apps/museum/src/lib/fixtures/rankings");

fn player(id: u32, pixels: u64) -> Value {
    json!({
        "id": id, "name": format!("Player {id}"), "pixelsPainted": pixels, "avatarSeed": format!("seed-{id}"),
        "allianceId": 7, "allianceName": "Seven", "equippedFlag": 75,
        "discord": "PRIVATE", "discordId": "PRIVATE", "frameUrl": "PRIVATE", "addedByWplace": "PRIVATE",
    })
}

fn answer(log: &mut Log, board: Board, at: u64, rows: &[Value]) {
    assert!(log.answer(board, at, 5, &serde_json::to_vec(rows).unwrap()).unwrap());
}

fn end_sweep(log: &mut Log, at: u64) {
    log.sweep(&Sweep { sweep: "worldwide", at, ms: 5, boards: 1, answered: 1, unread_stores: 0 }).unwrap();
}

fn pin(id: u32, name: &str, latitude: f64) -> (u32, Value) {
    let pin = json!({"allianceId": id, "allianceName": name, "avatarSeed": format!("seed-{id}"), "pictureVersionId": 3,
        "latitude": latitude, "longitude": 90.0, "addedByWplace": "PRIVATE"});
    (id, pin)
}

fn profile(log: &mut AllianceLog, dir: &Path, at: u64, id: u32, name: &str, latitude: Option<f64>) {
    profile_of(log, dir, at, id, name, latitude, 3);
}

/// A canvas of 8 pixels with one of them painted in `colour`.
fn canvas(colour: [u8; 4]) -> Vec<u8> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 4, 2);
    encoder.set_color(png::ColorType::Rgba);
    let pixels = [[0; 20].as_slice(), &colour, &[0; 8]].concat();
    encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
    png
}

/// A profile with its picture at `version`, whose bytes differ by version.
fn profile_of(log: &mut AllianceLog, dir: &Path, at: u64, id: u32, name: &str, latitude: Option<f64>, version: u64) {
    let png = |kind: &str| [b"\x89PNG\r\n\x1a\n".as_slice(), kind.as_bytes(), &id.to_be_bytes(), &[version as u8]].concat();
    let stored = |kind| Some(Image { v: version, hash: store_image(dir, &png(kind)).unwrap().unwrap() });
    // Repainted every day, but for alliance 8's, which stays blank.
    let paint = if id == 8 { [0; 4] } else { [id as u8, version as u8, (at / DAY) as u8, 255] };
    let canvas = store_image(dir, &canvas(paint)).unwrap().unwrap();
    let images = Images { picture: stored("picture"), banner: None, canvas: latitude.map(|_| Image { v: version, hash: canvas }) };
    let profile = json!({
        "id": id, "name": name, "description": "We **paint**.\n\nJoin!", "descriptionMode": "markdown", "pixelsPainted": at / DAY % 10_000 * 1_000 + at % 1_000,
        "members": 4, "createdAt": "2025-08-01T00:00:00.5Z", "avatarSeed": format!("seed-{id}"), "pictureVersionId": version,
        "headquarters": latitude.map(|latitude| json!({"latitude": latitude, "longitude": 90.0})),
        "discordInvite": "PRIVATE", "joinPolicy": "PRIVATE",
    });
    log.profile(id, at, profile, Some(json!({"eventHwm": 3, "addedByWplace": "PRIVATE"})), images).unwrap();
}

/// Records from December 25, 09:00 on, across the reset, with nothing from 02:00 to 05:00.
fn record(dir: &Path) {
    let mut log = Log::open(dir, RESET - DAY).unwrap();
    let mut pictured = player(1, 100);
    pictured["picture"] = json!("data:image/png;base64,iVBORw0KGgo=");
    let morning = RESET - 15 * HOUR;
    answer(&mut log, PLAYERS, morning, &[pictured.clone()]);
    let alliance = json!({"id": 7, "name": "Seven", "avatarSeed": "seed-7", "pictureVersionId": 4, "pixelsPainted": 90});
    answer(&mut log, Board::Worldwide { kind: "alliance", period: "week" }, morning, &[alliance]);
    answer(&mut log, Board::Worldwide { kind: "country", period: "month" }, morning, &[json!({"id": 75, "pixelsPainted": 80})]);
    let region = json!({"id": 4212, "name": "Paris", "number": 3, "countryId": 75, "cityId": 9, "pixelsPainted": 70, "lastLatitude": 1.5});
    answer(&mut log, Board::Worldwide { kind: "region", period: "all-time" }, morning, &[region]);
    // The first round is complete a second later.
    let own = ["player/today", "alliance/week", "country/month", "region/all-time/0"];
    for board in Board::worldwide().filter(|board| !own.contains(&board.to_string().as_str())) {
        answer(&mut log, board, morning + SECOND, &[]);
    }
    answer(&mut log, Board::RegionPlayers(RegionId(4212)), morning + 2 * MINUTE, &[player(2, 5)]);
    answer(&mut log, Board::RegionAlliances(RegionId(4212)), morning + 2 * MINUTE, &[]);
    let mut linked = player(4, 9);
    linked["picture"] = json!("https://example.com/PRIVATE.png");
    answer(&mut log, Board::RegionPlayers(RegionId(900)), morning + 2 * MINUTE, &[linked]);
    // As it still was.
    answer(&mut log, Board::RegionPlayers(RegionId(4212)), morning + HOUR, &[player(2, 5)]);
    answer(&mut log, PLAYERS, RESET - 10 * SECOND, &[player(2, 300), pictured]);
    end_sweep(&mut log, RESET - 10 * SECOND);
    answer(&mut log, PLAYERS, RESET + 5 * SECOND, &[player(3, 1)]);
    answer(&mut log, PLAYERS, RESET + 2 * HOUR, &[player(3, 50)]);
    log.gap(PLAYERS, RESET + 3 * HOUR, "HTTP 503").unwrap();
    answer(&mut log, PLAYERS, RESET + 5 * HOUR, &[player(3, 60)]);
    end_sweep(&mut log, RESET + 5 * HOUR);

    // Alliances since November: 7 moves, 8 is renamed, 9 loses its headquarters, 10 ends.
    let november = RESET - 30 * DAY;
    let mut log = AllianceLog::open(dir, november).unwrap();
    let start = BTreeMap::from([pin(7, "Seven", 0.0), pin(8, "Eight", 10.0), pin(9, "Nine", 20.0), pin(10, "Ten", 30.0)]);
    log.sweep(november, 5, 1, start).unwrap();
    for (id, name, latitude) in [(7, "Seven", 0.0), (8, "Eight", 10.0), (9, "Nine", 20.0), (10, "Ten", 30.0)] {
        profile(&mut log, dir, november + u64::from(id), id, name, Some(latitude));
    }
    profile(&mut log, dir, november + 2 * DAY + 10, 10, "Ten", Some(30.0));
    let changed = BTreeMap::from([pin(7, "Seven", 45.0), pin(8, "Huit", 10.0)]);
    log.sweep(RESET, 5, 1, changed).unwrap();
    profile(&mut log, dir, RESET + 7, 7, "Seven", Some(45.0));
    profile(&mut log, dir, RESET + 8, 8, "Huit", Some(10.0));
    profile(&mut log, dir, RESET + 9, 9, "Nine", None);
    log.gone(10, RESET + 10).unwrap();
    log.flush().unwrap();
}

/// Everything published but the pictures, unpacked: the manifest, then every chunk.
fn unpack(objects: &BTreeMap<String, Vec<u8>>) -> Vec<Value> {
    let Some(manifest) = objects.get("rankings/manifest.json") else { return Vec::new() };
    let named: Manifest = serde_json::from_slice(manifest).unwrap();
    let mut chunks = vec![serde_json::from_slice(manifest).unwrap()];
    let chunk = |part: &Part, from: u64, to: u64| -> Value {
        let pack = &objects[&format!("rankings/packs/{}.pack", part.pack)];
        let mut json = String::new();
        GzDecoder::new(&pack[from as usize..to as usize]).read_to_string(&mut json).unwrap();
        serde_json::from_str(&json).unwrap()
    };
    let worlds = named.days.values().filter_map(|day| day.world.as_ref());
    for part in worlds.chain(named.months.values()) {
        chunks.extend(part.at.windows(2).filter(|at| at[0] < at[1]).map(|at| chunk(part, at[0], at[1])));
    }
    for part in named.days.values().filter_map(|day| day.regions.as_ref()) {
        let blocks: BTreeMap<u32, [u64; 2]> = serde_json::from_value(chunk(part, part.at[0], part.at[1])).unwrap();
        chunks.extend(blocks.values().map(|[from, to]| chunk(part, *from, *to)));
    }
    chunks
}

/// Every picture a chunk names is there.
fn check_pictures(objects: &BTreeMap<String, Vec<u8>>) {
    fn hashes(value: &Value, found: &mut Vec<String>) {
        match value {
            Value::String(text) if text.len() == 32 && text.bytes().all(|byte| byte.is_ascii_hexdigit()) => found.push(text.clone()),
            Value::Array(values) => values.iter().for_each(|value| hashes(value, found)),
            Value::Object(values) => values.values().for_each(|value| hashes(value, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    // The manifest comes first, and names only packs and the pictures left out.
    unpack(objects).iter().skip(1).for_each(|chunk| hashes(chunk, &mut found));
    for hash in found {
        assert!(objects.contains_key(&format!("rankings/pictures/{hash}.png")), "{hash} is missing");
    }
}

fn publisher(dir: &Path, bucket: &MockBucket, keep: Duration) -> Publisher {
    Publisher::new(dir, bucket.client.clone(), false, keep)
}

/// Proves only listed fields are published, and that what is published is what the page's own
/// tests read.
#[test]
fn only_listed_fields_are_published() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    record(dir.path());
    bucket.runtime.block_on(publisher(dir.path(), &bucket, KEEP).tick()).unwrap();
    let objects = bucket.objects();
    check_pictures(&objects);
    let published = format!("{:?}", unpack(&objects));
    assert!(published.contains("Player 2") && published.contains("Huit"));
    for private in ["PRIVATE", "discord", "https:", "\"v\""] {
        assert!(!published.contains(private), "{private}");
    }
    // A headquarters' row ends with its alliance's pixels, or with when they were recorded.
    let mut lengths = Vec::new();
    for row in unpack(&objects).iter().filter_map(|chunk| chunk.get("headquarters")?.as_array()).flatten() {
        let row = row.as_array().unwrap();
        assert!(row[6..].iter().all(Value::is_u64), "{row:?}");
        lengths.push(row.len());
    }
    lengths.sort_unstable();
    lengths.dedup();
    assert_eq!(lengths, [9, 10]);
    // A canvas is published as it was recorded, unless nothing is painted on it.
    let painted = canvas([7, 3, ((RESET + 7) / DAY) as u8, 255]);
    assert!(objects.values().any(|bytes| *bytes == painted));
    assert!(objects.values().all(|bytes| *bytes != canvas([0; 4])));

    let fixture = Path::new(FIXTURE);
    let files: BTreeMap<_, _> = objects.iter().map(|(key, bytes)| (key.strip_prefix("rankings/").unwrap(), bytes)).collect();
    if std::env::var_os("UPDATE_FIXTURE").is_some() {
        let _ = fs::remove_dir_all(fixture);
        for (name, bytes) in &files {
            let path = fixture.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
    }
    for (name, bytes) in files {
        assert!(fs::read(fixture.join(name)).is_ok_and(|kept| kept == *bytes), "{name} differs: see the top of this file");
    }
}

/// Proves that wherever an upload stops, the first or one that replaces packs, what the manifest
/// names is there, and that a restart then publishes the rest.
#[test]
fn a_crash_between_any_two_uploads_leaves_the_bucket_whole() {
    let (dir, aside) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    record(dir.path());
    let whole = MockBucket::new();
    whole.runtime.block_on(publisher(dir.path(), &whole, KEEP).tick()).unwrap();
    let november = dir.path().join("alliances/2026-11-26.jsonl.zst");
    let kept = aside.path().join("day");
    fs::rename(&november, &kept).unwrap();

    let bucket = MockBucket::new();
    for backfilled in [false, true] {
        if backfilled {
            fs::rename(&kept, &november).unwrap();
        }
        let before = bucket.objects().get("rankings/manifest.json").cloned();
        // Each run starts from what the ones before left, and gets one upload further.
        for allowed in 0.. {
            bucket.accept_writes(Some(allowed));
            let published = bucket.runtime.block_on(publisher(dir.path(), &bucket, Duration::ZERO).tick());
            let objects = bucket.objects();
            check_pictures(&objects);
            if published.is_ok() {
                assert!(allowed > 2, "{allowed}");
                break;
            }
            assert_eq!(objects.get("rankings/manifest.json"), before.as_ref());
        }
    }
    let manifest = "rankings/manifest.json";
    assert!(bucket.objects()[manifest] == whole.objects()[manifest]);
}

/// Proves a restart uploads nothing again, that a frame still being written waits until it is
/// whole, and that a replaced pack stays for readers of the last manifest.
#[test]
fn a_restart_publishes_only_what_is_new() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    record(dir.path());
    bucket.runtime.block_on(publisher(dir.path(), &bucket, KEEP).tick()).unwrap();
    let before = bucket.objects();
    bucket.take_requests();

    let later = RESET + 6 * HOUR;
    let day = dir.path().join("days/2026-12-26.jsonl.zst");
    let recorded = fs::read(&day).unwrap();
    let mut log = Log::open(dir.path(), later).unwrap();
    answer(&mut log, PLAYERS, later, &[player(3, 61)]);
    end_sweep(&mut log, later);
    let grown = fs::read(&day).unwrap();
    fs::write(&day, &grown[..grown.len() - 1]).unwrap();
    let mut restarted = publisher(dir.path(), &bucket, KEEP);
    bucket.runtime.block_on(restarted.tick()).unwrap();
    assert!(bucket.take_requests().iter().all(|(op, _)| *op != Op::Put));

    fs::File::create(&day).unwrap().write_all(&grown).unwrap();
    assert!(grown.starts_with(&recorded));
    bucket.runtime.block_on(restarted.tick()).unwrap();
    let puts: Vec<_> = bucket.take_requests().into_iter().filter(|(op, _)| *op == Op::Put).map(|(_, key)| key).collect();
    assert_eq!((puts.len(), puts[1].as_str()), (2, "rankings/manifest.json"));
    let objects = bucket.objects();
    assert!(before.keys().all(|key| objects.contains_key(key)));
    assert!(format!("{:?}", unpack(&objects)).contains("61"));

    bucket.runtime.block_on(publisher(dir.path(), &bucket, Duration::ZERO).tick()).unwrap();
    let packs = bucket.objects().keys().filter(|key| key.contains("packs")).count();
    assert_eq!(packs, before.keys().filter(|key| key.contains("packs")).count());
}

/// Proves days backfilled after later ones were published join them.
#[test]
fn a_backfill_publishes_the_months_it_changes() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    record(dir.path());
    let november = "alliances/2026-11-26.jsonl.zst";
    let aside = TempDir::new().unwrap();
    fs::rename(dir.path().join(november), aside.path().join("day")).unwrap();
    let mut running = publisher(dir.path(), &bucket, KEEP);
    bucket.runtime.block_on(running.tick()).unwrap();
    assert_eq!(bucket.objects().keys().filter(|key| key.contains("packs")).count(), 5);
    fs::rename(aside.path().join("day"), dir.path().join(november)).unwrap();
    bucket.runtime.block_on(running.tick()).unwrap();

    let at_once = MockBucket::new();
    at_once.runtime.block_on(publisher(dir.path(), &at_once, KEEP).tick()).unwrap();
    let months = |bucket: &MockBucket| {
        let manifest: Manifest = serde_json::from_slice(&bucket.objects()["rankings/manifest.json"]).unwrap();
        (manifest.months, manifest.start, manifest.read)
    };
    assert_eq!(months(&bucket), months(&at_once));
}

/// Proves an alliance's picture recorded after the boards and headquarters it belongs on were
/// published joins them, before and after a restart, and only once.
#[test]
fn a_late_picture_joins_what_was_published_without_it() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    record(dir.path());
    // November: a headquarters of alliance 11, whose picture isn't recorded.
    let mut log = AllianceLog::open(dir.path(), RESET - 29 * DAY).unwrap();
    let pins = [pin(7, "Seven", 0.0), pin(8, "Eight", 10.0), pin(9, "Nine", 20.0), pin(10, "Ten", 30.0), pin(11, "Eleven", 40.0)];
    log.sweep(RESET - 29 * DAY, 5, 1, BTreeMap::from(pins)).unwrap();
    let mut running = publisher(dir.path(), &bucket, KEEP);
    bucket.runtime.block_on(running.tick()).unwrap();
    let manifest = || -> Manifest { serde_json::from_slice(&bucket.objects()["rankings/manifest.json"]).unwrap() };
    let before = manifest();
    assert_eq!(before.days["2026-12-25"].lacks, [(7, 4)]);

    let mut log = AllianceLog::open(dir.path(), RESET).unwrap();
    profile(&mut log, dir.path(), RESET + HOUR, 11, "Eleven", None);
    log.flush().unwrap();
    bucket.runtime.block_on(running.tick()).unwrap();
    assert_ne!(manifest().months["2026-11"], before.months["2026-11"]);
    assert_eq!(manifest().days, before.days);

    profile_of(&mut log, dir.path(), RESET + 2 * HOUR, 7, "Seven", Some(45.0), 4);
    log.flush().unwrap();
    bucket.runtime.block_on(publisher(dir.path(), &bucket, KEEP).tick()).unwrap();
    let fresh = MockBucket::new();
    fresh.runtime.block_on(publisher(dir.path(), &fresh, KEEP).tick()).unwrap();
    assert_eq!(manifest(), serde_json::from_slice(&fresh.objects()["rankings/manifest.json"]).unwrap());
    assert_ne!(manifest().days["2026-12-25"].world, before.days["2026-12-25"].world);
    assert!(manifest().days["2026-12-25"].lacks.is_empty());
}

/// Proves the start is the first moment with something to show: every worldwide board, though the
/// first round missed one, and the headquarters, though a profile came before them.
#[test]
fn the_start_has_something_to_show() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    let mut running = publisher(dir.path(), &bucket, KEEP);
    let mut start = || {
        bucket.runtime.block_on(running.tick()).unwrap();
        let manifest: Manifest = serde_json::from_slice(&bucket.objects()["rankings/manifest.json"]).unwrap();
        (manifest.start.boards, manifest.start.alliances)
    };
    let mut boards = Log::open(dir.path(), RESET).unwrap();
    let mut alliances = AllianceLog::open(dir.path(), RESET).unwrap();
    for (board, second) in Board::worldwide().zip(1..).filter(|(board, _)| *board != PLAYERS) {
        answer(&mut boards, board, RESET + second * SECOND, &[]);
    }
    end_sweep(&mut boards, RESET);
    profile(&mut alliances, dir.path(), RESET, 7, "Seven", Some(0.0));
    alliances.flush().unwrap();
    assert_eq!(start(), (None, None));

    // The missed board is asked again, and the next round comes after.
    for minute in [1, 15] {
        answer(&mut boards, PLAYERS, RESET + minute * MINUTE, &[]);
    }
    end_sweep(&mut boards, RESET + 15 * MINUTE);
    for hour in [1, 2] {
        alliances.sweep(RESET + hour * HOUR, 5, 1, BTreeMap::from([pin(7, "Seven", 0.0)])).unwrap();
    }
    assert_eq!(start(), (Some(RESET + MINUTE), Some(RESET + HOUR)));
}

/// Proves a new record of an alliance uploads only the pictures that changed, after a restart too.
#[test]
fn an_unchanged_picture_is_uploaded_once() {
    let (dir, bucket) = (TempDir::new().unwrap(), MockBucket::new());
    record(dir.path());
    let mut running = publisher(dir.path(), &bucket, KEEP);
    bucket.runtime.block_on(running.tick()).unwrap();
    let mut log = AllianceLog::open(dir.path(), RESET + HOUR).unwrap();
    let mut pictures = |publisher: &mut Publisher, at: u64| {
        profile(&mut log, dir.path(), at, 7, "Seven", Some(45.0));
        log.flush().unwrap();
        bucket.take_requests();
        bucket.runtime.block_on(publisher.tick()).unwrap();
        let puts = bucket.take_requests().into_iter().filter(|(op, _)| *op == Op::Put);
        puts.filter(|(_, key)| key.contains("pictures")).count()
    };
    assert_eq!(pictures(&mut running, RESET + HOUR), 0);
    assert_eq!(pictures(&mut publisher(dir.path(), &bucket, KEEP), RESET + 2 * HOUR), 0);
    // The next day its canvas is repainted.
    assert_eq!(pictures(&mut publisher(dir.path(), &bucket, KEEP), RESET + DAY), 1);
}
