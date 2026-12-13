//! `wpa-backfill <archive dir> <work dir> --bucket <name> --endpoint <url> [--prefix eralyon]`
//! converts Eralyon's weekly archive into a timelapse and uploads it under `<prefix>/` in the
//! bucket, week by week; run it again to resume. The bucket's keys come from
//! `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, unless the endpoint is a `file://` path.

use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, bail};
use wpa_publish::{Bucket, Uploader};

fn main() -> anyhow::Result<()> {
    let (mut positional, mut bucket, mut endpoint, mut prefix) =
        (Vec::new(), None, None, "eralyon".to_owned());
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().with_context(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--bucket" => bucket = Some(value()?),
            "--endpoint" => endpoint = Some(value()?),
            "--prefix" => prefix = value()?,
            _ => positional.push(PathBuf::from(arg)),
        }
    }
    let ([archive, work], Some(bucket), Some(endpoint)) = (positional.as_slice(), bucket, endpoint)
    else {
        bail!(
            "usage: wpa-backfill <archive dir> <work dir> --bucket <name> --endpoint <url> [--prefix eralyon]"
        );
    };
    // The bucket's root is the live archive's destination.
    if prefix.trim_matches('/').is_empty() {
        bail!("--prefix must name a folder of the bucket, not its root");
    }
    let uploader =
        Uploader::new(work.clone(), Bucket::with_env_keys(&endpoint, &bucket)?)?.under(&prefix);
    let mut started = Instant::now();
    wpa_backfill::convert(archive, work, &uploader, |week| {
        println!(
            "{}: {} snapshots of {} tiles into {} pages, uploaded {} files ({:.1} MB), freed {} segments in {:.0}s",
            week.path.display(),
            week.snapshots,
            week.tiles,
            week.pages,
            week.sent.files,
            week.sent.bytes as f64 / 1e6,
            week.pruned,
            started.elapsed().as_secs_f64(),
        );
        started = Instant::now();
    })
}
