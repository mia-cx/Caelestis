//! Uploading a timelapse directory to its destination as format 4 ([`wpa_codec::pack`]).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, bail};
use object_store::{Attribute, Attributes, ObjectStore, ObjectStoreExt, PutOptions, PutPayload};
use rayon::prelude::*;
use wpa_codec::manifest::{MANIFEST, Manifest, PageIndex, page_dir};
use wpa_codec::pack::{
    self, Chunk, ChunkId, Location, Pack, PackedManifest, Retired, TrendChunk, encode_chunk,
    pack_key, page_order,
};
use wpa_codec::trends::INDEX;
use wpa_encode::read_json;
use wpa_pyramid::{PageId, SHARD_LEVEL, TOP};

use crate::remote::Remote;
use crate::sink::{MAX_PACK, PackWriter, Sources};
use crate::state::{
    ChunkRecord, FileRecord, PageRecord, SegmentRecord, Staging, Stamp, State, TrendRecords,
    checksum, stat,
};
use crate::{Bucket, SHARDS, compact};

const PAGES: &str = "pages";
const TRENDS: &str = "trends";
/// The trend index, under `trends/`.
const TREND_INDEX: &str = "index.json";
/// Segment files read, and re-encoded where [`publishable`] says, in parallel at a time:
/// enough to keep every core busy re-encoding, few enough that a window of level-1 segments
/// (a few MB each) stays in the hundreds of MB.
const WINDOW: usize = 32;

/// What one [`Uploader::upload`] sent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    /// Local files that changed since the last upload.
    pub files: usize,
    /// The bytes of the packs written: those files, the live bytes of the packs merged, and
    /// the index chunks that changed.
    pub bytes: u64,
    /// The packs written.
    pub packs: usize,
    /// Earlier packs merged into them.
    pub merged: usize,
}

/// Uploads what changed in a timelapse directory to its destination as new packs, then the
/// manifest: the publisher's last step, and `wpa-merge`'s. See the crate docs.
pub struct Uploader {
    pub(crate) dir: PathBuf,
    bucket: Bucket,
    /// The shard this directory is, if it is one of several.
    pub(crate) shard: Option<u32>,
    /// Prepended to every bucket key: empty, or a folder ending in `/`.
    prefix: String,
    /// For the root of a sharded archive, the shard count its manifest names.
    shards: Option<u32>,
    /// The most bytes a pack it writes holds.
    max_pack: u64,
}

impl Uploader {
    /// Upload the timelapse directory `dir` to `bucket`. Checks the bucket's settings now,
    /// rather than at the first upload.
    pub fn new(dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        bucket.client()?;
        Ok(Self {
            dir,
            bucket,
            shard: None,
            prefix: String::new(),
            shards: None,
            max_pack: MAX_PACK,
        })
    }

    /// Upload into the bucket's folder `prefix` (e.g. `eralyon`) rather than its root, for a
    /// timelapse published beside another.
    pub fn under(self, prefix: &str) -> Self {
        let prefix = prefix.trim_matches('/');
        let prefix = if prefix.is_empty() {
            String::new()
        } else {
            format!("{prefix}/")
        };
        Self { prefix, ..self }
    }

    /// Upload shard `index`'s directory to its destination, `shards/<index>/`.
    pub(crate) fn for_shard(self, index: u32) -> Self {
        Self {
            shard: Some(index),
            ..self
        }
    }

    /// Upload the root of an archive of `count` shards, whose pages up to
    /// [`SHARD_LEVEL`](wpa_pyramid::SHARD_LEVEL) are in the shards' destinations: the manifest
    /// says so, for readers.
    pub fn sharded(self, count: u32) -> Self {
        Self {
            shards: Some(count),
            ..self
        }
    }

    /// Write packs of at most `bytes`, rather than [`MAX_PACK`]: smaller, never larger.
    pub fn pack_size(self, bytes: u64) -> Self {
        assert!(bytes <= MAX_PACK, "packs hold at most {MAX_PACK} bytes");
        Self {
            max_pack: bytes,
            ..self
        }
    }

