//! Rank the activity predictors on a store's journal by the capture delay they would have
//! given its real changes. Reads the store and writes nothing.
//!
//!   wpa-activity-backtest <store dir> [fetches per day] [x0,x1,y0,y1]
//!
//! The budget defaults to 24 fetches a day per tile seen. The rectangle (inclusive, as in the
//! archiver's `source.region`) is what the archive watched; it defaults to the whole canvas.

use std::collections::HashSet;
use std::path::Path;

use anyhow::{Context, bail};
use wpa_activity::{BacktestConfig, BandTiles, CANDIDATES, Counts, MIN_TILE_CHANGES, backtest};
use wpa_contracts::TileId;

const SECS_PER_DAY: f64 = 86_400.0;
const DEFAULT_FETCHES_PER_TILE_DAY: f64 = 24.0;
const TOP_TILES: usize = 10;
const USAGE: &str = "usage: wpa-activity-backtest <store dir> [fetches per day] [x0,x1,y0,y1]";

/// The tiles of an inclusive `x0,x1,y0,y1` rectangle.
fn region(arg: &str) -> anyhow::Result<BandTiles> {
    let bounds: Vec<u16> = arg.split(',').map(str::parse).collect::<Result<_, _>>().context(USAGE)?;
    let [x0, x1, y0, y1] = bounds[..] else { bail!(USAGE) };
    Ok(BandTiles::of((x0..=x1).flat_map(|x| (y0..=y1).map(move |y| TileId::new(x, y)))))
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (store, per_day, bands) = match args.as_slice() {
        [store] => (store, None, BandTiles::canvas()),
        [store, per_day] => (store, Some(per_day.parse::<f64>()?), BandTiles::canvas()),
        [store, per_day, rect] => (store, Some(per_day.parse::<f64>()?), region(rect)?),
        _ => bail!(USAGE),
    };
    let counts = Counts::read_journal(Path::new(store))?;
    let tiles = counts.records.iter().map(|count| count.tile).collect::<HashSet<_>>().len();
    let changes: u64 = counts.records.iter().map(|count| u64::from(count.changes)).sum();
    let watched = counts.watched.hours();
    let watched_secs: u32 = watched.clone().map(|hour| counts.watched.secs(hour)).sum();
    let per_day = per_day.unwrap_or(tiles as f64 * DEFAULT_FETCHES_PER_TILE_DAY);
    println!(
        "{tiles} tiles, {changes} changes; watched {:.1} h over {} h",
        f64::from(watched_secs) / 3_600.0,
        watched.len(),
    );

    let config = BacktestConfig::for_history(&counts.watched, per_day / SECS_PER_DAY);
    let result = backtest(&counts, &bands, &CANDIDATES, &config);
    println!(
        "held out {} window(s) of {} h, {} changes scored; budget {per_day:.0} fetches/day",
        result.folds.len(),
        config.holdout_hours,
        result.changes,
    );
    if result.changes == 0 {
        println!("nothing to rank: no held-out changes");
        return Ok(());
    }
    println!("\nrank  predictor            mean delay");
    for (rank, &p) in result.ranking().iter().enumerate() {
        println!("{:>4}  {:<19}  {:>8.1} min", rank + 1, CANDIDATES[p].name(), result.mean_delay[p] / 60.0);
    }

    let winner = result.winner().expect("changes were scored");
    let qualified = result.tiles.iter().filter(|t| t.changes >= MIN_TILE_CHANGES).count();
    let own = result.tiles.iter().filter(|t| result.choice(t) != Some(winner)).count();
    println!(
        "\nper tile: {qualified} of {} tiles have the {MIN_TILE_CHANGES} held-out changes to choose \
         their own predictor; {own} chose one other than {}",
        result.tiles.len(),
        CANDIDATES[winner].name(),
    );
    let mut busiest: Vec<_> = result.tiles.iter().filter(|t| t.changes > 0).collect();
    busiest.sort_by_key(|t| std::cmp::Reverse(t.changes));
    println!("\ntile        changes  best                 priced delay/change  vs {}", CANDIDATES[winner].name());
    for tile in busiest.iter().take(TOP_TILES) {
        let best = tile.best();
        let per_change = |p: usize| tile.cost[p] / tile.changes as f64 / 60.0;
        println!(
            "{:<10}  {:>7}  {:<19}  {:>15.1} min  {:>+6.1}%",
            format!("{},{}", tile.tile.x, tile.tile.y),
            tile.changes,
            CANDIDATES[best].name(),
            per_change(best),
            (per_change(best) / per_change(winner) - 1.0) * 100.0,
        );
    }
    Ok(())
}
