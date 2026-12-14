//! Print the trend dataset: each period's watched time and changes, then the busiest areas
//! of the latest period.
//!
//!   wpa-activity-trends <timelapse or store dir> [day|week|month|year] [level]
//!
//! Given a timelapse directory, it reads the published dataset. Given an archive store, it
//! rolls the store's synced counts up into a temporary directory first, writing nothing to
//! the store. The grain defaults to week and the level to 0 (tiles).

use std::path::Path;

use anyhow::{Context, bail};
use wpa_activity::{read_trend_index, read_trend_level, roll_up_trends};
use wpa_codec::trends::{Grain, Measure};

const TOP_AREAS: usize = 10;
const HOUR_SECS: f64 = 3_600.0;
const USAGE: &str =
    "usage: wpa-activity-trends <timelapse or store dir> [day|week|month|year] [level]";

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (dir, grain, level) = match args.as_slice() {
        [dir] => (dir, None, None),
        [dir, grain] => (dir, Some(grain), None),
        [dir, grain, level] => (dir, Some(grain), Some(level.parse::<u8>().context(USAGE)?)),
        _ => bail!(USAGE),
    };
    let grain = match grain.map(String::as_str) {
        None | Some("week") => Grain::Week,
        Some("day") => Grain::Day,
        Some("month") => Grain::Month,
        Some("year") => Grain::Year,
        Some(_) => bail!(USAGE),
    };
    let dir = Path::new(dir);
    if !dir.join("revisions.jsonl").is_file() {
        return print(dir, grain, level.unwrap_or(0));
    }
    let temp = std::env::temp_dir().join(format!("wpa-activity-trends-{}", std::process::id()));
    let printed = roll_up_trends(dir, &temp).and_then(|()| print(&temp, grain, level.unwrap_or(0)));
    let _ = std::fs::remove_dir_all(&temp);
    printed
}

fn print(dir: &Path, grain: Grain, level: u8) -> anyhow::Result<()> {
    let index = read_trend_index(dir)?
        .with_context(|| format!("{} has no trends; does the store keep activity counts?", dir.display()))?;
    let periods = index.periods(grain);
    let rate = |changes: u64, secs: u64| match secs {
        0 => "-".to_owned(),
        secs => format!("{:.1}", changes as f64 / secs as f64 * HOUR_SECS),
    };
    println!("{:<10}  {:>10}  {:>10}  {:>14}", grain.name(), "watched h", "changes", "per watched h");
    for period in periods {
        println!(
            "{:<10}  {:>10.1}  {:>10}  {:>14}",
            period.key,
            period.watched_secs as f64 / HOUR_SECS,
            period.changes,
            rate(period.changes, period.watched_secs),
        );
    }

    let Some(latest) = periods.last() else {
        return Ok(());
    };
    let mut areas: Vec<_> = read_trend_level(dir, Measure::Changes, grain, &latest.key, level)?.into_iter().collect();
    areas.sort_by_key(|&(_, changes)| std::cmp::Reverse(changes));
    let side = 1_u32 << level;
    println!("\nbusiest areas of {} at level {level} ({side}×{side} tiles each)", latest.key);
    println!("{:<10}  {:>10}  {:>14}", "area x,y", "changes", "per watched h");
    for (area, changes) in areas.into_iter().take(TOP_AREAS) {
        let at = format!("{},{}", area.x, area.y);
        println!("{at:<10}  {changes:>10}  {:>14}", rate(changes, latest.watched_secs));
    }
    Ok(())
}
