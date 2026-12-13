//! `wpa-migrate <state dir> --bucket <name> --endpoint <url> [--shards <count>]
//! [--prefix <folder>] [--pack-size <MiB>] [--delete-format-3]` moves a timelapse published in
//! format 3 (an object per file) to format 4 (packs and a manifest): every shard's destination
//! and the root with `--shards`, or the one timelapse under `--prefix` (e.g. `eralyon`). See
//! `wpa_publish::Migration`. Packs hold at most `wpa_publish::MAX_PACK` bytes (32 MiB), which
//! bounds how long a read waits on the CDN filling a pack it hasn't cached; `--pack-size`
//! makes them smaller, never larger.
//!
//! The state directory keeps the bucket's listing and each destination's progress: run it
//! again with the same one to resume. The format-3 objects stay unless `--delete-format-3`
//! is given, which deletes them once every destination is migrated. The bucket's keys come
//! from `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, unless the endpoint is a `file://`
//! path.

use std::path::PathBuf;

use anyhow::{Context, bail, ensure};
use wpa_publish::{Bucket, MAX_PACK, Migration};

const USAGE: &str = "usage: wpa-migrate <state dir> --bucket <name> --endpoint <url> [--shards <count>] \
                     [--prefix <folder>] [--pack-size <MiB>] [--delete-format-3]";
const MIB: u64 = 1 << 20;

fn main() -> anyhow::Result<()> {
    let (mut state, mut bucket, mut endpoint) = (None, None, None);
    let (mut shards, mut prefix, mut pack_mib, mut delete) = (None, String::new(), None, false);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().with_context(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--bucket" => bucket = Some(value()?),
            "--endpoint" => endpoint = Some(value()?),
            "--shards" => shards = Some(value()?.parse::<u32>().context("--shards takes a count")?),
            "--prefix" => prefix = value()?,
            "--pack-size" => {
                pack_mib = Some(value()?.parse::<u64>().context("--pack-size takes MiB")?)
            }
            "--delete-format-3" => delete = true,
            _ if state.is_none() && !arg.starts_with("--") => state = Some(PathBuf::from(arg)),
            _ => bail!("{USAGE}"),
        }
    }
    let (Some(state), Some(bucket), Some(endpoint)) = (state, bucket, endpoint) else {
        bail!("{USAGE}");
    };
    let mut migration =
        Migration::new(Bucket::with_env_keys(&endpoint, &bucket)?, state).under(&prefix);
    if let Some(count) = shards {
        migration = migration.sharded(count);
    }
    if let Some(mib) = pack_mib {
        ensure!(
            (1..=MAX_PACK / MIB).contains(&mib),
            "--pack-size takes 1 to {} MiB: a cold read into a larger pack waits too long",
            MAX_PACK / MIB
        );
        migration = migration.pack_size(mib * MIB);
    }
    if delete {
        migration = migration.deleting();
    }
    let migrated = migration.run()?;
    println!(
        "migrated {} destinations: read {} pages and {} segments into {:.1} GB of packs; deleted {} format-3 objects",
        migrated.destinations,
        migrated.pages,
        migrated.segments,
        migrated.bytes as f64 / 1e9,
        migrated.deleted,
    );
    Ok(())
}