    /// The highest level the directory holds: [`SHARD_LEVEL`] for a shard, otherwise the
    /// pyramid's top.
    fn top(&self) -> u8 {
        match self.shard {
            Some(_) => SHARD_LEVEL,
            None => TOP,
        }
    }

    /// The destination's folder in the bucket: `<prefix>shards/<k>/` for a shard, otherwise
    /// the prefix.
    pub fn destination(&self) -> String {
        match self.shard {
            Some(k) => format!("{}{SHARDS}/{k}/", self.prefix),
            None => self.prefix.clone(),
        }
    }

    fn state(&self) -> anyhow::Result<State> {
        let identity = format!(
            "{}\n{}\n{}",
            self.bucket.endpoint,
            self.bucket.name,
            self.destination()
        );
        State::open(&self.dir, &identity)
    }

    /// Upload every file that changed since the last successful upload, in new packs, then
    /// the manifest. Blocks until done, so call it outside any async runtime: it runs its own.
    /// After a failure, the next call starts again.
    pub fn upload(&self) -> anyhow::Result<Sent> {
        // A client and runtime per upload: hourly at most, and a connection pool never
        // outlives the runtime that drives it. Two workers send a full pack while the upload
        // reads on.
        let client = self.bucket.client()?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?;
        runtime
            .block_on(self.upload_with(client))
            .context("uploading the timelapse")
    }

    async fn upload_with(&self, client: Arc<dyn ObjectStore>) -> anyhow::Result<Sent> {
        let destination = self.destination();
        let remote = Remote::new(&*client, &destination);
        let state = self.state()?;
        state.recover(&remote).await?;
        // A merge before any shard has published has no manifest yet.
        let Some(mut timelapse) = read_json::<Manifest>(&self.dir.join(MANIFEST))? else {
            return Ok(Sent::default());
        };
        timelapse.format = pack::FORMAT;
        let previous = match state.manifest()? {
            Some(manifest) => Some(manifest),
            None => bootstrap(&state, &remote).await?,
        };
        let (last, packs, retired) = match &previous {
            Some(previous) => (
                previous.upload,
                previous.packs.clone(),
                previous.retired.clone(),
            ),
            None => (0, Vec::new(), Vec::new()),
        };
        // Merge only along with new history, so an upload with nothing new costs nothing.
        let new = previous
            .as_ref()
            .is_none_or(|previous| previous.timelapse != timelapse);
        let merged = match new {
            true => compact::plan(&packs, self.max_pack),
            false => Vec::new(),
        };

        // Packs and manifests share one sequence of numbers, so a pack number a manifest named
        // never names other bytes: the CDN keeps a pack's bytes for good. A failed upload's
        // packs, which no manifest named, the retry writes over.
        let local = self.bucket.directory().is_some();
        let mut walk = Walk {
            dir: &self.dir,
            top: self.top(),
            sink: PackWriter::new(client.clone(), &destination, last + 1, self.max_pack, local),
            sources: Sources::new(client.clone(), &destination, merged.iter().copied()),
            staging: state.stage()?,
            live: HashMap::new(),
            files: 0,
        };
        let (chunks, trends, trend_index) = walk.everything(&state, previous.as_ref()).await?;

        let written = walk.sink.len() > 0;
        let live = |pack: u64| walk.live.get(&pack).copied().unwrap_or(0);
        let kept_packs: Vec<Pack> = packs
            .iter()
            .filter(|p| !merged.contains(&p.pack))
            .map(|p| Pack {
                live: live(p.pack),
                ..*p
            })
            .collect();
        let manifest = |upload: u64, new_packs: &[Pack]| {
            // Delete a pack once no manifest of the last two uploads names it: this one and
            // the one before don't.
            let (expired, mut kept): (Vec<Retired>, Vec<Retired>) =
                retired.iter().partition(|retired| retired.upload < upload);
            kept.extend(merged.iter().map(|&pack| Retired { pack, upload }));
            let manifest = PackedManifest {
                timelapse: timelapse.clone(),
                upload,
                shards: self.shards,
                packs: kept_packs.iter().chain(new_packs).copied().collect(),
                retired: kept,
                chunks: chunks.clone(),
                trends: trends.clone(),
                trend_index,
            };
            (manifest, expired)
        };
        if !written
            && let Some(previous) = &previous
            && manifest(last + 1, &[]).0
                == (PackedManifest {
                    upload: last + 1,
                    ..previous.clone()
                })
        {
            walk.staging.install()?;
            return Ok(Sent::default());
        }

        let new_packs = walk.sink.finish().await?;
        let upload = new_packs.last().map_or(last + 1, |pack| pack.pack);
        let (manifest, expired) = manifest(upload, &new_packs);
        for retired in &expired {
            let key = remote.key(&pack_key(retired.pack));
            match client.delete(&key).await {
                Ok(()) | Err(object_store::Error::NotFound { .. }) => {}
                Err(error) => return Err(error).with_context(|| format!("deleting {key}")),
            }
        }
        walk.staging.manifest(&manifest)?;
        walk.staging.ready(upload)?;
        let attributes = match local {
            true => Attributes::new(),
            false => Attributes::from_iter([(Attribute::ContentType, "application/json")]),
        };
        let options = PutOptions {
            attributes,
            ..PutOptions::default()
        };
        let location = remote.key(MANIFEST);
        let json = serde_json::to_vec(&manifest)?;
        client
            .put_opts(&location, PutPayload::from(json), options)
            .await
            .with_context(|| format!("uploading {location}"))?;
        walk.staging.install()?;
        Ok(Sent {
            files: walk.files,
            bytes: new_packs.iter().map(|pack| pack.size).sum(),
            packs: new_packs.len(),
            merged: merged.len(),
        })
    }

