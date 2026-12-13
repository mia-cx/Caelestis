//! Encode an archive's shards and publish them as one timelapse, until stopped.
//!
//!   wpa-encoder <encoder.toml>

use std::path::Path;

use anyhow::{Context, bail};

fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [path] = args.as_slice() else {
        bail!("usage: wpa-encoder <encoder.toml>");
    };
    let path = Path::new(path);
    let config =
        wpa_config::load_encoder(path).with_context(|| format!("loading {}", path.display()))?;
    let encoder = wpa_encoder::Encoder::new(&config)?;
    println!(
        "wpa-encoder: encoding {} shards every {:?}, at most {} revisions an encode, publishing every {:?}",
        config.shards.len(),
        config.encode_every,
        config.max_revisions,
        config.every,
    );
    encoder.run()
}
