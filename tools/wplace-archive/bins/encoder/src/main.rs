//! Encode an archive's shards and publish them as one timelapse, until stopped. With
//! `rebuild = true`, first build the archive once from the layout before it.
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
    if config.rebuild {
        println!("wpa-encoder: rebuilding the archive from its shards' destinations, once");
        match encoder.rebuild().context("rebuilding the archive")? {
            Some(rebuilt) => println!(
                "rebuilt {} units from {} old segments ({:.1} MB) and published {} files ({:.1} MB) \
                 in {} packs; delete shards/ and the root packs numbered up to {}",
                rebuilt.units,
                rebuilt.segments,
                rebuilt.bytes as f64 / 1e6,
                rebuilt.sent.files,
                rebuilt.sent.bytes as f64 / 1e6,
                rebuilt.sent.packs,
                rebuilt.replaced,
            ),
            None => println!("the archive was rebuilt already"),
        }
    }
    println!(
        "wpa-encoder: encoding {} shards every {:?}, at most {} revisions an encode, publishing every {:?}",
        config.shards.len(),
        config.encode_every,
        config.max_revisions,
        config.every,
    );
    encoder.run()
}