    /// Delete each segment uploaded as it is now, but every page's last, which the next encode
    /// resumes. Returns how many it deleted.
    pub fn prune_segments(&self) -> anyhow::Result<usize> {
        let state = self.state()?;
        let mut deleted = 0;
        for id in state.chunk_ids()? {
            for page in state.chunk(id)?.pages {
                let Some((_, closed)) = page.segments.split_last() else {
                    continue;
                };
                let dir = self
                    .dir
                    .join(page_dir(PageId::new(id.level, page.x, page.y)));
                for (n, segment) in closed.iter().enumerate() {
                    let path = dir.join(format!("{n}.seg"));
                    let Some(stamp) = &segment.file.file else {
                        continue;
                    };
                    if stat(&path)? == Some(stamp.stat()) {
                        fs::remove_file(&path)
                            .with_context(|| format!("deleting {}", path.display()))?;
                        deleted += 1;
                    }
                }
            }
        }
        Ok(deleted)
    }
}

/// Fill an empty local state from the destination's manifest and chunks, for a directory
/// that has never uploaded there although the destination exists (a migrated bucket, or a
/// lost state). It knows nothing of the local files, so the next upload sends again each one
/// still here.
async fn bootstrap(state: &State, remote: &Remote<'_>) -> anyhow::Result<Option<PackedManifest>> {
    let Some(manifest) = remote.manifest().await? else {
        return Ok(None);
    };
    let mut staging = state.stage()?;
    for (key, &at) in &manifest.chunks {
        let id = ChunkId::parse(key).with_context(|| format!("a chunk key {key:?}"))?;
        staging.chunk(
            id,
            &ChunkRecord::from_remote(remote.chunk::<Chunk>(at).await?),
        )?;
    }
    let mut trends = TrendRecords::new();
    for (period, &at) in &manifest.trends {
        for (file, at) in remote.chunk::<TrendChunk>(at).await?.files {
            trends.insert(format!("{period}/{file}"), FileRecord { at, file: None });
        }
    }
    if let Some(at) = manifest.trend_index {
        trends.insert(TREND_INDEX.to_owned(), FileRecord { at, file: None });
    }
    staging.trends(&trends)?;
    staging.manifest(&manifest)?;
    staging.install()?;
    Ok(Some(manifest))
}

