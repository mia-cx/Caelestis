//! Load the tile archive settings from TOML before starting any work.

use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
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
    /// Areas to poll fast between two times, such as where an event is painted.
    #[serde(default)]
    pub watch: Vec<Watch>,
    pub storage: Storage,
    /// Archive one shard of the canvas. Without it, this process archives all of it.
    pub shard: Option<Shard>,
}

/// This process's shard of a sharded archive: the tiles `wpa_pyramid::shard_of` assigns it.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Shard {
    /// Shards the canvas splits into: a power of two from 1 to 1024.
    pub count: u32,
    /// This process's shard, from `0..count`. Read from [`SHARD_INDEX`], never the file, so
    /// every shard shares one config.
    #[serde(skip)]
    pub index: u32,
}

/// The environment variable holding this process's shard index.
pub const SHARD_INDEX: &str = "WPA_SHARD_INDEX";
/// The environment variable holding this process's own egress prefix, such as the /64 routed
/// to its pod. It replaces `egress.prefix` after any shard split, so a real prefix needn't be
/// in a committed config.
pub const EGRESS_PREFIX: &str = "WPA_EGRESS_PREFIX";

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
            .map_err(|error| {
                format!("stop_after is \"capture\" or a duration such as \"24h\" ({error})")
            })
    }
}

/// IPv6 address pool and per-lane request limit. With `[shard]`, [`load`] splits `prefix` into
/// `shard.count` equal parts and narrows it to this shard's, with a `Flat` spread inside it.
/// [`EGRESS_PREFIX`], when set, is this process's own prefix and replaces the result.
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
    /// The longest a painted tile goes unchecked, however quiet it has been.
    #[serde(with = "humantime_serde")]
    pub max_poll_interval: Duration,
    pub user_agent: String,
}

/// How often tiles that were empty are probed again for new paint.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Baseline {
    #[serde(with = "humantime_serde")]
    pub refetch_404_every: Duration,
}

/// How often to check every tile of an area between two times, empty ones included.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Watch {
    /// What the archiver's log calls it.
    pub name: Option<String>,
    pub region: Region,
    /// The longest a tile in the area goes unchecked.
    #[serde(with = "humantime_serde")]
    pub every: Duration,
    /// When it begins, as RFC 3339 in UTC; at once when absent.
    #[serde(with = "humantime_serde", default)]
    pub from: Option<SystemTime>,
    /// When its tiles go back to their own cadence, as RFC 3339 in UTC.
    #[serde(with = "humantime_serde")]
    pub until: SystemTime,
}

/// Where archived tiles and learned state are kept.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Storage {
    pub path: PathBuf,
    /// The timelapse directory `wpa-encoder` encodes this store into. With it, the archiver
    /// deletes the captures and journal lines the timelapse's manifest says are encoded; without
    /// it, the store keeps everything.
    pub timelapse: Option<PathBuf>,
}

/// Settings for `wpa-encoder`, from a file of its own: the archive's shards it encodes, how
/// often, and the bucket it publishes the archive to. The bucket's credentials come from the
/// environment.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Encoder {
    /// Time between uploads, from 1 hour to 24 hours.
    #[serde(with = "humantime_serde")]
    pub every: Duration,
    /// The publisher's own directory: the pages above the shards' level, the archive's
    /// manifest and trends, and its upload records.
    pub timelapse: PathBuf,
    /// Time between encodes, from more than 0 to `every`; 5 minutes by default. The archiver
    /// frees what each encode consumed, so this is about how long captures wait on its volume.
    #[serde(with = "humantime_serde", default = "default_encode_every")]
    pub encode_every: Duration,
    /// Journal revisions one encode reads at most; [`DEFAULT_MAX_REVISIONS`] when absent. An
    /// encode stages its output before installing it, so this bounds the disk and memory a
    /// backlog takes: a store with more encodes again at once instead of waiting.
    #[serde(default = "default_max_revisions")]
    pub max_revisions: usize,
    pub bucket: String,
    /// The S3 API endpoint, e.g. `https://<account id>.r2.cloudflarestorage.com`, or
    /// `file:///some/dir` to publish into the local directory `/some/dir/<bucket>` instead.
    pub endpoint: String,
    /// The archive's shards, a power of two of them with indices from 0, each encoded on its
    /// own: one failing holds up none of the others.
    pub shards: Vec<EncodedStore>,
}

/// One archive shard `wpa-encoder` encodes, and where.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EncodedStore {
    /// The shard's index, as its archiver's `WPA_SHARD_INDEX`.
    pub index: u32,
    /// The archiver's `storage.path`. The encoder only reads it.
    pub store: PathBuf,
    /// The archiver's `storage.timelapse`, which the encoder writes.
    pub timelapse: PathBuf,
}

