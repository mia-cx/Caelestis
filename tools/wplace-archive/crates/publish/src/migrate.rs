//! Moving a bucket published in format 3 (an object per file: `pages/<level>/<y>/<x>/index.json`
//! and `<n>.seg`, `trends/…`, `manifest.json`) to format 4 ([`wpa_codec::pack`]). The format-3
//! objects are the only copy of closed segments, since the encoders keep only each page's last,
//! so the migration reads every one of them from the bucket.
//!
//! A sharded bucket keeps every page at the root's `pages/`, and each shard's manifest and
//! trends under `shards/<k>/`. It migrates into one destination per shard, `shards/<k>/`,
//! holding the shard's pages up to [`SHARD_LEVEL`], and the root, holding the pages above it,
//! shards first: the root's format-4 manifest is what readers switch on.
//!
//! Each destination is written in pack order as packs of at most [`Migration::pack_size`]
//! ([`MAX_PACK`] unless smaller), cut between pages, and each pack is read back and checked
//! against what was read from format 3 before it counts. The bucket is listed once and the
//! listing kept in the state directory, with the packs done, the chunks they complete and the
//! pages of the chunk they end in, so a migration that stops resumes after the last pack it
//! finished. The destination's manifest goes up once all its packs are; until then readers
//! see format 3.
//!
//! The uploaders then take the destinations over: with no local record of one, an upload
//! reads its manifest and chunks back (see `Uploader`). Deleting the format-3 objects is a
//! separate choice ([`Migration::deleting`]), made only once every destination is migrated.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, ensure};
use futures::{StreamExt, TryStreamExt, future, stream};
use object_store::path::Path as Key;
use object_store::{Attribute, Attributes, ObjectStore, PutOptions, PutPayload};
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{self, MANIFEST, Manifest, PageIndex, index_path, segment_path};
use wpa_codec::pack::{
    self, Chunk, ChunkId, ChunkPage, Location, Pack, PackedManifest, PackedSegment, TrendChunk,
    encode_chunk, pack_key, page_order,
};
use wpa_codec::trends::INDEX;
use wpa_pyramid::{PageId, SHARD_LEVEL, shard_of_page};

use crate::remote::Remote;
use crate::sink::{MAX_PACK, PackWriter, Sources};
use crate::state::checksum;
use crate::{Bucket, SHARDS};

/// Downloads at once. Most format-3 objects are a few KB and a GET takes ~0.2 s, so only
/// many in flight keep the migration from taking days: 64 read ~0.4 MB/s.
const PARALLEL: usize = 512;

/// A format-3 bucket (or a folder of one) to migrate.
pub struct Migration {
    bucket: Bucket,
    /// Where the listing and progress are kept.
    state: PathBuf,
    prefix: String,
    shards: Option<u32>,
    pack_size: u64,
    delete: bool,
}

/// What a migration did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Migrated {
    pub destinations: usize,
    /// Pages and segments read from format 3 this run, and the pack bytes they made.
    pub pages: usize,
    pub segments: usize,
    pub bytes: u64,
    /// Format-3 objects deleted.
    pub deleted: usize,
}

/// One destination's progress, kept in the state directory.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Progress {
    /// The packs written and checked, and the chunks they hold whole.
    packs: Vec<Pack>,
    chunks: BTreeMap<String, Location>,
    /// The chunk the last pack ends in, with its pages the packs hold.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<Pending>,
    /// Whether its manifest is up.
    done: bool,
}

/// A chunk part-way into the packs: the first of its pages, in pack order.
#[derive(Debug, Serialize, Deserialize)]
struct Pending {
    chunk: String,
    pages: Chunk,
}

/// A destination of the migration and the format-3 pages that go into it.
struct Destination {
    /// Its folder: the prefix, or `<prefix>shards/<k>/`. Its format-3 manifest and trends are
    /// there too.
    prefix: String,
    pages: Vec<PageId>,
    /// For the root of a sharded bucket, the shard count.
    shards: Option<u32>,
}

