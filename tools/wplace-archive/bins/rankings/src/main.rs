//! Publish the rankings `wpa-leaderboards` records, until stopped.

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clap::Parser;
use wpa_publish::Bucket;
use wpa_rankings::{Publisher, pack};

/// How long after each multiple of the interval a tick runs, for the round due then to be in.
const AFTER: Duration = Duration::from_secs(60);

/// Publish the rankings and alliances that wpa-leaderboards records under `rankings/` in a
/// bucket. The bucket's keys come from R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY, unless the
/// endpoint is a file:// path. A stop at any moment is safe.
#[derive(Parser)]
struct Args {
    /// The recorder's directory; only read.
    records: PathBuf,
    #[arg(long)]
    bucket: String,
    #[arg(long)]
    endpoint: String,
    /// How often to publish what is new.
    #[arg(long, default_value = "5m", value_parser = interval)]
    every: Duration,
    /// Publish once and end.
    #[arg(long)]
    once: bool,
}

fn interval(value: &str) -> Result<Duration, String> {
    let every = humantime::parse_duration(value).map_err(|error| error.to_string())?;
    if every < Duration::from_secs(60) { Err("must be at least 1m".into()) } else { Ok(every) }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let bucket = Bucket::with_env_keys(&args.endpoint, &args.bucket)?;
    let mut publisher = Publisher::new(&args.records, bucket.client()?, bucket.directory().is_some(), pack::KEEP);
    let publish = async {
        loop {
            let started = Instant::now();
            let tick = publisher.tick().await;
            if args.once {
                println!("{:?} in {:.1}s", tick?, started.elapsed().as_secs_f64());
                return Ok(());
            }
            match tick {
                Ok(sent) => println!(
                    "published {} pictures and {} packs, {:.1} MB, in {:.1}s",
                    sent.pictures, sent.packs, sent.bytes as f64 / 1e6, started.elapsed().as_secs_f64(),
                ),
                Err(error) => eprintln!("publishing, to be tried again: {error:#}"),
            }
            let every = args.every.as_millis();
            let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
            let left = every - (now + every - AFTER.as_millis() % every) % every;
            tokio::time::sleep(Duration::from_millis(u64::try_from(left)?)).await;
        }
    };
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::select! {
        result = publish => result,
        _ = terminate.recv() => Ok(()),
        result = tokio::signal::ctrl_c() => Ok(result?),
    }
}
