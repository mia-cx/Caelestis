use std::{
    io::Write,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};

use tempfile::NamedTempFile;
use wpa_config::{
    Config, DEFAULT_MAX_REVISIONS, EGRESS_PREFIX, EncodedStore, SHARD_INDEX, Shard, Spread,
    StopAfter, load_encoder, load_with_env,
};

const TOML: &str = r#"
[source]
base_url = "http://127.0.0.1:8787"
path_tmpl = "/files/s0/tiles/{x}/{y}.png"

[runtime]
fetch_concurrency = 512

[egress]
prefix = "2001:db8::/56"
addresses = 4000
spread = "per_64"
per_lane_rate = 24

[politeness]
global_max_rate = 60000
min_poll_interval = "5s"
max_poll_interval = "12h"
user_agent = "tile-archiver/0.1"

[baseline]
refetch_404_every = "6h"

[storage]
path = "/var/lib/tile-archive"
"#;

fn load_toml(contents: &str) -> anyhow::Result<Config> {
    load_toml_with_env(contents, &[])
}

/// Load `contents` with only the environment variables in `env` set.
fn load_toml_with_env(contents: &str, env: &[(&str, &str)]) -> anyhow::Result<Config> {
    let mut file = NamedTempFile::new()?;
    file.write_all(contents.as_bytes())?;
    load_with_env(file.path(), |name| {
        env.iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.to_string())
    })
}

const TWO_SHARDS: &str = "\n[shard]\ncount = 2\n";

/// Each shard takes its index from the environment, so every shard shares one config.
#[test]
fn a_shard_takes_its_index_from_the_environment() {
    assert_eq!(load_toml(TOML).unwrap().shard, None);
    let toml = format!("{TOML}{TWO_SHARDS}");
    let config = load_toml_with_env(&toml, &[(SHARD_INDEX, "1")]).unwrap();
    assert_eq!(config.shard, Some(Shard { count: 2, index: 1 }));
    let whole = load_toml_with_env(
        &format!("{TOML}\n[shard]\ncount = 1\n"),
        &[(SHARD_INDEX, "0")],
    );
    assert_eq!(whole.unwrap().shard, Some(Shard { count: 1, index: 0 }));

    for (count, index, expected) in [
        ("2", None, SHARD_INDEX),
        ("2", Some("2"), SHARD_INDEX),
        ("2", Some("-1"), SHARD_INDEX),
        ("2", Some("one"), SHARD_INDEX),
        ("0", Some("0"), "shard.count"),
        ("3", Some("0"), "shard.count"),
        ("2048", Some("0"), "shard.count"),
    ] {
        let toml = format!("{TOML}\n[shard]\ncount = {count}\n");
        let env: Vec<_> = index
            .map(|index| (SHARD_INDEX, index))
            .into_iter()
            .collect();
        let error = load_toml_with_env(&toml, &env).unwrap_err();
        assert!(
            format!("{error:#}").contains(expected),
            "{count}, {index:?}: {error:#}"
        );
    }
    let error = load_toml(&format!("{TOML}\n[shard]\ncount = 2\nindex = 0\n")).unwrap_err();
    assert!(format!("{error:#}").contains("index"), "{error:#}");
}

/// The addresses each shard sends from, as `wpa-lanes` derives them from its config.
fn shard_addresses(toml: &str, index: &str) -> Vec<std::net::Ipv6Addr> {
    let config = load_toml_with_env(toml, &[(SHARD_INDEX, index)]).unwrap();
    let egress = config.egress.unwrap();
    let spread = match egress.spread {
        Spread::Flat => wpa_lanes::Spread::Flat,
        Spread::Per64 => wpa_lanes::Spread::Per64,
    };
    let pool = wpa_lanes::AddressPool::derive(egress.prefix, egress.addresses, spread).unwrap();
    pool.addresses().to_vec()
}

/// Shard k sends from the kth of `count` equal parts of the prefix, counting up from its
/// first address whatever the configured spread.
#[test]
fn each_shard_sends_from_its_own_part_of_the_egress_prefix() {
    let toml = format!("{TOML}{TWO_SHARDS}")
        .replace("2001:db8::/56", "2001:db8::b:0/112")
        .replace("addresses = 4000", "addresses = 64");
    let range = |first: &str, last: &str| [first, last].map(|a| a.parse().unwrap());
    for (index, [first, last]) in [
        ("0", range("2001:db8::b:1", "2001:db8::b:40")),
        ("1", range("2001:db8::b:8001", "2001:db8::b:8040")),
    ] {
        let addresses = shard_addresses(&toml, index);
        assert_eq!(addresses.len(), 64);
        assert_eq!(
            (addresses[0], addresses[63]),
            (first, last),
            "shard {index}"
        );
    }

    let narrow = format!("{TOML}{TWO_SHARDS}").replace("2001:db8::/56", "2001:db8::/128");
    let error = load_toml_with_env(&narrow, &[(SHARD_INDEX, "0")]).unwrap_err();
    assert!(format!("{error:#}").contains("egress.prefix"), "{error:#}");
}

