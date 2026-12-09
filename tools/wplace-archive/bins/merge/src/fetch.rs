//! Reading what the shards published since the last merge.
//!
//! A file's version is what the bucket's listing says of it: its ETag, size and modification
//! time, so a store that lists no ETags still shows a change. A file that changes between
//! the listing and its download is recorded at the listed version, so the next merge reads
//! it again: replaying a segment skips the events already replayed, and a shard file is
//! simply copied again.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use anyhow::{Context, ensure};
use futures::{StreamExt, TryStreamExt, future, stream};
use object_store::path::Path as Key;
use object_store::{ObjectMeta, ObjectStore, ObjectStoreExt};
use wpa_codec::manifest::{PageIndex, index_path, segment_path};
use wpa_pyramid::{PageId, SHARD_LEVEL};

use crate::{Position, SHARD_COPIES, State};

/// Downloads at once.
const PARALLEL: usize = 16;
const SHARDS: &str = "shards";

/// What the shards published since the last merge.
pub(crate) struct Fetched {
    /// The level-6 pages with new history.
    pub pages: Vec<Input>,
    /// Every shard in the bucket.
    pub shards: BTreeSet<u32>,
    /// Trend files, as paths under `trends/`, that any shard changed.
    pub trends: Vec<String>,
}

/// A level-6 page's new history.
pub(crate) struct Input {
    pub page: PageId,
    /// Where the last merge stopped in the first of `segments`, when it read that one before.
    pub resume: Option<Position>,
    /// The segments from there on: number, bytes and listed version.
    pub segments: Vec<(usize, Vec<u8>, String)>,
}

/// List the bucket, download each level-6 segment with events the last merge hasn't
/// replayed, and copy each shard manifest and trend file that changed into `dir`'s
/// `.shards/`, recording its version in `state`.
pub(crate) async fn fetch(
    client: &dyn ObjectStore,
    dir: &Path,
    state: &mut State,
) -> anyhow::Result<Fetched> {
    // Each level-6 page's segment versions, by number.
    let mut listed = BTreeMap::<PageId, BTreeMap<usize, String>>::new();
    for (key, version) in list(client, &format!("pages/{SHARD_LEVEL}")).await? {
        let parts: Vec<_> = key.split('/').collect();
        let [_, _, y, x, name] = parts[..] else {
            continue;
        };
        let (Ok(y), Ok(x)) = (y.parse(), x.parse()) else {
            continue;
        };
        let page = listed.entry(PageId::new(SHARD_LEVEL, x, y)).or_default();
        if let Some(Ok(n)) = name.strip_suffix(".seg").map(str::parse) {
            page.insert(n, version);
        }
    }
    let pages = stream::iter(listed)
        .filter_map(|(page, segments)| {
            let read = state.pages.get(&page.path()).cloned();
            let newer = |read: &Position| segments.keys().any(|&n| n > read.segment);
            let grown = |read: &Position| segments.get(&read.segment) != Some(&read.version);
            let wanted = read.as_ref().is_none_or(|read| newer(read) || grown(read));
            future::ready(wanted.then(|| fetch_page(client, page, read, segments)))
        })
        .buffer_unordered(PARALLEL)
        .try_filter_map(|input| future::ready(Ok(input)))
        .try_collect()
        .await?;

    let mut shards = BTreeSet::new();
    let mut copies = Vec::new();
    for (key, version) in list(client, SHARDS).await? {
        let Some((shard, path)) = key
            .strip_prefix("shards/")
            .and_then(|rest| rest.split_once('/'))
            .and_then(|(shard, path)| Some((shard.parse::<u32>().ok()?, path.to_owned())))
        else {
            continue;
        };
        shards.insert(shard);
        if state.files.get(&key) != Some(&version) {
            copies.push((key, version, shard, path));
        }
    }
    let copied: Vec<(String, String, String)> = stream::iter(copies)
        .map(|(key, version, shard, path)| async move {
            let bytes = get(client, &key).await?;
            let local = dir.join(SHARD_COPIES).join(shard.to_string()).join(&path);
            fs::create_dir_all(local.parent().expect("a copy sits in a directory"))?;
            fs::write(&local, bytes).with_context(|| format!("writing {}", local.display()))?;
            anyhow::Ok((key, version, path))
        })
        .buffer_unordered(PARALLEL)
        .try_collect()
        .await?;
    let mut trends = BTreeSet::new();
    for (key, version, path) in copied {
        state.files.insert(key, version);
        if path.starts_with("trends/") {
            trends.insert(path);
        }
    }
    Ok(Fetched {
        pages,
        shards,
        trends: trends.into_iter().collect(),
    })
}

/// Download what `page` gained since `read`, whose segments the bucket lists as `listed`.
/// The page's index names the segments a shard has finished uploading, so a later one still
/// on its way is left for the next merge.
async fn fetch_page(
    client: &dyn ObjectStore,
    page: PageId,
    read: Option<Position>,
    listed: BTreeMap<usize, String>,
) -> anyhow::Result<Option<Input>> {
    let bytes = get(client, &index_path(page)).await?;
    let index: PageIndex =
        serde_json::from_slice(&bytes).with_context(|| format!("reading {}", index_path(page)))?;
    let count = index.segments.len();
    let resume = match &read {
        None => None,
        Some(read) => {
            ensure!(
                read.segment < count,
                "level-{SHARD_LEVEL} page {} lost segments the merge read; a shard rewrote its \
                 history, so delete the merge's directory and merge again",
                page.path()
            );
            (listed.get(&read.segment) != Some(&read.version)).then(|| read.clone())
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
        let bytes = get(client, &segment_path(page, n)).await?;
        segments.push((n, bytes, listed.get(&n).cloned().unwrap_or_default()));
    }
    Ok(Some(Input {
        page,
        resume,
        segments,
    }))
}

/// Every key under `prefix` with its version.
async fn list(client: &dyn ObjectStore, prefix: &str) -> anyhow::Result<Vec<(String, String)>> {
    let objects: Vec<ObjectMeta> = client
        .list(Some(&Key::from(prefix)))
        .try_collect()
        .await
        .with_context(|| format!("listing {prefix}/"))?;
    Ok(objects
        .into_iter()
        .map(|object| {
            let version = format!(
                "{} {} {}",
                object.e_tag.as_deref().unwrap_or("-"),
                object.size,
                object.last_modified.timestamp_millis(),
            );
            (object.location.to_string(), version)
        })
        .collect())
}

/// An object's bytes.
async fn get(client: &dyn ObjectStore, key: &str) -> anyhow::Result<Vec<u8>> {
    let object = client
        .get(&Key::from(key))
        .await
        .with_context(|| format!("downloading {key}"))?;
    let bytes = object
        .bytes()
        .await
        .with_context(|| format!("downloading {key}"))?;
    Ok(bytes.to_vec())
}
