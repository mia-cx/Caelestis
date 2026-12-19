//! Uploading a timelapse to its destination as format 4 ([`wpa_codec::pack`]): from one
//! directory, or from an archive's own directory and its shards' directories, which hold the
//! pages up to [`SHARD_LEVEL`].

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, bail};
use object_store::{Attribute, Attributes, ObjectStore, ObjectStoreExt, PutOptions, PutPayload};
use rayon::prelude::*;
use wpa_codec::Split;
use wpa_codec::manifest::{MANIFEST, Manifest, PageIndex, page_dir};
use wpa_codec::pack::{
    self, Chunk, ChunkId, Location, Pack, PackedManifest, Retired, TrendChunk, encode_chunk,
    pack_key, page_order,
};
use wpa_codec::trends::INDEX;
use wpa_encode::read_json;
use wpa_pyramid::{PageId, SHARD_LEVEL, TOP, shard_of_page};

use crate::remote::Remote;
use crate::sink::{MAX_PACK, PackWriter, Sources};
use crate::state::{
    ChunkRecord, FileRecord, NOWHERE, PageRecord, Published, SegmentRecord, Staging, Stamp, State,
    TrendRecords, checksum, stat, unreachable,
};
use crate::{Bucket, compact};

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

/// Uploads what changed in a timelapse to its destination as new packs, then the manifest:
/// the publisher's last step. See the crate docs.
///
/// A segment goes up whole, then as frames of added events until its next refill
/// ([`wpa_codec::Split`]). Nothing after the
/// manifest's end goes up: a segment's events after it wait, and a segment starting after it
/// waits whole. A sharded archive's shards encode on their own clocks, and its end is the
/// earliest of them.
#[derive(Clone)]
pub struct Uploader {
    /// The timelapse's own directory: its manifest, trends, upload records, and every page
    /// the shards don't hold.
    pub(crate) dir: PathBuf,
    /// Each shard's directory, shard `k`'s at `k`, holding its pages up to [`SHARD_LEVEL`];
    /// empty when `dir` holds every level.
    shards: Vec<PathBuf>,
    bucket: Bucket,
    /// Prepended to every bucket key: empty, or a folder ending in `/`.
    prefix: String,
    /// The most bytes a pack it writes holds.
    max_pack: u64,
    reuse_packs: bool,
}

impl Uploader {
    /// Upload the timelapse directory `dir` to `bucket`. Checks the bucket's settings now,
    /// rather than at the first upload.
    pub fn new(dir: PathBuf, bucket: Bucket) -> anyhow::Result<Self> {
        bucket.client()?;
        Ok(Self {
            dir,
            shards: Vec::new(),
            bucket,
            prefix: String::new(),
            max_pack: MAX_PACK,
            reuse_packs: false,
        })
    }

    /// Upload the pages up to [`SHARD_LEVEL`] from the shards' directories, shard `k`'s at
    /// `k`, rather than from the timelapse's own.
    pub fn with_shards(self, shards: Vec<PathBuf>) -> Self {
        Self { shards, ..self }
    }

    /// The directory holding `page`.
    fn page_root(&self, page: PageId) -> &Path {
        match self.shards.len() {
            0 => &self.dir,
            _ if page.level > SHARD_LEVEL => &self.dir,
            count => &self.shards[shard_of_page(page, count as u32) as usize],
        }
    }