/// The real prefix reaches a pod through its environment, never the committed config: it is
/// the /64 routed to that pod, so a shard sends from all of it.
#[test]
fn the_environment_gives_this_process_its_own_egress_prefix() {
    let toml = format!("{TOML}{TWO_SHARDS}").replace("addresses = 4000", "addresses = 2");
    let env = [(EGRESS_PREFIX, "2001:db8:0:6711::/64"), (SHARD_INDEX, "1")];
    let egress = load_toml_with_env(&toml, &env).unwrap().egress.unwrap();
    assert_eq!(
        egress.prefix,
        "2001:db8:0:6711::/64".parse::<ipnet::Ipv6Net>().unwrap()
    );
    assert_eq!(egress.spread, Spread::Flat);

    let error = load_toml_with_env(TOML, &[(EGRESS_PREFIX, "10.0.0.0/8")]).unwrap_err();
    assert!(format!("{error:#}").contains(EGRESS_PREFIX), "{error:#}");
    let (head, rest) = TOML.split_once("[egress]").unwrap();
    let (_, tail) = rest.split_once("[politeness]").unwrap();
    let no_egress = format!("{head}[politeness]{tail}");
    let error = load_toml_with_env(&no_egress, &[(EGRESS_PREFIX, "2001:db8::/64")]).unwrap_err();
    assert!(format!("{error:#}").contains("[egress]"), "{error:#}");
}

#[test]
fn loads_all_sections() {
    let config = load_toml(TOML).unwrap();
    assert_eq!(config.source.base_url, "http://127.0.0.1:8787");
    assert_eq!(config.source.path_tmpl, "/files/s0/tiles/{x}/{y}.png");
    assert_eq!(config.runtime.fetch_concurrency, 512);
    let egress = config.egress.unwrap();
    assert_eq!(
        egress.prefix,
        "2001:db8::/56".parse::<ipnet::Ipv6Net>().unwrap()
    );
    assert_eq!(egress.addresses, 4000);
    assert_eq!(egress.spread, Spread::Per64);
    assert_eq!(egress.per_lane_rate, 24);
    assert_eq!(config.politeness.global_max_rate, 60000);
    assert_eq!(config.politeness.min_poll_interval, Duration::from_secs(5));
    assert_eq!(config.politeness.user_agent, "tile-archiver/0.1");
    assert_eq!(
        config.baseline.refetch_404_every,
        Duration::from_secs(21600)
    );
    assert_eq!(config.storage.path, Path::new("/var/lib/tile-archive"));
}

/// A region limits the archive to an inclusive rectangle of tiles.
#[test]
fn a_region_selects_an_inclusive_rectangle() {
    let toml = TOML.replace(
        "path_tmpl = \"/files/s0/tiles/{x}/{y}.png\"",
        "path_tmpl = \"/files/s0/tiles/{x}/{y}.png\"\nregion = { x = [10, 12], y = [20, 21] }",
    );
    let region = load_toml(&toml).unwrap().source.region.unwrap();
    let tiles: Vec<_> = region.tiles().map(|tile| (tile.x, tile.y)).collect();
    assert_eq!(tiles.len(), 6);
    assert_eq!((tiles[0], tiles[5]), ((10, 20), (12, 21)));

    for bad in ["x = [12, 10], y = [20, 21]", "x = [10, 2048], y = [20, 21]"] {
        let toml = TOML.replace(
            "path_tmpl = \"/files/s0/tiles/{x}/{y}.png\"",
            &format!("path_tmpl = \"/files/s0/tiles/{{x}}/{{y}}.png\"\nregion = {{ {bad} }}"),
        );
        let error = load_toml(&toml).unwrap_err();
        assert!(
            format!("{error:#}").contains("source.region"),
            "{bad}: {error:#}"
        );
    }
}

