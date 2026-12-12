//! Reading what the shards published since the last merge, through their manifests: never a
//! listing.
//!
//! A file's version is where its bytes are (its pack, offset and length), which changes
//! whenever a shard sends it again or a compaction moves it. A moved segment is read again
//! from where the last merge stopped in it, so replaying skips the events already replayed;
//! a moved shard file is simply copied again.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use anyhow::{Context, ensure};
use futures::{StreamExt, TryStreamExt, stream};
use object_store::ObjectStore;
use wpa_codec::manifest::MANIFEST;
use wpa_codec::pack::{Chunk, ChunkId, ChunkPage, Location, TrendChunk};
use wpa_codec::trends::INDEX;
use wpa_publish::{Remote, SHARDS};
use wpa_pyramid::{PageId, SHARD_LEVEL};

use crate::{Position, SHARD_COPIES, State};

/// Downloads at once.
const PARALLEL: usize = 16;

/// What the shards published since the last merge.
pub(crate) struct Fetched {
    /// The level-6 pages with new history.
    pub pages: Vec<Input>,
    /// The shards that have published.
    pub shards: BTreeSet<u32>,
    /// Trend files, as paths under `trends/`, that any shard changed.
    pub trends: Vec<String>,
}

/// A level-6 page's new history.
pub(crate) struct Input {
    pub page: PageId,
    /// Where the last merge stopped in the first of `segments`, when it read that one before.
    pub resume: Option<Position>,
    /// The segments from there on: number, bytes and version.
    pub segments: Vec<(usize, Vec<u8>, String)>,
}

/// The version of the bytes at `at`.
fn version(at: Location) -> String {
    format!("{} {} {}", at.pack, at.offset, at.len)
}

/// Read each of the `count` shards' manifests, download each level-6 segment with events the
/// last merge hasn't replayed, and copy each shard manifest and trend file that changed into
/// `dir`'s `.shards/`, recording its version in `state`.
pub(crate) async fn fetch(
    client: &dyn ObjectStore,
    count: u32,
    dir: &Path,
    state: &mut State,
) -> anyhow::Result<Fetched> {
    let mut fetched = Fetched {
        pages: Vec::new(),
        shards: BTreeSet::new(),
        trends: Vec::new(),
    };
    let mut trends = BTreeSet::new();
    for k in 0..count {
        let prefix = format!("{SHARDS}/{k}/");
        let remote = Remote::new(client, &prefix);
        let Some(manifest) = remote.manifest().await? else {
            continue;
        };
        fetched.shards.insert(k);
        let copies = dir.join(SHARD_COPIES).join(k.to_string());
        let key = format!("{prefix}{MANIFEST}");
        let manifest_version = manifest.upload.to_string();
        if state.files.get(&key) != Some(&manifest_version) {
            write(
                &copies.join(MANIFEST),
                &serde_json::to_vec(&manifest.timelapse)?,
            )?;
            state.files.insert(key, manifest_version);
        }

        for (key, &at) in &manifest.chunks {
            let id =
                ChunkId::parse(key).with_context(|| format!("{prefix}: a chunk key {key:?}"))?;
            let marker = format!("{prefix}chunks/{key}");
            if id.level != SHARD_LEVEL || state.files.get(&marker) == Some(&version(at)) {
                continue;
            }
            let chunk: Chunk = remote.chunk(at).await?;
            let inputs: Vec<Option<Input>> = stream::iter(chunk.pages)
                .map(|page| {
                    let read = state
                        .pages
                        .get(&PageId::new(SHARD_LEVEL, page.x, page.y).path())
                        .cloned();
                    fetch_page(&remote, page, read)
                })
                .buffer_unordered(PARALLEL)
                .try_collect()
                .await?;
            fetched.pages.extend(inputs.into_iter().flatten());
            state.files.insert(marker, version(at));
        }

        let mut files = Vec::new();
        for (period, &at) in &manifest.trends {
            let marker = format!("{prefix}trends/{period}");
            if state.files.get(&marker) == Some(&version(at)) {
                continue;
            }
            let chunk: TrendChunk = remote.chunk(at).await?;
            files.extend(
                chunk
                    .files
                    .into_iter()
                    .map(|(file, at)| (format!("trends/{period}/{file}"), at)),
            );
            state.files.insert(marker, version(at));
        }
        files.extend(manifest.trend_index.map(|at| (INDEX.to_owned(), at)));
        let changed: Vec<_> = files
            .into_iter()
            .filter(|(path, at)| state.files.get(&format!("{prefix}{path}")) != Some(&version(*at)))
            .collect();
        let copied: Vec<(String, Location)> = stream::iter(changed)
            .map(|(path, at)| {
                let (remote, copies) = (&remote, &copies);
                async move {
                    write(&copies.join(&path), &remote.read(at).await?)?;
                    anyhow::Ok((path, at))
                }
            })
            .buffer_unordered(PARALLEL)
            .try_collect()
            .await?;
        for (path, at) in copied {
            state.files.insert(format!("{prefix}{path}"), version(at));
            trends.insert(path);
        }
    }
    fetched.trends = trends.into_iter().collect();
    Ok(fetched)
}

/// Download what `page` gained since `read`. Its chunk names the segments its shard has
/// finished uploading.
async fn fetch_page(
    remote: &Remote<'_>,
    page: ChunkPage,
    read: Option<Position>,
) -> anyhow::Result<Option<Input>> {
    let id = PageId::new(SHARD_LEVEL, page.x, page.y);
    let count = page.segments.len();
    let listed = |n: usize| version(page.segments[n].at);
    let resume = match &read {
        None => None,
        Some(read) => {
            ensure!(
                read.segment < count,
                "level-{SHARD_LEVEL} page {} lost segments the merge read; a shard rewrote its \
                 history, so delete the merge's directory and merge again",
                id.path()
            );
            (listed(read.segment) != read.version).then(|| read.clone())
        }
    };
    let first = match (&read, &resume) {
        (None, _) => 0,
        (Some(read), Some(_)) => read.segment,
        (Some(read), None) => read.segment + 1,
    };
    if first >= count {
        return Ok(None);
    }
    let mut segments = Vec::with_capacity(count - first);
    for n in first..count {
        segments.push((
            n,
            remote.read(page.segments[n].at).await?.to_vec(),
            listed(n),
        ));
    }
    Ok(Some(Input {
        page: id,
        resume,
        segments,
    }))
}

/// Write `bytes` to `path`, creating its directory.
fn write(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    fs::create_dir_all(path.parent().expect("a copy sits in a directory"))?;
    fs::write(path, bytes).with_context(|| format!("writing {}", path.display()))
}