    /// The pages with history in the directories, in pack order.
    fn local_pages(&self) -> anyhow::Result<Vec<PageId>> {
        if self.shards.is_empty() {
            return local_pages(&self.dir, |_| true);
        }
        let mut pages = local_pages(&self.dir, |level| level > SHARD_LEVEL)?;
        for shard in &self.shards {
            pages.extend(local_pages(shard, |level| level <= SHARD_LEVEL)?);
        }
        pages.sort_by_key(|&page| page_order(page));
        Ok(pages)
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

    /// Write packs of at most `bytes`, rather than [`MAX_PACK`]: smaller, never larger.
    pub fn pack_size(self, bytes: u64) -> Self {
        assert!(bytes <= MAX_PACK, "packs hold at most {MAX_PACK} bytes");
        Self {
            max_pack: bytes,
            ..self
        }
    }

    /// Keep earlier packs in place until nothing references them. This avoids downloading
    /// packs but leaves unused bytes in partially live ones. An existing destination needs
    /// its saved local index. Calling [`Self::upload`] before the first encode checks the
    /// destination without writing to it. Startup and crash recovery may read the manifest.
    pub fn reuse_packs(self) -> Self {
        Self {
            reuse_packs: true,
            ..self
        }
    }

    /// The destination's folder in the bucket: the prefix.
    pub fn destination(&self) -> String {
        self.prefix.clone()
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
        let previous = state.manifest()?;
        if self.reuse_packs && previous.is_none() && remote.manifest().await?.is_some() {
            bail!(
                "destination already exists. Restore its original work directory including .publish-* before resuming"
            );
        }
        // An archive before every shard has encoded has no manifest yet.
        let Some(mut timelapse) = read_json::<Manifest>(&self.dir.join(MANIFEST))? else {
            return Ok(Sent::default());
        };
        timelapse.format = pack::FORMAT;
        let previous = match previous {
            None if !self.reuse_packs => bootstrap(&state, &remote).await?,
            previous => previous,
        };
        let (last, packs, retired) = match &previous {
            Some(previous) => (
                previous.upload,
                previous.packs.clone(),
                previous.retired.clone(),
            ),
            None => (0, Vec::new(), Vec::new()),
        };
        // Whatever changed, trends alone included. The plan is empty once the last upload's
        // merges settled, so an upload with nothing new still costs nothing.
        let merged = if self.reuse_packs {
            Vec::new()
        } else {
            compact::plan(&packs, self.max_pack)
        };

        // Packs and manifests share one sequence of numbers, so a pack number a manifest named
        // never names other bytes: the CDN keeps a pack's bytes for good. A failed upload's
        // packs, which no manifest named, the retry writes over.
        let local = self.bucket.directory().is_some();
        let mut walk = Walk {
            uploader: self,
            cut_ms: timelapse.end_ms,
            sink: PackWriter::new(client.clone(), &destination, last + 1, self.max_pack, local),
            sources: Sources::new(client.clone(), &destination, merged.iter().copied()),
            staging: state.stage()?,
            live: HashMap::new(),
            files: 0,
        };
        let (chunks, trends, trend_index) = walk.everything(&state, previous.as_ref()).await?;

        let written = walk.sink.len() > 0;
        let live = |pack: u64| walk.live.get(&pack).copied().unwrap_or(0);
        let merged_count = merged.len();
        let retiring = if self.reuse_packs {
            packs
                .iter()
                .filter(|p| live(p.pack) == 0)
                .map(|p| p.pack)
                .collect()
        } else {
            merged
        };
        let kept_packs: Vec<Pack> = packs
            .iter()
            .filter(|p| !retiring.contains(&p.pack))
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
            kept.extend(retiring.iter().map(|&pack| Retired { pack, upload }));
            let manifest = PackedManifest {
                timelapse: timelapse.clone(),
                upload,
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
            delete_packs(&remote, &state, state.deletes()?).await?;
            return Ok(Sent::default());
        }

        let new_packs = walk.sink.finish().await?;
        let upload = new_packs.last().map_or(last + 1, |pack| pack.pack);
        let (manifest, expired) = manifest(upload, &new_packs);
        // The packs this manifest stops keeping go once it is up; any a delete fails on wait
        // in the state for the next upload.
        let mut deletes = state.deletes()?;
        deletes.extend(expired.iter().map(|retired| retired.pack));
        walk.staging.deletes(&deletes)?;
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
        delete_packs(&remote, &state, deletes).await?;
        Ok(Sent {
            files: walk.files,
            bytes: new_packs.iter().map(|pack| pack.size).sum(),
            packs: new_packs.len(),
            merged: merged_count,
        })
    }

    /// Delete each segment uploaded with every event as it is now, but every page's last, which
    /// the next encode resumes. Returns how many it deleted.
    pub fn prune_segments(&self) -> anyhow::Result<usize> {
        let state = self.state()?;
        let prune = |id: ChunkId| -> anyhow::Result<usize> {
            let mut deleted = 0;
            for page in state.chunk(id)?.pages {
                let Some((_, closed)) = page.segments.split_last() else {
                    continue;
                };
                let page = PageId::new(id.level, page.x, page.y);
                let dir = self.page_root(page).join(page_dir(page));
                for (n, segment) in closed.iter().enumerate() {
                    let path = dir.join(format!("{n}.seg"));
                    // Only a file that went up with every event, and hasn't changed since, or
                    // one playback never reaches, which never goes up: the segment after it
                    // starts no later, at or before the end, so every reader is past it.
                    let delete = match &segment.file.file {
                        _ if segment.file.at == NOWHERE => stat(&path)?.is_some(),
                        Some(stamp) => stamp.cut.is_none() && stat(&path)? == Some(stamp.stat()),
                        None => false,
                    };
                    if !delete {
                        continue;
                    }
                    fs::remove_file(&path)
                        .with_context(|| format!("deleting {}", path.display()))?;
                    deleted += 1;
                }
            }
            Ok(deleted)
        };
        state.chunk_ids()?.into_par_iter().map(prune).sum()
    }
}

/// Delete `packs`, which no manifest still keeps, from the destination, and record in `state`
/// those a delete failed on, to try again at the next upload. A failed delete never fails an
/// upload: its manifest is up already, and a pack left over costs only its storage.
async fn delete_packs(remote: &Remote<'_>, state: &State, packs: Vec<u64>) -> anyhow::Result<()> {
    if packs.is_empty() {
        return Ok(());
    }
    let mut failed = Vec::new();
    for pack in packs {
        let key = remote.key(&pack_key(pack));
        match remote.client().delete(&key).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => {}
            Err(error) => {
                eprintln!("wpa-publish: deleting {key} failed, trying again next upload: {error}");
                failed.push(pack);
            }
        }
    }
    state.set_deletes(&failed)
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

/// One upload's pass over the directories and their records, in pack order.
struct Walk<'a> {
    uploader: &'a Uploader,
    /// The manifest's end: nothing later goes up.
    cut_ms: u64,
    sink: PackWriter,
    sources: Sources,
    staging: Staging,
    /// Live bytes per pack, of what the next manifest names.
    live: HashMap<u64, u64>,
    files: usize,
}