/// Watched areas are optional, and each needs valid bounds and a cadence the floor allows.
#[test]
fn a_watch_is_an_area_a_cadence_and_its_times() {
    let watch = "\n[[watch]]\nregion = { x = [10, 12], y = [20, 21] }\nevery = \"2m\"\nuntil = \"1970-01-02T00:00:00Z\"\n";
    assert!(load_toml(TOML).unwrap().watch.is_empty());
    let config = load_toml(&format!("{TOML}{watch}")).unwrap();
    assert_eq!(config.watch[0].region.tiles().count(), 6);
    assert_eq!(config.watch[0].every, Duration::from_secs(120));
    assert_eq!(config.watch[0].until, UNIX_EPOCH + Duration::from_secs(24 * 60 * 60));
    assert_eq!((&config.watch[0].name, config.watch[0].from), (&None, None));

    let planned = "name = \"Christmas\"\nfrom = \"1970-01-01T12:00:00Z\"\nuntil";
    let config = load_toml(&format!("{TOML}{}", watch.replace("until", planned))).unwrap();
    assert_eq!(config.watch[0].name.as_deref(), Some("Christmas"));
    assert_eq!(config.watch[0].from, Some(UNIX_EPOCH + Duration::from_secs(12 * 60 * 60)));

    let backwards = "from = \"1970-01-02T00:00:00Z\"\nuntil";
    for (valid, bad, expected) in [
        ("[10, 12]", "[12, 10]", "watch.region"),
        ("2m", "1s", "watch.every"),
        ("until", backwards, "watch.from"),
    ] {
        let error = load_toml(&format!("{TOML}{}", watch.replace(valid, bad))).unwrap_err();
        assert!(format!("{error:#}").contains(expected), "{bad}: {error:#}");
    }
}

/// The Museum's token never travels in the clear beyond this machine.
#[test]
fn the_museum_is_reached_over_https_or_on_this_machine() {
    assert!(load_toml(TOML).unwrap().museum.is_none());
    let load = |url: &str| load_toml(&format!("{TOML}\n[museum]\nurl = \"{url}\"\n"));
    for url in ["https://wplace.museum", "http://127.0.0.1:8788", "http://localhost", "http://[::1]:8788"] {
        assert_eq!(load(url).unwrap().museum.unwrap().url, url);
    }
    for url in [
        "http://wplace.museum",
        "http://127.0.0.1.example.com",
        "http://localhost:8788@example.com",
        "http://127.0.0.1:pass@example.com/",
        "ftp://localhost",
        "wplace.museum",
    ] {
        assert!(format!("{:#}", load(url).unwrap_err()).contains("museum.url"), "{url}");
    }
}

/// The archiver runs until Ctrl-C unless told to stop after one capture or a duration.
#[test]
fn stop_after_is_a_capture_or_a_duration() {
    let stop_after = |value: &str| {
        let toml = TOML.replace(
            "fetch_concurrency = 512",
            &format!("fetch_concurrency = 512\nstop_after = {value}"),
        );
        load_toml(&toml).map(|config| config.runtime.stop_after)
    };
    assert_eq!(load_toml(TOML).unwrap().runtime.stop_after, None);
    assert_eq!(stop_after("\"capture\"").unwrap(), Some(StopAfter::Capture));
    assert_eq!(
        stop_after("\"1day 2h\"").unwrap(),
        Some(StopAfter::Elapsed(Duration::from_secs(26 * 3600)))
    );
    for bad in ["\"captures\"", "\"0s\"", "24"] {
        let error = stop_after(bad).unwrap_err();
        assert!(
            format!("{error:#}").contains("stop_after"),
            "{bad}: {error:#}"
        );
    }
}

/// A file holding `contents`, kept until dropped.
fn file_of(contents: &str) -> NamedTempFile {
    let mut file = NamedTempFile::new().unwrap();
    file.write_all(contents.as_bytes()).unwrap();
    file
}

