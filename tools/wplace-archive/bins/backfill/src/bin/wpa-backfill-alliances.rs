//! Fetch Hugi-R's daily alliance databases, one at a time, and record each as a day.

use std::path::PathBuf;
use std::time::Instant;

use anyhow::ensure;
use clap::Parser;
use serde::Deserialize;
use wpa_backfill::alliances::{convert, day, is_due};
use wpa_leaderboards::clock::Clock;

const BUCKET: &str = "https://huggingface.co/api/buckets/Hugi-R/wplace-archives/tree/alliances?limit=1000";
const FILES: &str = "https://huggingface.co/buckets/Hugi-R/wplace-archives/resolve";

/// Record alliances from before wpa-leaderboards did, from Hugi-R's daily databases. Days with a
/// file already are skipped, and so is today, so run it again to resume. It can run beside the
/// recorder.
#[derive(Parser)]
struct Args {
    /// The recorder's directory: writes alliances/<day>.jsonl.zst and images/.
    records: PathBuf,
    /// The first and last day, e.g. 2026-08-30; all there are without them.
    #[arg(long, default_value = "")]
    from: String,
    #[arg(long, default_value = "9999")]
    to: String,
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    size: u64,
}

fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let client = reqwest::blocking::Client::builder().user_agent("Mozilla/5.0").timeout(None).build()?;
    let mut entries: Vec<Entry> = client.get(BUCKET).send()?.error_for_status()?.json()?;
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    for Entry { path, size } in entries {
        let Some(day) = day(&path) else { continue };
        if day < args.from.as_str() || day > args.to.as_str() || !is_due(&args.records, day, Clock::default().now()) {
            continue;
        }
        let started = Instant::now();
        // Deleted as it goes out of scope, so there is one database on disk at a time.
        let mut database = tempfile::NamedTempFile::new()?;
        let fetched = client.get(format!("{FILES}/{path}")).send()?.error_for_status()?.copy_to(&mut database)?;
        ensure!(fetched == size, "{path}: got {fetched} of {size} bytes");
        let Some(alliances) = convert(database.path(), &args.records, day)? else {
            println!("{day}: recorded meanwhile, left as it is");
            continue;
        };
        println!("{day}: {alliances} alliances from {:.1} MB in {:.1}s", size as f64 / 1e6, started.elapsed().as_secs_f64());
    }
    Ok(())
}