/// A segment an upload places, as listed before its window is read.
struct Pending<'a> {
    /// Its page's place in the chunk record being built.
    page: usize,
    path: PathBuf,
    /// Its keyframe and last event time, as the directory or the record lists them.
    time: [u64; 2],
    old: Option<&'a SegmentRecord>,
    /// The end it goes up cut at, if it has events after it.
    cut: Option<u64>,
    /// Playback never shows it ([`unreachable`]): it isn't published.
    unreachable: bool,
    /// The last visible segment of a live regional or world page.
    preview: bool,
    previous_preview: Option<Location>,
}

/// The records `old` of a page's segments read back from the destination, matched to its
/// segments with keyframe times `times`: by keyframe time, a run of segments sharing one
/// matched from its end. The destination doesn't name the segments playback can't reach
/// ([`unreachable`]), which each start when the segment after them does, so the last of a
/// run is the one it names. Records an upload wrote from the directory match place for place.
fn aligned<'a>(old: &'a [SegmentRecord], times: &[[u64; 2]]) -> Vec<Option<&'a SegmentRecord>> {
    let mut matched = vec![None; times.len()];
    let mut records = old;
    let mut n = 0;
    while n < times.len() {
        let start = times[n][0];
        let run = n + times[n..]
            .iter()
            .take_while(|time| time[0] == start)
            .count();
        let before = records.iter().take_while(|r| r.time[0] < start).count();
        records = &records[before..];
        let same = records.iter().take_while(|r| r.time[0] == start).count();
        let take = same.min(run - n);
        for (slot, record) in matched[run - take..run]
            .iter_mut()
            .zip(&records[same - take..same])
        {
            *slot = Some(record);
        }
        records = &records[same..];
        n = run;
    }
    matched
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

/// The indexes go at offset zero. Only the last pack is still open when all locations
/// are known. Keep earlier chunks compressed and stage their records as we go.
#[derive(Default)]
struct Indexes {
    fixed: Vec<(ChunkId, Vec<u8>)>,
    pending: Vec<(ChunkId, ChunkRecord)>,
    trends: Vec<(String, TrendChunk)>,
}

impl Indexes {
    fn seal(&mut self, staging: &mut Staging) -> anyhow::Result<()> {
        for (id, record) in self.pending.drain(..) {
            self.fixed
                .push((id, encode_chunk(&record.remote(id.level))?));
            staging.chunk(id, &record)?;
        }
        Ok(())
    }