/// The encoder encodes every 5 minutes, at most `DEFAULT_MAX_REVISIONS` a time, and uploads
/// from every 5 minutes to every day to an http(s) bucket or a directory; it names a power of two
/// shards, each once, and each directory is its own. A retired `rebuild = false` is accepted.
#[test]
fn the_encoder_names_each_shard_once_and_uploads_every_5_minutes_to_a_day() {
    const ENCODER: &str = r#"
every = "6h"
timelapse = "/encoder/timelapse"
bucket = "timelapse"
endpoint = "https://account.r2.cloudflarestorage.com"

[[shards]]
index = 1
store = "/shards/1/store"
timelapse = "/shards/1/timelapse"

[[shards]]
index = 0
store = "/shards/0/store"
timelapse = "/shards/0/timelapse"
"#;
    let load = |contents: &str| load_encoder(file_of(contents).path());
    let encoder = load(ENCODER).unwrap();
    assert_eq!(encoder.every, Duration::from_secs(6 * 3600));
    assert_eq!(encoder.encode_every, Duration::from_secs(5 * 60));
    assert_eq!(encoder.max_revisions, DEFAULT_MAX_REVISIONS);
    assert_eq!(encoder.timelapse, Path::new("/encoder/timelapse"));
    assert_eq!(
        encoder.shards[1],
        EncodedStore {
            index: 1,
            store: "/shards/1/store".into(),
            timelapse: "/shards/1/timelapse".into(),
        }
    );
    for every in ["5m", "15m", "24h"] {
        assert!(load(&ENCODER.replace("6h", every)).is_ok(), "{every}");
    }
    let local = ENCODER.replace("https://account.r2.cloudflarestorage.com", "file:///srv");
    assert!(load(&local).is_ok());
    // A config rendered before `rebuild` was retired still starts; asking for one doesn't.
    assert!(load(&ENCODER.replace("bucket =", "rebuild = false\nbucket =")).is_ok());
    let rebuild = load(&ENCODER.replace("bucket =", "rebuild = true\nbucket ="));
    assert!(format!("{:#}", rebuild.unwrap_err()).contains("rebuild is retired"));
    let tuned = "every = \"6h\"\nencode_every = \"1m\"\nmax_revisions = 10";
    let tuned = load(&ENCODER.replace("every = \"6h\"", tuned)).unwrap();
    assert_eq!(
        (tuned.encode_every, tuned.max_revisions),
        (Duration::from_secs(60), 10)
    );

    for (valid, invalid, expected) in [
        ("\"6h\"", "\"4m\"", "every"),
        ("bucket = \"timelapse\"", "bucket = \"\"", "bucket"),
        ("https://account", "ftp://account", "endpoint"),
        (
            "every = \"6h\"",
            "every = \"6h\"\nencode_every = \"0s\"",
            "encode_every",
        ),
        (
            "every = \"6h\"",
            "every = \"6h\"\nencode_every = \"7h\"",
            "encode_every",
        ),
        (
            "every = \"6h\"",
            "every = \"6h\"\nmax_revisions = 0",
            "max_revisions",
        ),
        ("\"6h\"", "\"1day 1s\"", "every"),
        ("https://account", "file://relative", "endpoint"),
        ("index = 1", "index = 0", "indices"),
        ("index = 1", "index = 2", "indices"),
        (
            "/shards/1/timelapse",
            "/shards/0/timelapse",
            "/shards/0/timelapse",
        ),
        (
            "/shards/1/timelapse",
            "/encoder/timelapse",
            "/encoder/timelapse",
        ),
        (
            "bucket = \"timelapse\"",
            "bucket = \"timelapse\"\naccess_key = \"x\"",
            "access_key",
        ),
    ] {
        let error = load(&ENCODER.replace(valid, invalid)).unwrap_err();
        assert!(
            format!("{error:#}").contains(expected),
            "{invalid}: {error:#}"
        );
    }
    let (head, _) = ENCODER.split_once("[[shards]]").unwrap();
    assert!(format!("{:#}", load(head).unwrap_err()).contains("shards"));
    let third =
        "\n[[shards]]\nindex = 2\nstore = \"/shards/2/store\"\ntimelapse = \"/shards/2/t\"\n";
    assert!(
        format!("{:#}", load(&format!("{ENCODER}{third}")).unwrap_err()).contains("power of two")
    );
}

#[test]
fn loads_without_egress_and_accepts_a_flat_spread() {
    let (head, rest) = TOML.split_once("[egress]").unwrap();
    let (_, tail) = rest.split_once("[politeness]").unwrap();
    let config = load_toml(&format!("{head}[politeness]{tail}")).unwrap();
    assert!(config.egress.is_none());

    let flat = load_toml(&TOML.replace("per_64", "flat")).unwrap();
    assert_eq!(flat.egress.unwrap().spread, Spread::Flat);
}

#[test]
fn rejects_invalid_settings_with_field_names() {
    for (valid, invalid, expected) in [
        ("addresses = 4000", "addresses = 0", "egress.addresses"),
        (
            "per_lane_rate = 24",
            "per_lane_rate = 0",
            "egress.per_lane_rate",
        ),
        (
            "global_max_rate = 60000",
            "global_max_rate = 0",
            "politeness.global_max_rate",
        ),
        (
            "fetch_concurrency = 512",
            "fetch_concurrency = 0",
            "runtime.fetch_concurrency",
        ),
        ("/{x}/{y}.png", "/{x}/0.png", "source.path_tmpl"),
        ("/{x}/{y}.png", "/0/{y}.png", "source.path_tmpl"),
        ("2001:db8::/56", "192.0.2.0/24", "prefix"),
        ("2001:db8::/56", "2001:db8::/129", "prefix"),
        ("\"5s\"", "\"soon\"", "min_poll_interval"),
        ("\"5s\"", "\"0s\"", "politeness.min_poll_interval"),
        ("\"12h\"", "\"1s\"", "politeness.max_poll_interval"),
        ("\"6h\"", "\"1s\"", "baseline.refetch_404_every"),
    ] {
        let error = load_toml(&TOML.replace(valid, invalid)).unwrap_err();
        assert!(
            format!("{error:#}").contains(expected),
            "{invalid}: {error:#}"
        );
    }
}