/// Settings for `wpa-leaderboards`, from a file of its own.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Leaderboards {
    /// The API's origin, e.g. `https://backend.wplace.live`.
    pub base_url: String,
    /// Sent with every request: generic, naming neither this project nor a contact.
    pub user_agent: String,
    /// The directory the records go in.
    pub path: PathBuf,
    /// Requests per second each address may send. Wplace's API blocks an address for a minute
    /// past 80 requests in 16 seconds.
    pub per_address_rate: f64,
    /// IPv6 addresses to send from. Without it, requests leave from this machine's own
    /// address.
    pub egress: Option<LeaderboardEgress>,
    /// The archiver stores (each shard's `storage.path`) that tell which regions were painted.
    /// Only read.
    #[serde(default)]
    pub stores: Vec<PathBuf>,
    /// Areas, in tiles, whose regions are always recorded, painted or not.
    #[serde(default)]
    pub watch: Vec<Region>,
    /// Record alliances and their headquarters too. Without it, only leaderboards.
    pub alliances: Option<Alliances>,
}

/// How `wpa-leaderboards` asks for alliances.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Alliances {
    /// Addresses of `egress.prefix` for this alone, after the leaderboards' own, so they
    /// never spend the leaderboards' budget. Unused without `egress`.
    pub addresses: usize,
    pub per_address_rate: f64,
}

/// `wpa-leaderboards`' source addresses: the first `addresses` of `prefix`, which
/// [`EGRESS_PREFIX`], when set, replaces.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LeaderboardEgress {
    pub prefix: Ipv6Net,
    pub addresses: usize,
}

/// Revisions one encode reads when `max_revisions` is absent.
pub const DEFAULT_MAX_REVISIONS: usize = 250_000;

/// The range `every` must fall in: from nearly live, as often as the default encode, to a day.
const PUBLISH_EVERY: std::ops::RangeInclusive<Duration> =
    Duration::from_secs(5 * 60)..=Duration::from_secs(24 * 60 * 60);

fn default_encode_every() -> Duration {
    Duration::from_secs(5 * 60)
}

fn default_max_revisions() -> usize {
    DEFAULT_MAX_REVISIONS
}

/// Read a TOML file and the environment's overrides ([`SHARD_INDEX`], [`EGRESS_PREFIX`]), and
/// reject invalid limits or incomplete tile templates.
pub fn load(path: &Path) -> Result<Config> {
    load_with_env(path, |name| std::env::var(name).ok())
}

/// [`load`], reading environment variables through `env`.
pub fn load_with_env(path: &Path, env: impl Fn(&str) -> Option<String>) -> Result<Config> {
    let contents = fs::read_to_string(path)
        .with_context(|| format!("could not read config {}", path.display()))?;
    let mut config: Config = toml::from_str(&contents)
        .with_context(|| format!("could not parse config {}", path.display()))?;

    let own_prefix = own_prefix(&env, config.egress.is_some())?;
    if let Some(shard) = &mut config.shard {
        let count = shard.count;
        ensure!(
            count.is_power_of_two() && count <= wpa_pyramid::UNITS,
            "shard.count must be a power of two from 1 to {}",
            wpa_pyramid::UNITS
        );
        let index = env(SHARD_INDEX).with_context(|| format!("[shard] needs {SHARD_INDEX}"))?;
        shard.index = index
            .parse()
            .ok()
            .filter(|index| *index < count)
            .with_context(|| {
                format!(
                    "{SHARD_INDEX} must be from 0 to {}, not {index:?}",
                    count - 1
                )
            })?;
        if let Some(egress) = config.egress.as_mut().filter(|_| own_prefix.is_none()) {
            let prefix = egress.prefix;
            let len = prefix.prefix_len() + count.trailing_zeros() as u8;
            let mut parts = prefix.subnets(len).ok().with_context(|| {
                format!("egress.prefix {prefix} is too narrow for {count} shards")
            })?;
            egress.prefix = parts
                .nth(shard.index as usize)
                .expect("the prefix has count parts");
        }
        if let Some(egress) = &mut config.egress {
            egress.spread = Spread::Flat;
        }
    }
    if let (Some(prefix), Some(egress)) = (own_prefix, &mut config.egress) {
        egress.prefix = prefix;
    }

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
        config.politeness.max_poll_interval >= config.politeness.min_poll_interval,
        "politeness.max_poll_interval must be at least politeness.min_poll_interval"
    );
    ensure!(
        config.baseline.refetch_404_every >= config.politeness.min_poll_interval,
        "baseline.refetch_404_every must be at least politeness.min_poll_interval"
    );
    ensure!(
        config.source.path_tmpl.contains("{x}") && config.source.path_tmpl.contains("{y}"),
        "source.path_tmpl must contain both {{x}} and {{y}}"
    );
    let regions = config.source.region.iter().map(|region| ("source.region", region));
    for (name, region) in regions.chain(config.watch.iter().map(|watch| ("watch.region", &watch.region))) {
        check_region(name, region)?;
    }
    for watch in &config.watch {
        ensure!(
            watch.every >= config.politeness.min_poll_interval,
            "watch.every must be at least politeness.min_poll_interval"
        );
        ensure!(watch.from.is_none_or(|from| from < watch.until), "watch.from must be before watch.until");
    }
    Ok(config)
}