/// One upload's pass over the directory and its records, in pack order.
struct Walk<'a> {
    dir: &'a Path,
    /// The directory's top level, whose pages go up lossless; see [`publishable`].
    top: u8,
    sink: PackWriter,
    sources: Sources,
    staging: Staging,
    /// Live bytes per pack, of what the next manifest names.
    live: HashMap<u64, u64>,
    files: usize,
}

/// A file's location after this upload and the local file it is.
struct Placed {
    record: FileRecord,
    /// Whether its location changed.
    moved: bool,
}

type Walked = (
    BTreeMap<String, Location>,
    BTreeMap<String, Location>,
    Option<Location>,
);

impl Walk<'_> {
    /// Pages, chunk by chunk, then trend files, period by period, then the trend index.
    async fn everything(
        &mut self,
        state: &State,
        previous: Option<&PackedManifest>,
    ) -> anyhow::Result<Walked> {
        let no_locations = BTreeMap::new();
        let (old_chunks, old_trends) = match previous {
            Some(previous) => (&previous.chunks, &previous.trends),
            None => (&no_locations, &no_locations),
        };
        let mut chunks = BTreeMap::new();
        let mut ordered: BTreeMap<(u8, u32), (ChunkId, Vec<PageId>)> = BTreeMap::new();
        for page in local_pages(self.dir)? {
            let id = ChunkId::of(page);
            ordered
                .entry(id.order())
                .or_insert((id, Vec::new()))
                .1
                .push(page);
        }
        for id in state.chunk_ids()? {
            ordered.entry(id.order()).or_insert((id, Vec::new()));
        }
        for (id, pages) in ordered.into_values() {
            let old = state.chunk(id)?;
            let record = self.chunk(id, &pages, &old).await?;
            if record.pages.is_empty() {
                continue;
            }
            let key = id.key();
            let at = match old_chunks.get(&key) {
                Some(&at) if record.remote() == old.remote() && !self.sources.contains(at.pack) => {
                    at
                }
                _ => self.sink.append(&encode_chunk(&record.remote())?).await?,
            };
            self.count(at);
            if record != old {
                self.staging.chunk(id, &record)?;
            }
            chunks.insert(key, at);
        }

        let old = state.trends()?;
        let mut paths: BTreeSet<String> = trend_files(self.dir)?.into_iter().collect();
        paths.extend(old.keys().cloned());
        paths.remove(TREND_INDEX);
        let mut records = TrendRecords::new();
        let mut trends = BTreeMap::new();
        let mut period: Option<(String, TrendChunk, bool)> = None;
        for path in paths {
            let Some((grain, rest)) = path.split_once('/') else {
                continue;
            };
            let Some((name, file)) = rest.split_once('/') else {
                continue;
            };
            let key = format!("{grain}/{name}");
            if period.as_ref().is_some_and(|(current, ..)| *current != key) {
                let (key, chunk, moved) = period.take().expect("checked");
                self.trend_chunk(key, chunk, moved, old_trends, &mut trends)
                    .await?;
            }
            let placed = self
                .file(&self.dir.join(TRENDS).join(&path), old.get(&path))
                .await?;
            let (_, chunk, moved) =
                period.get_or_insert_with(|| (key, TrendChunk::default(), false));
            chunk.files.insert(file.to_owned(), placed.record.at);
            *moved |= placed.moved;
            records.insert(path, placed.record);
        }
        if let Some((key, chunk, moved)) = period {
            self.trend_chunk(key, chunk, moved, old_trends, &mut trends)
                .await?;
        }
        let path = self.dir.join(INDEX);
        let trend_index = match (path.exists(), old.get(TREND_INDEX)) {
            (false, None) => None,
            (_, old) => {
                let placed = self.file(&path, old).await?;
                let at = placed.record.at;
                records.insert(TREND_INDEX.to_owned(), placed.record);
                Some(at)
            }
        };
        if records != old {
            self.staging.trends(&records)?;
        }
        Ok((chunks, trends, trend_index))
    }

    /// Write `chunk` if any file in it moved or its last version is in a merged pack.
    async fn trend_chunk(
        &mut self,
        key: String,
        chunk: TrendChunk,
        moved: bool,
        old: &BTreeMap<String, Location>,
        trends: &mut BTreeMap<String, Location>,
    ) -> anyhow::Result<()> {
        let at = match old.get(&key) {
            Some(&at) if !moved && !self.sources.contains(at.pack) => at,
            _ => self.sink.append(&encode_chunk(&chunk)?).await?,
        };
        self.count(at);
        trends.insert(key, at);
        Ok(())
    }

    /// The record of chunk `id` after this upload, from its record `old` and its `pages` in
    /// the directory, in pack order.
    async fn chunk(
        &mut self,
        id: ChunkId,
        local: &[PageId],
        old: &ChunkRecord,
    ) -> anyhow::Result<ChunkRecord> {
        let mut pages: BTreeMap<u32, (PageId, Option<&PageRecord>)> = local
            .iter()
            .map(|&page| (page.morton(), (page, None)))
            .collect();
        for record in &old.pages {
            let page = PageId::new(id.level, record.x, record.y);
            pages.entry(page.morton()).or_insert((page, None)).1 = Some(record);
        }
        let mut next = ChunkRecord::default();
        // Each page with history, and every segment of each in pack order.
        let mut segments = Vec::new();
        for (page, old) in pages.into_values() {
            let dir = self.dir.join(page_dir(page));
            let index = stat(&dir.join("index.json"))?;
            let times: Vec<[u64; 2]> = match (index, old) {
                (Some(stat), Some(old)) if old.index == Some(stat) => {
                    old.segments.iter().map(|s| s.time).collect()
                }
                (Some(_), _) => {
                    read_json::<PageIndex>(&dir.join("index.json"))?
                        .unwrap_or_default()
                        .segments
                }
                (None, Some(old)) => old.segments.iter().map(|s| s.time).collect(),
                (None, None) => continue,
            };
            if times.is_empty() {
                continue;
            }
            for (n, &time) in times.iter().enumerate() {
                let file = old.and_then(|old| old.segments.get(n)).map(|s| &s.file);
                segments.push((next.pages.len(), dir.join(format!("{n}.seg")), time, file));
            }
            next.pages.push(PageRecord {
                x: page.x,
                y: page.y,
                index: index.or(old.and_then(|o| o.index)),
                segments: Vec::with_capacity(times.len()),
            });
        }
        let lossy = publishable(id.level, self.top);
        for window in segments.chunks(WINDOW) {
            let read: Vec<anyhow::Result<Local>> = tokio::task::block_in_place(|| {
                window
                    .par_iter()
                    .map(|(_, path, _, old)| read(path, *old, lossy))
                    .collect()
            });
            for ((page, _, time, old), local) in window.iter().zip(read) {
                let placed = self.place(local?, *old).await?;
                next.pages[*page].segments.push(SegmentRecord {
                    time: *time,
                    file: placed.record,
                });
            }
        }
        Ok(next)
    }

    /// Place the file at `path`, last uploaded as `old`; see [`Walk::place`].
    async fn file(&mut self, path: &Path, old: Option<&FileRecord>) -> anyhow::Result<Placed> {
        self.place(read(path, old, false)?, old).await
    }

    /// Place a local file, last uploaded as `old`: send it if it changed, otherwise keep it
    /// where it is (copying it into the new pack if its pack is merged).
    async fn place(&mut self, local: Local, old: Option<&FileRecord>) -> anyhow::Result<Placed> {
        let stamp = match local {
            Local::Changed(stamp, bytes) => {
                let at = self.sink.append(&bytes).await?;
                self.files += 1;
                self.count(at);
                return Ok(Placed {
                    record: FileRecord {
                        at,
                        file: Some(stamp),
                    },
                    moved: true,
                });
            }
            Local::Unchanged(stamp) => stamp,
        };
        let old = old.expect("an unchanged file was uploaded before");
        let (at, moved) = match self.sources.contains(old.at.pack) {
            true => (
                self.sink.append(&self.sources.read(old.at).await?).await?,
                true,
            ),
            false => (old.at, false),
        };
        self.count(at);
        Ok(Placed {
            record: FileRecord { at, file: stamp },
            moved,
        })
    }

    fn count(&mut self, at: Location) {
        *self.live.entry(at.pack).or_default() += at.len;
    }
}

