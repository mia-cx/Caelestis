use std::{io, net::SocketAddr, path::PathBuf, time::Duration};

use clap::Parser;
use tokio::net::TcpListener;
use wpa_mock::{Limit, World};

/// Serve local tile files for archive tests.
#[derive(Parser)]
struct Args {
    /// Address to listen on.
    #[arg(long, default_value = "127.0.0.1:8787")]
    listen: SocketAddr,
    /// Root of the <x>/<y>.png tile tree.
    #[arg(long)]
    root: PathBuf,
    /// Directory of PNGs for sample fallback.
    #[arg(long)]
    sample_dir: Option<PathBuf>,
    /// Serve a random sample when a tile is missing and --sample-dir is set.
    #[arg(long)]
    sample_fallback: bool,
    /// How many alliances to make up, each with a headquarters.
    #[arg(long, default_value_t = 0)]
    alliances: u32,
    /// Delay tile responses by this duration (e.g. 15ms).
    #[arg(long, value_parser = humantime::parse_duration)]
    inject_latency: Option<Duration>,
    /// Limit each client to this many requests per second, answering 429 beyond it.
    #[arg(long, value_parser = positive_rate)]
    limit_rate: Option<f64>,
    /// Requests a client may burst after being idle (defaults to one second's worth).
    #[arg(long, requires = "limit_rate")]
    limit_burst: Option<u32>,
    /// IPv6 prefix length whose addresses share one limit; 128 limits each address.
    #[arg(long, default_value_t = 128, value_parser = clap::value_parser!(u8).range(0..=128))]
    limit_prefix: u8,
}

fn positive_rate(value: &str) -> Result<f64, String> {
    match value.parse::<f64>() {
        Ok(rate) if rate.is_finite() && rate > 0.0 => Ok(rate),
        _ => Err(format!("{value:?} is not a positive number of requests per second")),
    }
}

#[tokio::main]
async fn main() -> io::Result<()> {
    let args = Args::parse();
    let sample_dir = args.sample_dir.filter(|_| args.sample_fallback);
    let limit = args.limit_rate.map(|rate| Limit {
        rate,
        burst: args.limit_burst.unwrap_or(rate.ceil().max(1.0) as u32),
        ipv6_prefix: args.limit_prefix,
    });
    let listener = TcpListener::bind(args.listen).await?;
    let router = wpa_mock::router(args.root, sample_dir, args.inject_latency, limit)
        .merge(World::of(args.alliances).router());
    axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await
}
