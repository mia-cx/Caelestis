//! Load the tile archive settings from TOML before starting any work.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use ipnet::Ipv6Net;
use serde::Deserialize;
use wpa_contracts::{CANVAS_TILES, TileId};

/// Settings for the archiver.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub source: Source,
    pub runtime: Runtime,
    /// IPv6 lanes to send from. Without it, requests leave from this machine's own address
    /// as one lane, paced by `politeness.global_max_rate`.
    pub egress: Option<Egress>,
    pub politeness: Politeness,
    pub baseline: Baseline,
    pub storage: Storage,
    /// Encode and upload the timelapse on a schedule. Without it, nothing is published.
    pub publish: Option<Publish>,
}

/// Tile server URL, the path template for its tile coordinates, and which tiles to archive.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub base_url: String,
    pub path_tmpl: String,
    /// Archive only this rectangle of tiles; the whole canvas when absent.
    pub region: Option<Region>,
}

/// An inclusive rectangle of tile coordinates, `x = [first, last]` and `y = [first, last]`.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Region {
    pub x: [u16; 2],
    pub y: [u16; 2],
}

impl Region {
    /// Every tile in the rectangle.
    pub fn tiles(self) -> impl Iterator<Item = TileId> {
        let ([x0, x1], [y0, y1]) = (self.x, self.y);
        (y0..=y1).flat_map(move |y| (x0..=x1).map(move |x| TileId::new(x, y)))
    }
}

/// The maximum number of in-flight fetches, and when to stop.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Runtime {
    pub fetch_concurrency: usize,
    /// Stop on its own: `"capture"` once every tile has answered, or after a duration such
    /// as `"24h"`. Without it the archiver runs until Ctrl-C.
    pub stop_after: Option<StopAfter>,
}

/// When the archiver stops on its own.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(try_from = "String")]
pub enum StopAfter {
    /// One full capture: every tile in the region (or on the canvas) answered once.
    Capture,
    /// This long after starting.
    Elapsed(Duration),
}

impl TryFrom<String> for StopAfter {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        if value == "capture" {
            return Ok(Self::Capture);
        }
        humantime_serde::re::humantime::parse_duration(&value)
            .map(Self::Elapsed)
            .map_err(|error| format!("stop_after is \"capture\" or a duration such as \"24h\" ({error})"))
    }
}

/// IPv6 address pool and per-lane request limit.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Egress {
    pub prefix: Ipv6Net,
    pub addresses: usize,
    pub spread: Spread,
    pub per_lane_rate: u64,
}

/// How egress addresses are distributed within the configured prefix.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Spread {
    #[serde(rename = "per_64")]
    Per64,
    Flat,
}

/// Limits and HTTP settings shared by all tile requests.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Politeness {
    /// Ceiling across all egress lanes, in requests per second.
    pub global_max_rate: u64,
    #[serde(with = "humantime_serde")]
    pub min_poll_interval: Duration,
    pub user_agent: String,
}

/// How often tiles that were empty are probed again for new paint.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Baseline {
    #[serde(with = "humantime_serde")]
    pub refetch_404_every: Duration,
}

/// Where archived tiles and learned state are kept.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Storage {
    pub path: PathBuf,
}

/// Where and how often the timelapse is published: encoded into `dir`, then uploaded to an
/// S3-compatible bucket such as R2. The bucket's credentials come from the environment.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Publish {
    /// Time between publishes, from 1 hour to 24 hours.
    #[serde(with = "humantime_serde")]
    pub every: Duration,
    /// The local timelapse directory each publish encodes into and uploads from.
    pub dir: PathBuf,
    pub bucket: String,
    /// The S3 API endpoint, e.g. `https://<account id>.r2.cloudflarestorage.com`.
    pub endpoint: String,
}

/// The range `publish.every` must fall in.
const PUBLISH_EVERY: std::ops::RangeInclusive<Duration> =
    Duration::from_secs(60 * 60)..=Duration::from_secs(24 * 60 * 60);

/// Read a TOML file and reject invalid limits or incomplete tile templates.
pub fn load(path: &Path) -> Result<Config> {
    let contents = fs::read_to_string(path)
        .with_context(|| format!("could not read config {}", path.display()))?;
    let config: Config = toml::from_str(&contents)
        .with_context(|| format!("could not parse config {}", path.display()))?;

    if let Some(egress) = &config.egress {
        ensure!(egress.addresses > 0, "egress.addresses must be > 0");
        ensure!(egress.per_lane_rate > 0, "egress.per_lane_rate must be > 0");
    }
    ensure!(
        config.politeness.global_max_rate > 0,
        "politeness.global_max_rate must be > 0"
    );
    ensure!(
        config.runtime.fetch_concurrency > 0,
        "runtime.fetch_concurrency must be > 0"
    );
    ensure!(
        config.runtime.stop_after != Some(StopAfter::Elapsed(Duration::ZERO)),
        "runtime.stop_after must be longer than 0"
    );
    ensure!(
        !config.politeness.min_poll_interval.is_zero(),
        "politeness.min_poll_interval must be > 0"
    );
    ensure!(
        config.baseline.refetch_404_every >= config.politeness.min_poll_interval,
        "baseline.refetch_404_every must be at least politeness.min_poll_interval"
    );
    ensure!(
        config.source.path_tmpl.contains("{x}") && config.source.path_tmpl.contains("{y}"),
        "source.path_tmpl must contain both {{x}} and {{y}}"
    );
    if let Some(Region { x, y }) = config.source.region {
        for [first, last] in [x, y] {
            ensure!(
                first <= last && last < CANVAS_TILES,
                "source.region bounds must be [first, last] with first <= last < {CANVAS_TILES}"
            );
        }
    }
    if let Some(publish) = &config.publish {
        ensure!(
            PUBLISH_EVERY.contains(&publish.every),
            "publish.every must be from 1h to 24h"
        );
        ensure!(!publish.bucket.is_empty(), "publish.bucket must not be empty");
        ensure!(
            publish.endpoint.starts_with("https://") || publish.endpoint.starts_with("http://"),
            "publish.endpoint must be an http(s) URL"
        );
    }

    Ok(config)
}
