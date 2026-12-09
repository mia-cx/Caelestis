//! Turn a wplace-archive store into a timelapse directory.

mod encode;
mod publish;

use std::path::Path;
use std::time::Instant;

use anyhow::bail;

fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [store, out] = args.as_slice() else {
        bail!("usage: wpa-encode <store dir> <out dir>");
    };
    let started = Instant::now();
    let summary = encode::encode(Path::new(store), Path::new(out))?;
    println!(
        "{} revisions read, {} pages touched, {} segments written in {:.2}s",
        summary.revisions,
        summary.pages,
        summary.segments,
        started.elapsed().as_secs_f64(),
    );
    Ok(())
}