/// A local file as an upload finds it, read ahead of placing it.
enum Local {
    /// As last uploaded, with its stamp now: `None` if it was never read from here.
    Unchanged(Option<Stamp>),
    /// Changed: its stamp, and the bytes to send.
    Changed(Stamp, Vec<u8>),
}

/// Whether segments at `level`, in a directory whose top level is `top`, go up with their
/// keyframes lossy. Level 0 is the lossless record of every change, and the top level stays
/// lossless for `wpa-merge`, which reads a shard's top pages back as its inputs; the mips
/// between are read through lossy keyframes once closed, so their open segments go up that
/// way too: they are what a reader with days of history fetches for nearly every page.
fn publishable(level: u8, top: u8) -> bool {
    (1..top).contains(&level)
}

/// The file at `path`, last uploaded as `old`, re-encoding its keyframe lossy if `lossy` and
/// it changed. A file whose size and time match its record isn't read, and one whose checksum
/// matches isn't sent; both checks are against the local file, never what went up.
fn read(path: &Path, old: Option<&FileRecord>, lossy: bool) -> anyhow::Result<Local> {
    let old_stamp = old.and_then(|old| old.file.as_ref());
    match (stat(path)?, old) {
        (Some(stat), Some(_)) if old_stamp.is_some_and(|stamp| stamp.stat() == stat) => {
            Ok(Local::Unchanged(old_stamp.cloned()))
        }
        (Some((len, modified_ns)), _) => {
            let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
            let stamp = Stamp {
                len,
                modified_ns,
                hash: checksum(&bytes),
            };
            if old_stamp.is_some_and(|old| old.hash == stamp.hash) {
                return Ok(Local::Unchanged(Some(stamp)));
            }
            let bytes = match lossy {
                true => wpa_codec::with_lossy_keyframe(&bytes)
                    .with_context(|| format!("making {}'s keyframe lossy", path.display()))?,
                false => bytes,
            };
            Ok(Local::Changed(stamp, bytes))
        }
        (None, Some(old)) => Ok(Local::Unchanged(old.file.clone())),
        (None, None) => bail!("{} is gone, and was never uploaded", path.display()),
    }
}