    /// Moving the last pack's data changes the compressed length of the indexes naming
    /// it. Fill its prefix with leading chunks and spill the rest in order.
    async fn write(
        mut self,
        walk: &mut Walk<'_>,
        records: &mut TrendRecords,
        chunks: &mut BTreeMap<String, Location>,
        trends: &mut BTreeMap<String, Location>,
    ) -> anyhow::Result<()> {
        let pack = walk.sink.current();
        let mut prefix = 0;
        let mut leading = self.fixed.len() + self.pending.len() + self.trends.len();
        let (pages, periods) = loop {
            let pages = self
                .pending
                .iter()
                .map(|(id, record)| encode_chunk(&record.remote(id.level)))
                .collect::<anyhow::Result<Vec<_>>>()?;
            let periods = self
                .trends
                .iter()
                .map(|(_, chunk)| encode_chunk(chunk))
                .collect::<anyhow::Result<Vec<_>>>()?;
            let fixed = self.fixed.iter().map(|(_, bytes)| bytes);
            let mut next = 0;
            let mut count = 0;
            for bytes in fixed.chain(&pages).chain(&periods).take(leading) {
                let size = next + bytes.len() as u64;
                if !walk.sink.fits(size) {
                    break;
                }
                next = size;
                count += 1;
            }
            // Never bring a spilled chunk back on a later pass. For the same set of
            // chunks only grow the reservation, so compression can't cause a cycle.
            if count == leading && next <= prefix {
                break (pages, periods);
            }
            leading = count;
            let shift = |at: &mut Location| {
                if at.pack == pack {
                    at.offset = at.offset - prefix + next;
                }
            };
            for (_, record) in &mut self.pending {
                record.pages.iter_mut().filter_map(|page| page.latest.as_mut()).for_each(shift);
                for segment in record.pages.iter_mut().flat_map(|page| &mut page.segments) {
                    shift(&mut segment.file.at);
                    segment.frames.iter_mut().for_each(shift);
                }
            }
            for (_, chunk) in &mut self.trends {
                chunk.files.values_mut().for_each(shift);
            }
            records
                .values_mut()
                .for_each(|record| shift(&mut record.at));
            prefix = next;
        };
        let fixed = self.fixed.iter().map(|(_, bytes)| bytes);
        let mut indexes = fixed.chain(&pages).chain(&periods).peekable();
        let data = walk.sink.take_data();
        let mut locations = Vec::new();
        for bytes in indexes.by_ref().take(leading) {
            locations.push(walk.sink.append(bytes).await?);
        }
        walk.sink.restore_data(data, prefix);
        if indexes.peek().is_some() {
            walk.sink.cut().await?;
        }
        for bytes in indexes {
            locations.push(walk.sink.append(bytes).await?);
        }
        let mut locations = locations.into_iter();
        for ((id, _), at) in self.fixed.into_iter().zip(&mut locations) {
            chunks.insert(id.key(), at);
        }
        for ((id, record), at) in self.pending.into_iter().zip(&mut locations) {
            walk.staging.chunk(id, &record)?;
            chunks.insert(id.key(), at);
        }
        for ((key, _), at) in self.trends.into_iter().zip(locations) {
            trends.insert(key, at);
        }
        Ok(())
    }
}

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
        let mut indexes = Indexes::default();
        let mut ordered: BTreeMap<(u8, u32), (ChunkId, Vec<PageId>)> = BTreeMap::new();
        for page in self.uploader.local_pages()? {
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
            let pack = self.sink.current();
            let record = self.chunk(id, &pages, &old).await?;
            if pack != self.sink.current() {
                indexes.seal(&mut self.staging)?;
            }
            if record.pages.is_empty() {
                continue;
            }
            let key = id.key();
            let level = id.level;
            let kept = record.remote(level) == old.remote(level) && !old.names_unreachable(level);
            if let Some(&at) = old_chunks.get(&key)
                && kept
                && !self.sources.contains(at.pack)
            {
                self.count(at);
                chunks.insert(key, at);
                if record != old {
                    self.staging.chunk(id, &record)?;
                }
            } else {
                indexes.pending.push((id, record));
            }
        }

        let old = state.trends()?;
        let uploader = self.uploader;
        let dir = &uploader.dir;
        // The directory holds the whole trend dataset, which deletes the hours past its
        // horizon: a file gone from it goes from the destination.
        let mut paths: BTreeSet<String> = trend_files(dir)?.into_iter().collect();
        paths.remove(TREND_INDEX);
        // A period that lost a file names fewer, though every file left is as it was.
        let shrunk: BTreeSet<String> = old
            .keys()
            .filter(|path| *path != TREND_INDEX && !paths.contains(*path))
            .filter_map(|path| period_of(path))
            .collect();
        let mut records = TrendRecords::new();
        let mut trends = BTreeMap::new();
        let mut periods = BTreeMap::new();
        for path in paths {
            let Some(key) = period_of(&path) else {
                continue;
            };
            let file = &path[key.len() + 1..];
            let placed = self
                .file(&dir.join(TRENDS).join(&path), old.get(&path))
                .await?;
            let (chunk, moved) = periods.entry(key).or_insert((TrendChunk::default(), false));
            chunk.files.insert(file.to_owned(), placed.record.at);
            *moved |= placed.moved;
            records.insert(path, placed.record);
        }
        for (key, (chunk, moved)) in periods {
            if let Some(&at) = old_trends.get(&key)
                && !moved
                && !shrunk.contains(&key)
                && !self.sources.contains(at.pack)
            {
                self.count(at);
                trends.insert(key, at);
            } else {
                indexes.trends.push((key, chunk));
            }
        }
        let path = dir.join(INDEX);
        if path.exists() || old.contains_key(TREND_INDEX) {
            let placed = self.file(&path, old.get(TREND_INDEX)).await?;
            records.insert(TREND_INDEX.to_owned(), placed.record);
        }
        indexes
            .write(self, &mut records, &mut chunks, &mut trends)
            .await?;
        let trend_index = records.get(TREND_INDEX).map(|record| record.at);
        if records != old {
            self.staging.trends(&records)?;
        }
        Ok((chunks, trends, trend_index))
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
        let pages: Vec<(PageId, Option<&PageRecord>)> = pages.into_values().collect();
        // A record holds the index's times when it holds every segment, none of them cut: it
        // names a cut one by the time it was cut at, and a segment after the end not at all.
        let whole = |old: &PageRecord| {
            let cut = |s: &SegmentRecord| s.file.file.as_ref().is_some_and(|f| f.cut.is_some());
            old.listed == Some(old.segments.len()) && !old.segments.iter().any(cut)
        };
        let recorded = |old: &PageRecord| old.segments.iter().map(|s| s.time).collect();
        // Each page's index, looked up and read where its record doesn't hold it already. A
        // lookup is a disk read once the directory is out of the cache, and a chunk has up to
        // thousands of pages, so they're looked up in parallel like the segments below.
        let uploader = self.uploader;
        let indexes = tokio::task::block_in_place(|| {
            pages
                .par_iter()
                .map(|&(page, old)| {
                    let dir = uploader.page_root(page).join(page_dir(page));
                    let index = stat(&dir.join("index.json"))?;
                    let times: Option<(Vec<[u64; 2]>, _)> = match (index, old) {
                        (Some(stat), Some(old)) if old.index == Some(stat) && whole(old) => {
                            Some((recorded(old), old.listed))
                        }
                        (Some(_), _) => {
                            let times = read_json::<PageIndex>(&dir.join("index.json"))?
                                .unwrap_or_default()
                                .segments;
                            let listed = times.len();
                            Some((times, Some(listed)))
                        }
                        (None, Some(old)) => Some((recorded(old), old.listed)),
                        (None, None) => None,
                    };
                    anyhow::Ok((dir, index, times))
                })
                .collect::<anyhow::Result<Vec<_>>>()
        })?;
        let mut next = ChunkRecord::default();
        // Each page with history up to the end, and every segment of each in pack order.
        let mut segments = Vec::new();
        for ((page, old), (dir, index, times)) in pages.into_iter().zip(indexes) {
            let Some((times, listed)) = times else {
                continue;
            };
            // A segment starting after the end waits for a later upload.
            let published = times.partition_point(|&[start, _]| start <= self.cut_ms);
            if published == 0 {
                continue;
            }
            let times = &times[..published];
            let olds = match old {
                // Read back from the destination, which names no segment playback can't reach.
                Some(old) if old.index.is_none() => aligned(&old.segments, times),
                Some(old) => (0..published).map(|n| old.segments.get(n)).collect(),
                None => vec![None; published],
            };
            let previous_preview = old.filter(|p| p.segments.len() == published).and_then(|p| p.latest);
            for (n, (&time, old)) in times.iter().zip(olds).enumerate() {
                segments.push(Pending {
                    page: next.pages.len(),
                    path: dir.join(format!("{n}.seg")),
                    time,
                    old,
                    cut: (time[1] > self.cut_ms).then_some(self.cut_ms),
                    unreachable: unreachable(page.level, times, n),
                    preview: n + 1 == published && page.level >= SHARD_LEVEL
                        && !uploader.shards.is_empty() && !uploader.reuse_packs,
                    previous_preview,
                });
            }
            next.pages.push(PageRecord {
                x: page.x,
                y: page.y,
                index: index.or(old.and_then(|o| o.index)),
                listed,
                latest: None,
                segments: Vec::with_capacity(published),
            });
        }
        for window in segments.chunks(WINDOW) {
            let read: Vec<_> = tokio::task::block_in_place(|| {
                window
                    .par_iter()
                    .map(|s| match s.unreachable {
                        true => Ok((Local::Unchanged(None), None)),
                        false => read_segment(s, id.level, uploader.max_pack),
                    })
                    .collect()
            });
            let read = read.into_iter().collect::<anyhow::Result<Vec<_>>>()?;
            if let Some(i) = read
                .iter()
                .position(|(local, _)| matches!(local, Local::Missing))
            {
                bail!(
                    "{} is gone, and was never uploaded",
                    window[i].path.display()
                );
            }
            for (segment, (local, snapshot)) in window.iter().zip(read) {
                // Not named, so neither sent, copied nor counted live: a merge frees its bytes.
                // Its record keeps the local file's stamp, for pruning.
                if segment.unreachable {
                    next.pages[segment.page].segments.push(SegmentRecord {
                        time: segment.old.map_or(segment.time, |old| old.time),
                        file: FileRecord {
                            at: NOWHERE,
                            file: segment.old.and_then(|old| old.file.file.clone()),
                        },
                        frames: Vec::new(),
                    });
                    continue;
                }
                let time = match (&local, segment.old) {
                    (Local::Changed(_, _, Some(end)), _) => [segment.time[0], *end],
                    (Local::Unchanged(_), Some(old)) if segment.cut.is_some() => old.time,
                    _ => segment.time,
                };
                let unchanged = matches!(local, Local::Unchanged(_));
                let (file, frames) = self.place_segment(local, segment.old, id.level).await?;
                if segment.preview {
                    let size = file.at.len + frames.iter().map(|at| at.len).sum::<u64>();
                    let latest = if unchanged && let Some(at) = segment.previous_preview {
                        Some(if self.sources.contains(at.pack) {
                            self.sink.append(&self.sources.read(at).await?).await?
                        } else {
                            at
                        })
                    } else if let Some(bytes) = snapshot.filter(|b| (b.len() as u64) < size) {
                        Some(self.sink.append(&bytes).await?)
                    } else {
                        None
                    };
                    if let Some(at) = latest {
                        self.count(at);
                        next.pages[segment.page].latest = Some(at);
                    }
                }
                next.pages[segment.page]
                    .segments
                    .push(SegmentRecord { time, file, frames });
            }
        }
        Ok(next)
    }

    /// Place a segment last uploaded as `old`: send what changed, and copy its parts in merged
    /// packs into the new ones. The parts this upload writes, copied or new, go up back to back
    /// as one range wherever they follow each other, so a merge leaves a segment in as few
    /// places as it can. Returns where its first part is, with the local file, and where its
    /// frames are.
    async fn place_segment(
        &mut self,
        local: Local,
        old: Option<&SegmentRecord>,
        level: u8,
    ) -> anyhow::Result<(FileRecord, Vec<Location>)> {
        let old_parts = || {
            let old = old.expect("only a segment uploaded before is appended to or kept");
            std::iter::once(old.file.at).chain(old.frames.iter().copied())
        };
        let (stamp, kept, new): (_, Vec<Location>, _) = match local {
            Local::Changed(stamp, Payload::Whole(bytes), _) => (stamp, Vec::new(), bytes),
            Local::Changed(stamp, Payload::Frame(bytes), _) => {
                (stamp, old_parts().collect(), bytes)
            }
            Local::Changed(stamp, Payload::Refill(bytes), _) => {
                let head = stamp.as_ref().and_then(|s| s.published.as_ref()?.head);
                let head = head.expect("a refilled copy's head is known");
                let at = old_parts().next().expect("a segment has a first part");
                (stamp, vec![Location { len: head, ..at }], bytes)
            }
            Local::Unchanged(stamp) => (stamp, old_parts().collect(), Vec::new()),
            Local::Missing => unreachable!("a missing file is adopted or refused before"),
        };
        if !new.is_empty() {
            self.files += 1;
        }
        let max = self.uploader.max_pack;
        let reunite = fragmented(level, kept.len())
            && kept.iter().any(|at| self.sources.contains(at.pack))
            && kept.iter().map(|at| at.len).sum::<u64>() + new.len() as u64 <= max;
        let mut parts = Vec::with_capacity(kept.len() + 1);
        let mut run = Vec::new();
        for at in kept {
            let copy = reunite || self.sources.contains(at.pack);
            if !run.is_empty() && (!copy || run.len() as u64 + at.len > max) {
                parts.push(self.sink.append(&run).await?);
                run.clear();
            }
            if copy {
                run.extend(self.sources.read(at).await?);
            } else {
                parts.push(at);
            }
        }
        if !run.is_empty() && (run.len() + new.len()) as u64 > max {
            parts.push(self.sink.append(&run).await?);
            run.clear();
        }
        run.extend(new);
        if !run.is_empty() {
            parts.push(self.sink.append(&run).await?);
        }
        for &at in &parts {
            self.count(at);
        }
        let at = parts.remove(0);
        Ok((FileRecord { at, file: stamp }, parts))
    }

    /// Place the trend file at `path`, last uploaded as `old`: send it if it changed,
    /// otherwise keep it where it is (copying it into the new pack if its pack is merged).
    async fn file(&mut self, path: &Path, old: Option<&FileRecord>) -> anyhow::Result<Placed> {
        let stamp = match read(path, old)? {
            Local::Changed(stamp, Payload::Whole(bytes), _) => {
                let at = self.sink.append(&bytes).await?;
                self.files += 1;
                self.count(at);
                return Ok(Placed {
                    record: FileRecord { at, file: stamp },
                    moved: true,
                });
            }
            Local::Changed(..) => unreachable!("only segments go up in parts"),
            Local::Unchanged(stamp) => stamp,
            Local::Missing => bail!("{} is gone, and was never uploaded", path.display()),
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
    /// Changed: its stamp (`None` for a segment adopted from elsewhere), what to send, and for
    /// a segment cut at the end, its last event time kept.
    Changed(Option<Stamp>, Payload, Option<u64>),
    /// Neither here nor ever uploaded.
    Missing,
}

/// What an upload sends of a changed file.
enum Payload {
    /// The file, or the segment as far as it goes up.
    Whole(Vec<u8>),
    /// A frame of the events added to a segment since its copy was sent, to follow it.
    Frame(Vec<u8>),
    /// A segment's events as one frame, to follow its copy's head in place of its frames.
    Refill(Vec<u8>),
}

/// After this many appended parts, refill the events in one frame if they fit.
/// Level zero and oversized mips can keep their published head in place. At eight,
/// a page changing every hourly upload resends its events once in eight hours.
const MAX_FRAMES: usize = 8;

/// Above this many parts, reunite a mip on append or merge if it fits in one pack.
/// In a simulated eight-page viewport this cut 5.5 parts to 3 per segment. Going
/// down to three cost another seven PUTs in 24 updates with 256 KiB packs.
const MIP_PART_THRESHOLD: usize = 4;

fn fragmented(level: u8, parts: usize) -> bool {
    level > 0 && parts > MIP_PART_THRESHOLD
}

/// Whether segments at `level` go up with their keyframes lossy. Level 0 is the lossless
/// record of every change, and the top level is one small page; the mips between are read
/// through lossy keyframes once closed, so their open segments go up that way too: they are
/// what a reader with days of history fetches for nearly every page.
fn publishable(level: u8) -> bool {
    (1..TOP).contains(&level)
}

/// The trend file at `path`, last uploaded as `old`. A file whose size and time match its
/// record isn't read, and one whose checksum matches isn't sent.
fn read(path: &Path, old: Option<&FileRecord>) -> anyhow::Result<Local> {
    let old_stamp = old.and_then(|old| old.file.as_ref());
    match (stat(path)?, old) {
        (Some(stat), Some(_)) if old_stamp.is_some_and(|s| s.stat() == stat) => {
            Ok(Local::Unchanged(old_stamp.cloned()))
        }
        (Some((len, modified_ns)), _) => {
            let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
            let stamp = Stamp {
                len,
                modified_ns,
                hash: checksum(&bytes),
                cut: None,
                published: None,
            };
            if old_stamp.is_some_and(|old| old.hash == stamp.hash) {
                return Ok(Local::Unchanged(Some(stamp)));
            }
            Ok(Local::Changed(Some(stamp), Payload::Whole(bytes), None))
        }
        (None, Some(old)) => Ok(Local::Unchanged(old.file.clone())),
        (None, None) => Ok(Local::Missing),
    }
}

/// The segment file at `path`, last uploaded as `old`, kept up to `cut` (the manifest's end,
/// when it has events after it), its keyframe lossy at [`publishable`] levels.
///
/// A file whose size, time and cut match its record isn't read. One whose keyframe time and
/// first events are those of the copy sent is that segment with events added. Send those
/// as a frame until refill. A fragmented mip refills from the local file already in
/// memory, so no remote read is needed. Anything else goes up whole.
/// A copy recorded before segments went up in parts is the file as it was then, if its
/// checksum still matches: the first upload reads such a file once to record what it holds.
fn read_segment(
    segment: &Pending<'_>,
    level: u8,
    max_pack: u64,
) -> anyhow::Result<(Local, Option<Vec<u8>>)> {
    let (path, old, cut) = (&segment.path, segment.old, segment.cut);
    let lossy = publishable(level);
    let old_stamp = old.and_then(|old| old.file.file.as_ref());
    let Some((len, modified_ns)) = stat(path)? else {
        return Ok((match old {
            Some(old) => Local::Unchanged(old.file.file.clone()),
            None => Local::Missing,
        }, None));
    };
    let recorded = |s: &Stamp| s.stat() == (len, modified_ns) && s.cut == cut;
    if let Some(stamp) = old_stamp.filter(|s| recorded(s) && s.published.is_some()) {
        return Ok((Local::Unchanged(Some(stamp.clone())), None));
    }
    let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let split = Split::new(&bytes).with_context(|| format!("reading {}", path.display()))?;
    let kept = cut.map_or(split.len(), |until_ms| split.until(until_ms));
    let end = cut.map(|_| split.end_ms(kept));
    let mut stamp = Stamp {
        len,
        modified_ns,
        hash: checksum(&bytes),
        cut,
        published: None,
    };
    // How many events the copy holds, and its head, if this file is it with events added.
    let sent = old_stamp.and_then(|old| match &old.published {
        Some(sent) => {
            let events = usize::try_from(sent.events).ok()?;
            (events <= kept && events_checksum(&split, events) == sent.hash)
                .then_some((events, sent.head))
        }
        None if old.hash == stamp.hash => Some((
            old.cut
                .map_or(split.len(), |until_ms| split.until(until_ms)),
            None,
        )),
        None => None,
    });
    let sent = sent.filter(|&(from, _)| from <= kept);
    let mut published = Published {
        events: kept as u64,
        hash: events_checksum(&split, kept),
        head: sent.and_then(|(_, head)| head),
    };
    let frames = old.map_or(0, |old| old.frames.len());
    // Even when the keyframe and events won't fit together, the events alone
    // may still fit behind the published head.
    let append = |from| -> anyhow::Result<Payload> {
        if frames >= MAX_FRAMES && published.head.is_some() {
            let events = split.first_frame(kept)?;
            if events.len() as u64 <= max_pack {
                return Ok(Payload::Refill(events));
            }
        }
        Ok(Payload::Frame(split.frame(from, kept)?))
    };
    let payload = match sent {
        Some((from, _)) if from == kept => {
            stamp.published = Some(published);
            return Ok((Local::Unchanged(Some(stamp)), None));
        }
        Some((from, _)) if fragmented(level, frames + 1) => {
            let bytes = whole(&split, kept, lossy)?;
            if bytes.len() as u64 <= max_pack {
                Payload::Whole(bytes)
            } else {
                append(from)?
            }
        }
        Some((from, head)) if head.is_some() || frames < MAX_FRAMES => append(from)?,
        // A copy sent before segments went up in parts has no head to keep.
        _ => Payload::Whole(whole(&split, kept, lossy)?),
    };
    if let Payload::Whole(bytes) = &payload {
        published.head = Some(wpa_codec::head_len(bytes)? as u64);
    }
    stamp.published = Some(published);
    let snapshot = if segment.preview && kept > 0 {
        Some(split.mip_snapshot(kept)?).filter(|b| b.len() as u64 <= max_pack)
    } else {
        None
    };
    Ok((Local::Changed(Some(stamp), payload, end), snapshot))
}

/// The segment with its first `kept` events and the keyframe as it would go up whole.
fn whole(split: &Split, kept: usize, lossy: bool) -> anyhow::Result<Vec<u8>> {
    let bytes = split.whole(kept)?;
    match lossy {
        true => wpa_codec::with_lossy_keyframe(&bytes).context("making the keyframe lossy"),
        false => Ok(bytes),
    }
}

/// The checksum a [`Published`] keeps of a segment's keyframe time and first `count` events.
fn events_checksum(split: &Split, count: usize) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(&split.start_ms().to_le_bytes());
    hasher.update(split.raw(count));
    hasher.finalize().to_hex()[..32].to_owned()
}

/// The pages with a directory under `dir`'s `pages/` at the levels `levels` takes, in pack
/// order.
pub(crate) fn local_pages(dir: &Path, levels: impl Fn(u8) -> bool) -> anyhow::Result<Vec<PageId>> {
    let mut pages = Vec::new();
    for (level, level_dir) in numbered(&dir.join(PAGES))? {
        let Ok(level) = u8::try_from(level) else {
            continue;
        };
        if !levels(level) {
            continue;
        }
        for (y, row) in numbered(&level_dir)? {
            for (x, _) in numbered(&row)? {
                let (Ok(y), Ok(x)) = (u16::try_from(y), u16::try_from(x)) else {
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

/// The trend period a trend file's path under `trends/` is in, `<grain>/<period>`.
fn period_of(path: &str) -> Option<String> {
    let (grain, rest) = path.split_once('/')?;
    let (name, _) = rest.split_once('/')?;
    Some(format!("{grain}/{name}"))
}

/// The trend dataset's files under `dir`'s `trends/`, as paths under it: each block, and the
/// index. Staged and bookkeeping files are left out.
pub(crate) fn trend_files(dir: &Path) -> anyhow::Result<Vec<String>> {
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
