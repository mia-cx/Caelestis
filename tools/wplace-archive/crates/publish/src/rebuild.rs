//! Building the archive once from the layout before it, where each shard uploaded a
//! destination of its own, `shards/<k>/`, and a merge built the levels above the shards from
//! those uploads into the bucket's root.
//!
//! What it keeps is each shard's level 0, the lossless record of every capture: the closed
//! segments only its old destination holds, the open ones its directory. Everything above is
//! built again, since the old levels counted each tile only from its first capture (often
//! hours after the start), and the merged top levels fell out of step with the shards:
//!
//! 1. Each shard's levels 1 to [`SHARD_LEVEL`], from its level 0, one unit (a level-6 page,
//!    exactly one level-0 index chunk) at a time: the unit's closed level-0 segments are read
//!    from the old destination by byte range, its old pages above level 0 deleted, and its new
//!    ones built in one pass, each tile's first capture counting from the shard's start
//!    ([`Cursor::new`]). Each unit is installed with a note of how far the shard has got, so
//!    a rebuild cut short carries on after the last unit it finished.
//! 2. The levels above, the manifest and the trends, as every publish builds them.
//! 3. The first upload of the one destination into the bucket's root. It numbers its packs on
//!    from the old root's manifest, so nothing it writes lands on an old object, and copies each
//!    closed level-0 segment from the old destination into its packs. Its manifest replaces the
//!    old root's, which switches readers over at once. A failed upload is retried from the
//!    same numbers, writing over the packs no manifest named.
//!
//! The old objects stay until someone deletes them: everything under `shards/`, and the root
//! packs the old manifest named, numbered up to [`Rebuilt::replaced`].
//!
//! A rebuild only starts over the layout before: a root manifest naming no shard count is one
//! archive already, and a rebuild that hasn't begun refuses it.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, ensure};
use bytes::Bytes;
use futures::{StreamExt, TryStreamExt, stream};
use object_store::ObjectStore;
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{MANIFEST, Manifest, PageIndex, index_path, segment_path};
use wpa_codec::pack::{Chunk, ChunkId, PackedManifest, PackedSegment};
use wpa_encode::{Batch, Pyramid, read_json};
use wpa_pyramid::{PageId, SHARD_LEVEL, shard_of_page, unit_index};

use crate::remote::Remote;
use crate::top::{self, Cursor, Positions, Source};
use crate::{Publisher, Sent, Shard};

/// In the publisher's directory, how far the rebuild has got.
const PROGRESS: &str = ".rebuild.json";
/// In a shard's directory, the last unit whose pages above level 0 were rebuilt.
const SHARD_PROGRESS: &str = ".rebuild-shard.json";
/// Segments read from the old destinations at once.
const PARALLEL: usize = 32;

/// What a rebuild did.
#[derive(Clone, Copy, Debug, Default)]
pub struct Rebuilt {
    /// Units whose pages above level 0 were rebuilt by this run.
    pub units: usize,
    /// Closed level-0 segments read from the old destinations to rebuild them, and their bytes.
    pub segments: usize,
    pub bytes: u64,
    /// The old root manifest's number: the root packs it named are numbered up to it.
    pub replaced: u64,
    /// The first upload of the archive.
    pub sent: Sent,
}

