//! Encode and upload the timelapse of every archive store named in a config, until stopped.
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
    let config = wpa_config::load_encoder(path).with_context(|| format!("loading {}", path.display()))?;
    println!(
        "wpa-encoder: encoding {} stores every {:?}, at most {} revisions an encode, uploading every {:?}",
        config.shards.len(),
        config.encode_every,
        config.max_revisions,
        config.every,
    );
    wpa_encoder::Encoder::new(&config)?.run()
}
