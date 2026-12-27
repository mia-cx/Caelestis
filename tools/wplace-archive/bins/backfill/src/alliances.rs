//! Turns Hugi-R's daily alliance databases into the records `wpa-leaderboards` keeps.
//!
//! A database holds one crawl: a row per alliance with a headquarters, with Wplace's own
//! answers and pictures. It becomes the file of the day it is named for, written whole or not
//! at all, so a run that stopped carries on at the first day without a file. The recorder's own
//! records win: a day with a file, and today, which may get one, are left alone.

use std::fs::{self, File, Permissions};
use std::io::ErrorKind;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::UNIX_EPOCH;

use anyhow::{Context, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use wpa_leaderboards::alliance_log::{ALLIANCES_DIR, IMAGES_DIR, Image, Images, Line, day_path, store_image};
use wpa_leaderboards::clock::rfc3339;
use wpa_leaderboards::frames::{append_frame, push};

/// The day a database's name says (`alliances_2026-08-30T11-40-11Z.db`).
pub fn day(name: &str) -> Option<&str> {
    let day = name.rsplit('/').next()?.strip_prefix("alliances_")?.strip_suffix(".db")?.get(..10)?;
    humantime::parse_rfc3339(&format!("{day}T00:00:00Z")).ok()?;
    Some(day)
}

/// Whether `day` is over at `now` and has no file among `records`.
pub fn is_due(records: &Path, day: &str, now: u64) -> bool {
    day < &rfc3339(now)[..10] && !day_path(records, day).exists()
}

/// Record the crawl in `database` as `day` among `records`, and return its alliances; `None` if
/// the day has a file by the time it is done, which stays as it is.
pub fn convert(database: &Path, records: &Path, day: &str) -> anyhow::Result<Option<usize>> {
    for dir in [ALLIANCES_DIR, IMAGES_DIR] {
        fs::create_dir_all(records.join(dir))?;
    }
    let database = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut rows = database.prepare(
        "SELECT last_updated, alliance_id, resp_alliances, resp_headquarters, profile_picture, banner_image, headquarters_image
         FROM alliances WHERE resp_alliances IS NOT NULL ORDER BY last_updated, alliance_id",
    )?;
    let mut rows = rows.query([])?;
    let (mut pins, mut lines, mut first, mut last, mut count) = (Vec::new(), Vec::new(), None, 0, 0);
    while let Some(row) = rows.next()? {
        let at: String = row.get(0)?;
        let at = humantime::parse_rfc3339_weak(&at).context("a row's last_updated")?;
        let at = u64::try_from(at.duration_since(UNIX_EPOCH)?.as_millis())?;
        let alliance: u32 = row.get(1)?;
        let profile: Value = serde_json::from_str(&row.get::<_, String>(2)?).context("a row's profile")?;
        let canvas: Option<String> = row.get(3)?;
        let canvas: Option<Value> = canvas.map(|canvas| serde_json::from_str(&canvas)).transpose().context("a row's headquarters")?;
        let place = canvas.as_ref().and_then(|canvas| canvas.get("anchor")).or_else(|| profile.get("headquarters"));
        if let Some(place) = place.filter(|place| place.is_object()) {
            let mut pin = json!({
                "allianceId": alliance, "allianceName": profile["name"],
                // Readers take a seed that is left out, but not null.
                "avatarSeed": profile["avatarSeed"].as_str().unwrap_or_default(),
                "latitude": place["latitude"], "longitude": place["longitude"],
            });
            if let Some(version) = profile.get("pictureVersionId") {
                pin["pictureVersionId"] = version.clone();
            }
            pins.push(pin);
        }
        let image = |column, version: Option<&Value>| -> anyhow::Result<Option<Image>> {
            let png: Option<Vec<u8>> = row.get(column)?;
            let (Some(png), Some(v)) = (png, version.and_then(Value::as_u64)) else { return Ok(None) };
            Ok(store_image(records, &png)?.map(|hash| Image { v, hash }))
        };
        let images = Images {
            picture: image(4, profile.get("pictureVersionId"))?,
            banner: image(5, profile.get("bannerVersionId"))?,
            canvas: image(6, canvas.as_ref().and_then(|canvas| canvas.get("eventHwm")))?,
        };
        push(&mut lines, &Line::<Value>::Profile { alliance, at, profile, canvas, images })?;
        (first, last, count) = (first.or(Some(at)), at, count + 1);
    }
    let first = first.context("the database has no alliances")?;
    ensure!(!pins.is_empty(), "the database has no headquarters");
    // The crawl knew them all by its end.
    let sweep = Line::<Value>::Sweep { headquarters: pins, all: true, gone: Vec::new(), at: last, ms: last - first, requests: 0 };
    push(&mut lines, &sweep)?;

    let path = day_path(records, day);
    let folder = records.join(ALLIANCES_DIR);
    // Private by default, but others may read the records.
    let unfinished = tempfile::Builder::new().permissions(Permissions::from_mode(0o644)).tempfile_in(&folder)?;
    append_frame(unfinished.path(), &mut lines)?;
    match unfinished.persist_noclobber(&path) {
        Ok(_) => {}
        Err(error) if error.error.kind() == ErrorKind::AlreadyExists => return Ok(None),
        Err(error) => return Err(error.error).with_context(|| format!("storing {}", path.display())),
    }
    File::open(folder)?.sync_all()?;
    Ok(Some(count))
}
