//! A made-up alliance database becomes the records `wpa-leaderboards` keeps.

use std::fs;

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use wpa_backfill::alliances::{convert, day, is_recorded};
use wpa_leaderboards::alliance_log::{AllianceLog, day_path, image_path};
use wpa_leaderboards::clock::DAY;

/// 2026-08-31T00:00:00Z.
const MIDNIGHT: u64 = 1_788_134_400_000;

/// Proves a crawl that began before midnight becomes one day's records, with each row's own time
/// and pictures, which the recorder carries on from.
#[test]
fn a_database_becomes_a_day_of_records() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("crawl.db");
    let database = Connection::open(&path).unwrap();
    database.execute_batch("CREATE TABLE alliances (last_updated DATETIME, alliance_id INT PRIMARY KEY, resp_alliances TEXT,
        resp_headquarters TEXT, profile_picture BLOB, banner_image BLOB, headquarters_image BLOB)").unwrap();
    for (id, at, picture) in [(7, "2026-08-30 23:59:59", Some(b"\x89PNG\r\n\x1a\npicture".as_slice())), (8, "2026-08-31 00:00:19", None)] {
        let anchor = json!({"latitude": 48.5, "longitude": 8.25});
        let profile = json!({"id": id, "name": format!("Alliance {id}"), "avatarSeed": "seed", "pictureVersionId": picture.map(|_| 3), "headquarters": anchor});
        let headquarters = json!({"allianceId": id, "anchor": anchor, "eventHwm": 22});
        database.execute("INSERT INTO alliances VALUES (?, ?, ?, ?, ?, NULL, ?)",
            params![at, id, profile.to_string(), headquarters.to_string(), picture, b"\x89PNG\r\n\x1a\ncanvas"]).unwrap();
    }
    drop(database);

    let name = day("alliances/alliances_2026-08-31T00-14-02Z.db").unwrap();
    assert_eq!(convert(&path, dir.path(), name).unwrap(), 2);
    assert!(is_recorded(dir.path(), "2026-08-31"));
    let file = fs::File::open(day_path(dir.path(), name)).unwrap();
    let text = std::io::read_to_string(zstd::Decoder::new(file).unwrap()).unwrap();
    let lines: Vec<Value> = text.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let times: Vec<_> = lines.iter().map(|line| line["at"].as_u64().unwrap()).collect();
    assert_eq!(times, [MIDNIGHT - 1_000, MIDNIGHT + 19_000, MIDNIGHT + 19_000]);
    assert_eq!(lines[2]["headquarters"][0], json!({"allianceId": 7, "allianceName": "Alliance 7", "avatarSeed": "seed", "pictureVersionId": 3, "latitude": 48.5, "longitude": 8.25}));

    let log = AllianceLog::open(dir.path(), MIDNIGHT + DAY).unwrap();
    let images = &log.known()[&7].images;
    assert_eq!(images.picture.as_ref().unwrap().v, 3);
    assert_eq!(fs::read(image_path(dir.path(), &images.canvas.as_ref().unwrap().hash)).unwrap(), b"\x89PNG\r\n\x1a\ncanvas");
    assert_eq!(log.known()[&8].images.picture, None);
}