/// The pages with a directory under `dir`'s `pages/`, in pack order.
fn local_pages(dir: &Path) -> anyhow::Result<Vec<PageId>> {
    let mut pages = Vec::new();
    for (level, level_dir) in numbered(&dir.join(PAGES))? {
        for (y, row) in numbered(&level_dir)? {
            for (x, _) in numbered(&row)? {
                let (Ok(level), Ok(y), Ok(x)) =
                    (u8::try_from(level), u16::try_from(y), u16::try_from(x))
                else {
                    continue;
                };
                pages.push(PageId::new(level, x, y));
            }
        }
    }
    pages.sort_by_key(|&page| page_order(page));
    Ok(pages)
}

/// The subdirectories of `dir` named by a number, with it. A missing directory has none.
fn numbered(dir: &Path) -> anyhow::Result<Vec<(u32, PathBuf)>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("reading {}", dir.display())),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        if let Some(n) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse().ok())
            && entry.file_type()?.is_dir()
        {
            found.push((n, entry.path()));
        }
    }
    Ok(found)
}

/// The trend dataset's files under `dir`'s `trends/`, as paths under it: each block, and the
/// index. Staged and bookkeeping files are left out.
fn trend_files(dir: &Path) -> anyhow::Result<Vec<String>> {
    let mut files = Vec::new();
    let mut dirs = vec![String::new()];
    let root = dir.join(TRENDS);
    while let Some(relative) = dirs.pop() {
        let entries = match fs::read_dir(root.join(&relative)) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error).with_context(|| format!("reading {}", root.display())),
        };
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            if entry.file_type()?.is_dir() {
                dirs.push(path);
            } else if !name.starts_with('.') && (name.ends_with(".bin") || path == TREND_INDEX) {
                files.push(path);
            }
        }
    }
    Ok(files)
}