impl Migration {
    /// Migrate the root of `bucket`, keeping the listing and progress in `state`.
    pub fn new(bucket: Bucket, state: PathBuf) -> Self {
        Self {
            bucket,
            state,
            prefix: String::new(),
            shards: None,
            pack_size: MAX_PACK,
            delete: false,
        }
    }

    /// Migrate the timelapse under the bucket's folder `prefix` (e.g. `eralyon`).
    pub fn under(self, prefix: &str) -> Self {
        let prefix = prefix.trim_matches('/');
        let prefix = if prefix.is_empty() {
            String::new()
        } else {
            format!("{prefix}/")
        };
        Self { prefix, ..self }
    }

    /// The bucket holds an archive of `count` shards.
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
            pack_size: bytes,
            ..self
        }
    }

    /// Delete the format-3 objects once every destination is migrated: every page object
    /// and trend file. The manifests are replaced, not deleted.
    pub fn deleting(self) -> Self {
        Self {
            delete: true,
            ..self
        }
    }

    /// Migrate, resuming where an earlier run stopped. Blocks; call it outside any async
    /// runtime.
    pub fn run(&self) -> anyhow::Result<Migrated> {
        fs::create_dir_all(&self.state)
            .with_context(|| format!("creating {}", self.state.display()))?;
        let client = self.bucket.client()?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(8)
            .enable_all()
            .build()?;
        runtime.block_on(self.run_with(client))
    }

    async fn run_with(&self, client: Arc<dyn ObjectStore>) -> anyhow::Result<Migrated> {
        let pages_prefix = format!("{}pages/", self.prefix);
        let listed = self.listing(&*client, "pages", &pages_prefix).await?;
        let mut indexed = Vec::new();
        for key in &listed {
            let Some(path) = key
                .strip_prefix(&pages_prefix)
                .and_then(|key| key.strip_suffix("/index.json"))
            else {
                continue;
            };
            indexed.extend(parse_page(path));
        }
        let destinations = self.destinations(indexed);
        // Destinations are independent, and a single one waits on GET latency, so they run
        // at once.
        let runs = future::try_join_all(destinations.iter().map(|destination| {
            let client = &client;
            async move {
                let mut migrated = Migrated::default();
                self.migrate(client, destination, &mut migrated).await?;
                anyhow::Ok(migrated)
            }
        }))
        .await?;
        let mut migrated = runs.into_iter().fold(
            Migrated {
                destinations: destinations.len(),
                ..Migrated::default()
            },
            |sum, run| Migrated {
                pages: sum.pages + run.pages,
                segments: sum.segments + run.segments,
                bytes: sum.bytes + run.bytes,
                ..sum
            },
        );
        if !self.delete {
            return Ok(migrated);
        }
        let mut doomed = listed;
        for destination in &destinations {
            let trends = format!("{}trends/", destination.prefix);
            doomed.extend(
                self.listing(&*client, &name(&destination.prefix, "trends"), &trends)
                    .await?,
            );
        }
        let keys = stream::iter(doomed.into_iter().map(|key| Ok(Key::from(key)))).boxed();
        migrated.deleted = client
            .delete_stream(keys)
            .try_fold(0, |n, _| async move { Ok(n + 1) })
            .await?;
        Ok(migrated)
    }

    /// The destinations, shards first, and the pages each gets, in pack order.
    fn destinations(&self, mut pages: Vec<PageId>) -> Vec<Destination> {
        pages.sort_by_key(|&page| page_order(page));
        let Some(count) = self.shards else {
            return vec![Destination {
                prefix: self.prefix.clone(),
                pages,
                shards: None,
            }];
        };
        let mut destinations: Vec<Destination> = (0..count)
            .map(|k| Destination {
                prefix: format!("{}{SHARDS}/{k}/", self.prefix),
                pages: Vec::new(),
                shards: None,
            })
            .collect();
        let mut root = Destination {
            prefix: self.prefix.clone(),
            pages: Vec::new(),
            shards: Some(count),
        };
        for page in pages {
            if page.level > SHARD_LEVEL {
                root.pages.push(page);
                continue;
            }
            destinations[shard_of_page(page, count) as usize]
                .pages
                .push(page);
        }
        destinations.push(root);
        destinations
    }

    /// Every key under `prefix`, listed once and kept in the state directory as `name`.
    async fn listing(
        &self,
        client: &dyn ObjectStore,
        name: &str,
        prefix: &str,
    ) -> anyhow::Result<Vec<String>> {
        let path = self.state.join(format!("{name}.keys"));
        if let Ok(file) = fs::File::open(&path) {
            return BufReader::new(file)
                .lines()
                .collect::<Result<_, _>>()
                .context("reading the listing");
        }
        let objects: Vec<_> = client
            .list(Some(&Key::from(prefix)))
            .try_collect()
            .await
            .with_context(|| format!("listing {prefix}"))?;
        let keys: Vec<String> = objects
            .into_iter()
            .map(|object| object.location.to_string())
            .collect();
        let temp = path.with_extension("tmp");
        let mut out = std::io::BufWriter::new(fs::File::create(&temp)?);
        for key in &keys {
            writeln!(out, "{key}")?;
        }
        out.into_inner()
            .map_err(std::io::IntoInnerError::into_error)?
            .sync_all()?;
        fs::rename(&temp, &path)?;
        Ok(keys)
    }

    async fn migrate(
        &self,
        client: &Arc<dyn ObjectStore>,
        destination: &Destination,
        migrated: &mut Migrated,
    ) -> anyhow::Result<()> {
        let progress_path = self
            .state
            .join(format!("{}.json", name(&destination.prefix, "progress")));
        let mut progress: Progress = match fs::read(&progress_path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(_) => Progress::default(),
        };
        if progress.done {
            return Ok(());
        }
        let source = Remote::new(&**client, &self.prefix);
        let target = Remote::new(&**client, &destination.prefix);
        let local = self.bucket.directory().is_some();
        let mut out = Packer {
            writer: PackWriter::new(
                client.clone(),
                &destination.prefix,
                progress.packs.last().map_or(1, |pack| pack.pack + 1),
                self.pack_size,
                local,
            ),
            client: client.clone(),
            prefix: destination.prefix.clone(),
            written: Vec::new(),
            done: Vec::new(),
        };

        let mut chunks: BTreeMap<(u8, u32), (ChunkId, Vec<PageId>)> = BTreeMap::new();
        for &page in &destination.pages {
            let id = ChunkId::of(page);
            chunks
                .entry(id.order())
                .or_insert((id, Vec::new()))
                .1
                .push(page);
        }
        // The chunks left, the first resuming the pending one if the last run stopped in it.
        let mut pending = progress.pending.take();
        let mut remaining = Vec::new();
        for (id, pages) in chunks.into_values() {
            let key = id.key();
            if progress.chunks.contains_key(&key) {
                continue;
            }
            let chunk = match pending.take() {
                Some(pending) if pending.chunk == key => pending.pages,
                _ => Chunk::default(),
            };
            remaining.push((key, chunk, pages));
        }
        // One stream downloads every page left, its index then its segments, in pack order
        // and across chunk boundaries, so the next chunk downloads while this one packs.
        let todo: Vec<PageId> = remaining
            .iter()
            .flat_map(|(_, chunk, pages)| pages[chunk.pages.len()..].iter().copied())
            .collect();
        let mut downloads = stream::iter(todo)
            .map(|page| {
                let source = &source;
                async move {
                    let bytes = source
                        .get(&index_path(page))
                        .await?
                        .with_context(|| index_path(page))?;
                    let index: PageIndex = serde_json::from_slice(&bytes)
                        .with_context(|| format!("reading {}", index_path(page)))?;
                    let segments = future::try_join_all((0..index.segments.len()).map(|n| {
                        let key = segment_path(page, n);
                        async move {
                            source
                                .get(&key)
                                .await?
                                .with_context(|| format!("{key} is missing"))
                        }
                    }))
                    .await?;
                    anyhow::Ok((page, index, segments))
                }
            })
            .buffered(PARALLEL);
        // Chunks complete in the open pack, which the progress records once it is checked.
        let mut written = BTreeMap::new();
        for (key, mut chunk, pages) in remaining {
            // Send the open pack, if `len` more bytes don't fit, and save the progress.
            let checkpoint = async |out: &mut Packer,
                                    progress: &mut Progress,
                                    written: &mut BTreeMap<String, Location>,
                                    chunk: &Chunk,
                                    len: u64| {
                if out.writer.fits(len) {
                    return anyhow::Ok(0);
                }
                out.cut().await?;
                let done = std::mem::take(&mut out.done);
                let bytes = done.iter().map(|pack| pack.size).sum();
                progress.packs.extend(done);
                progress.chunks.append(written);
                progress.pending = Some(Pending {
                    chunk: key.clone(),
                    pages: chunk.clone(),
                });
                save(&progress_path, progress)?;
                Ok(bytes)
            };
            for _ in chunk.pages.len()..pages.len() {
                let (page, index, bytes) = downloads
                    .next()
                    .await
                    .expect("one download per page left")?;
                let len = bytes.iter().map(|b| b.len() as u64).sum();
                migrated.bytes +=
                    checkpoint(&mut out, &mut progress, &mut written, &chunk, len).await?;
                let mut packed = Vec::with_capacity(bytes.len());
                for ([start_ms, end_ms], bytes) in index.segments.into_iter().zip(bytes) {
                    packed.push(PackedSegment {
                        start_ms,
                        end_ms,
                        at: out.append(&bytes).await?,
                    });
                    migrated.segments += 1;
                }
                migrated.pages += 1;
                chunk.pages.push(ChunkPage {
                    x: page.x,
                    y: page.y,
                    segments: packed,
                });
            }
            let encoded = encode_chunk(&chunk)?;
            migrated.bytes += checkpoint(
                &mut out,
                &mut progress,
                &mut written,
                &chunk,
                encoded.len() as u64,
            )
            .await?;
            written.insert(key, out.append(&encoded).await?);
        }

        let trends_prefix = format!("{}trends/", destination.prefix);
        let listed = self
            .listing(
                &**client,
                &name(&destination.prefix, "trends"),
                &trends_prefix,
            )
            .await?;
        let files: BTreeSet<&str> = listed
            .iter()
            .filter_map(|key| key.strip_prefix(&trends_prefix))
            .collect();
        let mut period: Option<(String, TrendChunk)> = None;
        for path in files {
            let Some((grain, rest)) = path.split_once('/') else {
                continue;
            };
            let Some((name, file)) = rest.split_once('/') else {
                continue;
            };
            if !file.ends_with(".bin") {
                continue;
            }
            let key = format!("{grain}/{name}");
            if let Some((last, chunk)) = period.take_if(|(last, _)| *last != key) {
                written.insert(trend_key(&last), out.append(&encode_chunk(&chunk)?).await?);
            }
            let bytes = target
                .get(&format!("trends/{path}"))
                .await?
                .with_context(|| format!("{path} is missing"))?;
            let at = out.append(&bytes).await?;
            period
                .get_or_insert_with(|| (key, TrendChunk::default()))
                .1
                .files
                .insert(file.to_owned(), at);
        }
        if let Some((last, chunk)) = period {
            written.insert(trend_key(&last), out.append(&encode_chunk(&chunk)?).await?);
        }
        let trend_index = match target.get(INDEX).await? {
            Some(bytes) => Some(out.append(&bytes).await?),
            None => None,
        };
        let done = out.finish().await?;
        migrated.bytes += done.iter().map(|pack| pack.size).sum::<u64>();
        progress.packs.extend(done);
        progress.pending = None;

        let bytes = target
            .get(MANIFEST)
            .await?
            .with_context(|| format!("{}{MANIFEST} is missing", destination.prefix))?;
        let mut timelapse: Manifest =
            serde_json::from_slice(&bytes).context("reading the format-3 manifest")?;
        ensure!(
            timelapse.format == manifest::FORMAT,
            "{}{MANIFEST} is format {}, not {}",
            destination.prefix,
            timelapse.format,
            manifest::FORMAT
        );
        timelapse.format = pack::FORMAT;
        let mut chunks = progress.chunks.clone();
        let mut trends = BTreeMap::new();
        for (key, at) in written {
            match key.strip_prefix(TREND_KEY) {
                Some(period) => _ = trends.insert(period.to_owned(), at),
                None => _ = chunks.insert(key, at),
            }
        }
        let manifest = PackedManifest {
            timelapse,
            upload: progress.packs.last().map_or(1, |pack| pack.pack),
            shards: destination.shards,
            packs: progress.packs.clone(),
            retired: Vec::new(),
            chunks,
            trends,
            trend_index,
        };
        let attributes = match local {
            true => Attributes::new(),
            false => Attributes::from_iter([(Attribute::ContentType, "application/json")]),
        };
        let options = PutOptions {
            attributes,
            ..PutOptions::default()
        };
        client
            .put_opts(
                &target.key(MANIFEST),
                PutPayload::from(serde_json::to_vec(&manifest)?),
                options,
            )
            .await
            .with_context(|| format!("uploading {}{MANIFEST}", destination.prefix))?;
        progress.done = true;
        save(&progress_path, &progress)
    }
}

