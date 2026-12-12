//! **wpa-merge**: one timelapse from the shards of a sharded archive.
//!
//! Each shard publishes its pages up to [`SHARD_LEVEL`], its manifest and its trends into its
//! own destination, `shards/<k>/` (format 4, [`wpa_codec::pack`]). [`merge`] reads each
//! shard's manifest, then only the chunks and files that changed, by byte range, never
//! listing the bucket, and builds the rest:
//!
//! - **Pages above [`SHARD_LEVEL`].** It feeds every level-6 page's new events into the
//!   encoder's own [`Pyramid`], which builds levels 7 to [`TOP`](wpa_pyramid::TOP) bottom-up,
//!   one subtree at a time, so they come out byte for byte as an unsharded encode of the same
//!   journal writes them. Events that share a time replay unit by unit in Morton order, as the
//!   encoder orders them. A change that reaches the merge after a later one from another
//!   shard (its shard published later) is placed at that later time, as the encoder places
//!   a change that reaches it late.
//! - **The root manifest** from the shards' ([`combine::manifest`]).
//! - **The root trends** from the shards' ([`combine::trend_index`]).
//!
//! It keeps a timelapse directory of its own (`publish.dir`): those pages, trends and
//! manifest, a copy of each shard's manifest and trends under `.shards/`, and in
//! `.merge-state.json` how far it has read each level-6 page and the version of each file it
//! copied, so each run downloads only what changed. All of it is installed together, manifest
//! last, then uploaded to the bucket's root as a publish is ([`Uploader`]): new packs, then
//! the manifest, which names the shard count so readers find the levels the shards hold.

mod combine;
mod fetch;
mod replay;

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{MANIFEST, Manifest};
use wpa_codec::trends::{INDEX, TrendIndex, decode_rows, encode_rows};
use wpa_encode::{Batch, Pyramid, read_json};
use wpa_publish::{Bucket, Sent, Uploader};
use wpa_pyramid::{SHARD_LEVEL, TOP};

/// Where the merge records what it has read, in its directory.
const STATE: &str = ".merge-state.json";
/// Where it keeps its copy of each shard's manifest and trends: `.shards/<k>/`, as the
/// bucket's `shards/<k>/`.
const SHARD_COPIES: &str = ".shards";

/// What one [`merge`] did.
#[derive(Clone, Copy, Debug)]
pub struct Report {
    /// Shards that have published.
    pub shards: usize,
    /// Level-6 pages with new history, and the changes replayed from them.
    pub inputs: usize,
    pub changes: usize,
    /// Pages above the shards' level whose history changed.
    pub pages: usize,
    pub files: usize,
    pub bytes: u64,
    pub seconds: f64,
}

impl fmt::Display for Report {
    /// One line, e.g. `merged 2 shards: replayed 340 changes from 12 level-6 pages into 9
    /// pages, uploaded 20 files (3.1 MB) in 4.2s`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "merged {} shards: replayed {} changes from {} level-{SHARD_LEVEL} pages into {} \
             pages, uploaded {} files ({:.1} MB) in {:.1}s",
            self.shards,
            self.changes,
            self.inputs,
            self.pages,
            self.files,
            self.bytes as f64 / 1e6,
            self.seconds,
        )
    }
}

/// What the merge has read so far.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct State {
    /// Each level-6 page read, by its path `<level>/<y>/<x>`.
    pages: BTreeMap<String, Position>,
    /// The version of each shard manifest, level-6 chunk and trend file read, by bucket key:
    /// where its bytes were, or for a manifest its upload number.
    files: BTreeMap<String, String>,
}

/// How far a level-6 page has been replayed: up to `events` events of segment `segment`,
/// which started at `start_ms` and whose bytes were at `version` when read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Position {
    segment: usize,
    start_ms: u64,
    events: usize,
    version: String,
}

/// Bring the merged timelapse in `dir` up to date with the `shards` shards in `bucket` and
/// upload what changed. Blocks until done; call it outside any async runtime. A run that
/// fails part-way is finished by the next.
pub fn merge(dir: &Path, bucket: &Bucket, shards: u32) -> anyhow::Result<Report> {
    let started = Instant::now();
    let uploader = Uploader::new(dir.to_owned(), bucket.clone())?.sharded(shards);
    let batch = Batch::open(dir)?;
    let previous = read_json::<State>(&dir.join(STATE))?;
    ensure!(
        previous.is_some() || !dir.join(MANIFEST).exists(),
        "{} holds a timelapse wpa-merge didn't write; give the merge a directory of its own",
        dir.display()
    );
    let append = previous.is_some();
    let mut state = previous.unwrap_or_default();

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let fetched = runtime
        .block_on(fetch::fetch(&*bucket.client()?, shards, dir, &mut state))
        .context("reading the shards")?;
    drop(runtime);

    let inputs = fetched.pages.len();
    let pyramid = Pyramid::new(batch, SHARD_LEVEL + 1..=TOP, append);
    let changes = replay::replay(&pyramid, fetched.pages, &mut state.pages)?;
    let (batch, written) = pyramid.close()?;

    let shards: Vec<PathBuf> = fetched
        .shards
        .iter()
        .map(|k| dir.join(SHARD_COPIES).join(k.to_string()))
        .collect();
    merge_trends(&batch, &shards, &fetched.trends)?;
    let manifests = shards
        .iter()
        .filter_map(|shard| read_json::<Manifest>(&shard.join(MANIFEST)).transpose())
        .collect::<anyhow::Result<Vec<_>>>()?;
    let manifest = combine::manifest(&manifests)?;
    batch.stage(STATE.into(), &serde_json::to_vec(&state)?)?;
    if let Some(manifest) = manifest {
        batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    }
    batch.publish()?;

    let Sent { files, bytes, .. } = uploader.upload()?;
    Ok(Report {
        shards: shards.len(),
        inputs,
        changes,
        pages: written.pages,
        files,
        bytes,
        seconds: started.elapsed().as_secs_f64(),
    })
}

/// Stage the root trend files that `changed`, paths under `trends/` that a shard changed:
/// each block the sum of the shards' blocks, and the index from all of theirs.
fn merge_trends(batch: &Batch<'_>, shards: &[PathBuf], changed: &[String]) -> anyhow::Result<()> {
    for path in changed.iter().filter(|path| path.ends_with(".bin")) {
        let mut rows = BTreeMap::<u32, u64>::new();
        for shard in shards {
            let Some(bytes) = read(&shard.join(path))? else {
                continue;
            };
            let block = decode_rows(&bytes)
                .with_context(|| format!("reading {path} of {}", shard.display()))?;
            for (area, changes) in block {
                *rows.entry(area).or_default() += changes;
            }
        }
        batch.stage(path.clone(), &encode_rows(rows))?;
    }
    if changed.is_empty() {
        return Ok(());
    }
    let indexes = shards
        .iter()
        .filter_map(|shard| read_json::<TrendIndex>(&shard.join(INDEX)).transpose())
        .collect::<anyhow::Result<Vec<_>>>()?;
    if !indexes.is_empty() {
        batch.stage(
            INDEX.into(),
            &serde_json::to_vec(&combine::trend_index(&indexes)?)?,
        )?;
    }
    Ok(())
}

/// A file's bytes; `None` if it doesn't exist.
fn read(path: &Path) -> anyhow::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("reading {}", path.display())),
    }
}
