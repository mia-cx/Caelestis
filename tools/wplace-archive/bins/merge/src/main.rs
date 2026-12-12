//! Merge the shards of a sharded archive into one timelapse, once. A scheduled job runs it
//! every `publish.every`.

use std::path::Path;

use anyhow::bail;
use wpa_publish::Bucket;

fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [config] = args.as_slice() else {
        bail!("usage: wpa-merge <config.toml>");
    };
    let publish = wpa_config::load_publish(Path::new(config))?;
    let bucket = Bucket::from_env(&publish)?;
    println!(
        "{}",
        wpa_merge::merge(&publish.dir, &bucket, publish.shards)?
    );
    Ok(())
}