/// Trend chunks wait among the page chunks under this prefix until the manifest sorts them.
const TREND_KEY: &str = "trends:";

fn trend_key(period: &str) -> String {
    format!("{TREND_KEY}{period}")
}

/// Packs being written, each checked once sent against the checksum of everything in it.
struct Packer {
    writer: PackWriter,
    client: Arc<dyn ObjectStore>,
    prefix: String,
    /// What the open pack holds.
    written: Vec<(Location, String)>,
    /// The packs sent and checked, until taken.
    done: Vec<Pack>,
}

impl Packer {
    async fn append(&mut self, bytes: &[u8]) -> anyhow::Result<Location> {
        if !self.writer.fits(bytes.len() as u64) {
            self.cut().await?;
        }
        let at = self.writer.append(bytes).await?;
        self.written.push((at, checksum(bytes)));
        Ok(at)
    }

    /// Send the open pack, unless it is empty, then read it back whole and check every byte.
    async fn cut(&mut self) -> anyhow::Result<()> {
        let Some(pack) = self.writer.cut().await? else {
            return Ok(());
        };
        self.writer.flush().await?;
        let mut sources = Sources::new(self.client.clone(), &self.prefix, [pack.pack]);
        for (at, expected) in self.written.drain(..) {
            let bytes = sources.read(at).await?;
            ensure!(
                checksum(&bytes) == expected,
                "{}{} differs at {at:?}",
                self.prefix,
                pack_key(pack.pack),
            );
        }
        self.done.push(pack);
        Ok(())
    }

    /// Send and check the open pack, and return every pack done.
    async fn finish(mut self) -> anyhow::Result<Vec<Pack>> {
        self.cut().await?;
        Ok(self.done)
    }
}

fn save(path: &Path, progress: &Progress) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec(progress)?)?;
    fs::File::open(&temp)?.sync_all()?;
    fs::rename(&temp, path).with_context(|| format!("writing {}", path.display()))
}

/// A file name in the state directory for `kind` of the destination at `prefix`.
fn name(prefix: &str, kind: &str) -> String {
    let destination = prefix.trim_end_matches('/').replace('/', "-");
    if destination.is_empty() {
        kind.to_owned()
    } else {
        format!("{destination}.{kind}")
    }
}

/// The page a key's `<level>/<y>/<x>` names.
fn parse_page(path: &str) -> Option<PageId> {
    let mut parts = path.split('/').map(str::parse::<u16>);
    let (Some(Ok(level)), Some(Ok(y)), Some(Ok(x)), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    Some(PageId::new(u8::try_from(level).ok()?, x, y))
}