#[derive(Default, Serialize, Deserialize)]
struct Progress {
    /// The old root manifest's number, read before the first upload replaced it.
    replaced: Option<u64>,
    /// The first upload is up.
    done: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct ShardProgress {
    /// The last unit finished, by its Morton index.
    through: Option<u32>,
}

impl Publisher {
    /// Build the archive from the layout before it, once: see the module docs. Returns `None`
    /// if it was built already, and an error, before changing anything, if the destination is
    /// one archive already. Every shard must have encoded. Blocks until done; call it outside
    /// any async runtime, before the shards encode again.
    pub fn rebuild(&self) -> anyhow::Result<Option<Rebuilt>> {
        let dir = &self.uploader.dir;
        fs::create_dir_all(dir)?;
        let mut progress = read_json::<Progress>(&dir.join(PROGRESS))?.unwrap_or_default();
        if progress.done {
            return Ok(None);
        }
        let client = self.uploader.client()?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()?;
        let prefix = self.uploader.destination();
        if progress.replaced.is_none() {
            runtime.block_on(refuse_one_archive(&Remote::new(&*client, &prefix)))?;
        }
        let mut old = runtime.block_on(OldShards::open(client.clone(), &prefix, self.shards.len()))?;
        let mut report = Rebuilt::default();
        for (k, shard) in self.shards.iter().enumerate() {
            let manifest = read_json::<Manifest>(&shard.dir.join(MANIFEST))?
                .with_context(|| format!("shard {k} has never encoded"))?;
            rebuild_shard(&runtime, &mut old, shard, manifest.start_ms, &mut report)
                .with_context(|| format!("rebuilding shard {k}"))?;
            // Fills the hourly periods from the hourly counts the store keeps.
            wpa_activity::roll_up_trends(&shard.store, &shard.dir)
                .with_context(|| format!("rolling up shard {k}'s trends"))?;
        }
        let replaced = match progress.replaced {
            Some(replaced) => replaced,
            None => {
                let root = runtime.block_on(Remote::new(&*client, &prefix).manifest())?;
                let replaced = root.map_or(0, |manifest| manifest.upload);
                progress.replaced = Some(replaced);
                write_json(&dir.join(PROGRESS), &progress)?;
                replaced
            }
        };
        drop(runtime);

        let _locks = self.lock_shards()?;
        self.assemble()
            .context("assembling the archive")?
            .context("a shard has yet to encode")?;
        report.sent = self.uploader.clone().replacing().adopting().upload()?;
        report.replaced = replaced;
        progress.done = true;
        write_json(&dir.join(PROGRESS), &progress)?;
        Ok(Some(report))
    }
}

/// Refuse to start a rebuild over a destination that is one archive already: its manifest
/// names no shard count, as only the layout before wrote one. A rebuild then would replace
/// its levels above 0 and read old shard destinations that no longer hold its history; it
/// happens when the encoder's directory, which notes a finished rebuild, is lost while the
/// config still asks for one.
async fn refuse_one_archive(remote: &Remote<'_>) -> anyhow::Result<()> {
    let Some(bytes) = remote.get(MANIFEST).await? else {
        return Ok(());
    };
    let manifest: serde_json::Value =
        serde_json::from_slice(&bytes).with_context(|| format!("reading {}", remote.key(MANIFEST)))?;
    ensure!(
        manifest.get("shards").is_some(),
        "{} is one archive already, with no shards to rebuild from; set rebuild = false",
        remote.key(MANIFEST)
    );
    Ok(())
}

/// Rebuild `shard`'s pages above level 0 from its level 0, unit by unit, after the last unit
/// an earlier run finished. Each level-0 page's first capture counts from `first_ms`.
fn rebuild_shard(
    runtime: &tokio::runtime::Runtime,
    old: &mut OldShards,
    shard: &Shard,
    first_ms: u64,
    report: &mut Rebuilt,
) -> anyhow::Result<()> {
    let progress = read_json::<ShardProgress>(&shard.dir.join(SHARD_PROGRESS))?;
    let through = progress.and_then(|progress| progress.through);
    let mut units: BTreeMap<u32, Vec<PageId>> = BTreeMap::new();
    for page in top::level_pages(&shard.dir, 0)? {
        let unit = unit_index(page.ancestor(SHARD_LEVEL));
        if through.is_none_or(|through| unit > through) {
            units.entry(unit).or_default().push(page);
        }
    }
    for (unit, pages) in units {
        let cursors = runtime.block_on(unit_history(old, &shard.dir, &pages, first_ms, report))?;
        let unit_page = pages[0].ancestor(SHARD_LEVEL);
        delete_mips(&shard.dir, unit_page)?;
        let batch = Batch::open(&shard.dir)?;
        let pyramid = Pyramid::new(batch, 1..=SHARD_LEVEL, false);
        top::replay(&pyramid, cursors, &mut Positions::new())?;
        let (batch, _) = pyramid.close()?;
        let progress = ShardProgress {
            through: Some(unit),
        };
        batch.stage(SHARD_PROGRESS.into(), &serde_json::to_vec(&progress)?)?;
        batch.publish()?;
        report.units += 1;
    }
    Ok(())
}

/// The whole history of each level-0 page in `pages`, from `dir` where it still holds a
/// segment and from the old destination where it doesn't.
async fn unit_history(
    old: &mut OldShards,
    dir: &Path,
    pages: &[PageId],
    first_ms: u64,
    report: &mut Rebuilt,
) -> anyhow::Result<Vec<Cursor>> {
    let mut wanted = Vec::new();
    let mut listed = Vec::with_capacity(pages.len());
    for &page in pages {
        let index = read_json::<PageIndex>(&dir.join(index_path(page)))?.unwrap_or_default();
        let mut sources = Vec::with_capacity(index.segments.len());
        for (n, &[start_ms, _]) in index.segments.iter().enumerate() {
            let path = dir.join(segment_path(page, n));
            match path.exists() {
                true => sources.push(Some(Source::File(path))),
                false => {
                    wanted.push((listed.len(), n, old.segment(page, n, start_ms).await?));
                    sources.push(None);
                }
            }
        }
        listed.push((page, sources));
    }
    let old = &*old;
    let fetched: Vec<Bytes> = stream::iter(wanted.iter().map(|(.., at)| old.read(at)))
        .buffered(PARALLEL)
        .try_collect()
        .await?;
    for ((page, n, _), bytes) in wanted.iter().zip(fetched) {
        report.segments += 1;
        report.bytes += bytes.len() as u64;
        listed[*page].1[*n] = Some(Source::Bytes(bytes.to_vec()));
    }
    Ok(listed
        .into_iter()
        .map(|(page, sources)| {
            let segments = sources
                .into_iter()
                .enumerate()
                .map(|(n, source)| (n, source.expect("every segment found")))
                .collect();
            Cursor::new(page, segments, first_ms)
        })
        .collect())
}

/// Delete every page above level 0 under `unit` in `dir`.
fn delete_mips(dir: &Path, unit: PageId) -> anyhow::Result<()> {
    for level in 1..=SHARD_LEVEL {
        let shift = SHARD_LEVEL - level;
        for y in unit.y << shift..(unit.y + 1) << shift {
            for x in unit.x << shift..(unit.x + 1) << shift {
                let page = dir.join("pages").join(PageId::new(level, x, y).path());
                match fs::remove_dir_all(&page) {
                    Err(error) if error.kind() != io::ErrorKind::NotFound => {
                        return Err(error).with_context(|| format!("deleting {}", page.display()));
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(())
}

fn write_json(path: &Path, value: &impl Serialize) -> anyhow::Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec(value)?)
        .with_context(|| format!("writing {}", temp.display()))?;
    fs::rename(&temp, path).with_context(|| format!("writing {}", path.display()))
}

/// The shard destinations of the layout an archive replaces, `<prefix>shards/<k>/`, read for
/// the segments the shards' directories no longer hold.
pub(crate) struct OldShards {
    client: Arc<dyn ObjectStore>,
    prefix: String,
    /// Each shard's manifest; `None` for a shard that never uploaded.
    manifests: Vec<Option<PackedManifest>>,
    /// The chunk last read from each shard, with its pages' segments.
    chunks: HashMap<u32, (ChunkId, ChunkSegments)>,
}

/// Each page's segments in a chunk, by the page's `(x, y)`.
type ChunkSegments = HashMap<(u16, u16), Vec<PackedSegment>>;

/// Where a segment is in an old shard destination.
#[derive(Clone, Debug)]
pub(crate) struct OldSegment {
    shard: u32,
    at: PackedSegment,
}

impl OldShards {
    /// The `count` old shard destinations under `prefix`, reading each one's manifest.
    pub async fn open(client: Arc<dyn ObjectStore>, prefix: &str, count: usize) -> anyhow::Result<Self> {
        let mut manifests = Vec::with_capacity(count);
        for k in 0..count {
            let destination = format!("{prefix}shards/{k}/");
            manifests.push(Remote::new(&*client, &destination).manifest().await?);
        }
        Ok(Self {
            client,
            prefix: prefix.to_owned(),
            manifests,
            chunks: HashMap::new(),
        })
    }

    fn remote(&self, shard: u32) -> Remote<'_> {
        Remote::new(&*self.client, &format!("{}shards/{shard}/", self.prefix))
    }

    /// Where segment `n` of `page`, which starts at `start_ms`, is in its shard's old
    /// destination. Reads the page's chunk unless it is the last one read from that shard.
    pub async fn segment(&mut self, page: PageId, n: usize, start_ms: u64) -> anyhow::Result<OldSegment> {
        ensure!(page.level <= SHARD_LEVEL, "{page:?} was never in a shard's destination");
        let shard = shard_of_page(page, self.manifests.len() as u32);
        let id = ChunkId::of(page);
        if self.chunks.get(&shard).is_none_or(|(cached, _)| *cached != id) {
            let manifest = self.manifests[shard as usize]
                .as_ref()
                .with_context(|| format!("shard {shard} has no old destination"))?;
            let pages = match manifest.chunk(page) {
                Some(at) => self.remote(shard).chunk::<Chunk>(at).await?.pages,
                None => Vec::new(),
            };
            let pages = pages.into_iter().map(|p| ((p.x, p.y), p.segments)).collect();
            self.chunks.insert(shard, (id, pages));
        }
        let (_, pages) = &self.chunks[&shard];
        let segment = pages
            .get(&(page.x, page.y))
            .and_then(|segments| segments.get(n))
            .with_context(|| {
                format!("{} is neither in shard {shard}'s directory nor its old destination", segment_path(page, n))
            })?;
        ensure!(
            segment.start_ms == start_ms,
            "{} starts at {start_ms} in shard {shard}'s directory but at {} in its old destination",
            segment_path(page, n),
            segment.start_ms
        );
        Ok(OldSegment {
            shard,
            at: segment.clone(),
        })
    }

    /// The bytes of `segment`.
    pub async fn read(&self, segment: &OldSegment) -> anyhow::Result<Bytes> {
        Ok(self.remote(segment.shard).segment(&segment.at).await?.into())
    }
}