/// This process's own prefix from [`EGRESS_PREFIX`], if set, which needs an `[egress]` to go in.
fn own_prefix(env: impl Fn(&str) -> Option<String>, has_egress: bool) -> Result<Option<Ipv6Net>> {
    env(EGRESS_PREFIX)
        .map(|prefix| {
            ensure!(has_egress, "{EGRESS_PREFIX} needs [egress]");
            prefix
                .parse()
                .with_context(|| format!("{EGRESS_PREFIX} must be an IPv6 prefix, not {prefix:?}"))
        })
        .transpose()
}

fn check_region(name: &str, Region { x, y }: &Region) -> Result<()> {
    for [first, last] in [x, y] {
        ensure!(
            first <= last && *last < CANVAS_TILES,
            "{name} bounds must be [first, last] with first <= last < {CANVAS_TILES}"
        );
    }
    Ok(())
}

/// Read `wpa-leaderboards`' config file and [`EGRESS_PREFIX`], and reject invalid limits.
pub fn load_leaderboards(path: &Path) -> Result<Leaderboards> {
    let contents = fs::read_to_string(path)
        .with_context(|| format!("could not read config {}", path.display()))?;
    let mut config: Leaderboards = toml::from_str(&contents)
        .with_context(|| format!("could not parse config {}", path.display()))?;
    let own_prefix = own_prefix(|name| std::env::var(name).ok(), config.egress.is_some())?;
    if let (Some(prefix), Some(egress)) = (own_prefix, &mut config.egress) {
        egress.prefix = prefix;
    }
    ensure!(
        config.per_address_rate.is_finite() && config.per_address_rate > 0.0,
        "per_address_rate must be > 0"
    );
    for region in &config.watch {
        check_region("watch", region)?;
    }
    if let Some(alliances) = &config.alliances {
        let rate = alliances.per_address_rate;
        ensure!(rate.is_finite() && rate > 0.0, "alliances.per_address_rate must be > 0");
        ensure!(alliances.addresses > 0, "alliances.addresses must be > 0");
    }
    Ok(config)
}

/// Read `wpa-encoder`'s config file, and reject invalid cadences, buckets and stores.
pub fn load_encoder(path: &Path) -> Result<Encoder> {
    let contents = fs::read_to_string(path)
        .with_context(|| format!("could not read config {}", path.display()))?;
    let parse = || format!("could not parse config {}", path.display());
    let mut table: toml::Table = toml::from_str(&contents).with_context(parse)?;
    // `rebuild` built the archive once from the layout of a destination per shard, and that
    // layout is gone; a config still saying `rebuild = false` starts as before.
    if let Some(rebuild) = table.remove("rebuild") {
        ensure!(
            rebuild.as_bool() == Some(false),
            "rebuild is retired: the archive has no older layout to build from"
        );
    }
    let mut encoder: Encoder = table.try_into().with_context(parse)?;
    check_upload(encoder.every, &encoder.bucket, &encoder.endpoint)?;
    ensure!(
        !encoder.encode_every.is_zero() && encoder.encode_every <= encoder.every,
        "encode_every must be longer than 0 and at most every"
    );
    ensure!(encoder.max_revisions > 0, "max_revisions must be > 0");
    let count = encoder.shards.len();
    ensure!(
        count.is_power_of_two() && count <= wpa_pyramid::UNITS as usize,
        "shards must name a power of two stores, from 1 to {}",
        wpa_pyramid::UNITS
    );
    encoder.shards.sort_by_key(|shard| shard.index);
    for (k, shard) in encoder.shards.iter().enumerate() {
        ensure!(
            shard.index as usize == k,
            "shards must have the indices 0 to {} once each",
            count - 1
        );
        let earlier = &encoder.shards[..k];
        let timelapse = &shard.timelapse;
        ensure!(
            *timelapse != encoder.timelapse && earlier.iter().all(|o| o.timelapse != *timelapse),
            "two shards, or a shard and the publisher, encode into {}",
            timelapse.display()
        );
    }
    Ok(encoder)
}

/// Check the upload cadence and destination.
fn check_upload(every: Duration, bucket: &str, endpoint: &str) -> Result<()> {
    ensure!(
        PUBLISH_EVERY.contains(&every),
        "every must be from 5m to 24h"
    );
    ensure!(!bucket.is_empty(), "bucket must not be empty");
    ensure!(
        endpoint.starts_with("https://")
            || endpoint.starts_with("http://")
            || endpoint
                .strip_prefix("file://")
                .is_some_and(|path| path.starts_with('/')),
        "endpoint must be an http(s) URL or a file:// absolute path"
    );
    Ok(())
}
