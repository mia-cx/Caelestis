//! Encode an archive's shards and publish them as one timelapse, until stopped.
//!
//!   wpa-encoder <encoder.toml>

use std::path::Path;

use anyhow::{Context, bail};

fn main() -> anyhow::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        #[cfg(unix)]
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        #[cfg(unix)]
        let terminate = term.recv();
        #[cfg(not(unix))]
        let terminate = std::future::pending::<()>();
        tokio::select! {
            result = tokio::task::spawn_blocking(encode) => result?,
            _ = terminate => Ok(()),
            result = tokio::signal::ctrl_c() => Ok(result?),
        }
    });
    // A round can outlast the pod's grace period. Abandon it at its durable recovery
    // point: the next run finishes pending installs and reconciles any interrupted upload.
    runtime.shutdown_background();
    result
}

fn encode() -> anyhow::Result<()> {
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
