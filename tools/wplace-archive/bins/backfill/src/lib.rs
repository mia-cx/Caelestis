//! **wpa-backfill**: a timelapse of the canvas from before the archive started, built from
//! [Wplace Daily Archives](https://wplace.eralyon.net), the near-daily snapshots Hugi-R
//! collects ([`eralyon`] reads them).
//!
//! [`convert`] reads the archive one week's file at a time, oldest first, and feeds each
//! tile's snapshots straight into the encoder's own [`Pyramid`] as level-0 states, dated at
//! their snapshot hour. A snapshot equal to the one before adds no event. Each week is
//! checkpointed by region, then uploaded as a whole under a folder of the bucket
//! ([`Uploader::under`]), and the segments uploaded are deleted but each page's last, which
//! the next week resumes. Memory holds a few pages per thread and the week's tile list;
//! disk holds each page's last segment, as a live shard's hot volume does, whatever the
//! archive's length.
//!
//! Each region commits its pages and progress together. Until the week's upper levels
//! and manifest commit, the local tree is mixed and must never be uploaded or pruned.

pub mod alliances;
pub mod eralyon;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, Provenance, TileBounds};
use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_encode::{Batch, PALETTE, Pyramid, read_json};
use wpa_publish::{Sent, Uploader, build_above_regions};
use wpa_pyramid::{PageId, SHARD_LEVEL, TOP};

use crate::eralyon::{Week, hour_ms, replay};

/// How far the conversion has got, in the work directory.
const STATE: &str = ".backfill.json";
/// Activity is counted per hour, the snapshots' own resolution.
const BUCKET_MS: u64 = 3_600_000;

/// The credit every Eralyon timelapse carries.
pub fn provenance() -> Provenance {
    Provenance {
        name: "Wplace Daily Archives".to_owned(),
        url: "https://wplace.eralyon.net".to_owned(),
        maintainer: "Hugi-R".to_owned(),
        maintainer_url: "https://github.com/Hugi-R/wplace-daily-archives".to_owned(),
        note: "Near-daily snapshots of the Wplace canvas from August 2025.".to_owned(),
    }
}

#[derive(Default, Serialize, Deserialize)]
struct State {
    /// The last snapshot hour of the last week installed.
    through: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending: Option<Progress>,
}

/// The last complete region in a partially installed week. Older checkpoints have only
/// `through`. The week's tiles and bounds are cheap to read again, its activity isn't.
#[derive(Serialize, Deserialize)]
struct Progress {
    first: u32,
    last: u32,
    source_hash: String,
    region: u32,
    pages: usize,
    counts: Vec<u64>,
    end_ms: u64,
}

/// One week converted.
#[derive(Clone, Debug)]
pub struct WeekReport {
    pub path: PathBuf,
    pub snapshots: usize,
    pub tiles: usize,
    pub pages: usize,
    pub sent: Sent,
    pub pruned: usize,
}

/// Convert every week in `archive` not yet converted into the timelapse in `work`, and
/// upload each through `uploader` as it is done, reusing earlier packs in place.
/// `done` hears of each week finished.
pub fn convert(
    archive: &Path,
    work: &Path,
    uploader: &Uploader,
    mut done: impl FnMut(&WeekReport),
) -> anyhow::Result<()> {
    let weeks = weeks(archive)?;
    let uploader = uploader.clone().reuse_packs();
    // Finish any interrupted install before deciding whether the local tree is publishable.
    let mut batch = Batch::open_and_reclaim(work)?;
    let mut state = read_json::<State>(&work.join(STATE))?.unwrap_or_default();
    if state.pending.is_none() {
        // Finish an interrupted upload, or check a fresh destination before encoding.
        let installed = work.join(MANIFEST).exists();
        if installed || !weeks.is_empty() {
            uploader.upload()?;
        }
        if installed {
            uploader.prune_segments()?;
        }
    }
    for path in weeks {
        let week = Week::open(&path)?;
        let through = state.through;
        if week.last() <= through {
            continue;
        }
        ensure!(
            week.first() > through,
            "{} overlaps the weeks already converted, which run to hour {through}",
            path.display()
        );
        let (next, tiles, pages) = encode_week(&week, batch, &mut state)?;
        batch = next;
        let sent = uploader.upload()?;
        let pruned = uploader.prune_segments()?;
        done(&WeekReport {
            path,
            snapshots: week.versions.len(),
            tiles,
            pages,
            sent,
            pruned,
        });
    }
    ensure!(
        state.pending.is_none(),
        "the partially encoded week is missing or unreadable"
    );
    Ok(())
}

/// The archive's readable week files, oldest first: `<dir>/<name>/<name>.db` as Eralyon lays
/// them out, or `<dir>/<name>.db`. Weeks are ordered by the start hour in their name
/// (`w<NN>_<hours>`), and the list stops before the first one that doesn't open: a week
/// still downloading is preallocated full of zeros. Stopping there, rather than skipping
/// it, keeps the timelapse free of gaps; a later run continues from it once it's whole.
fn weeks(archive: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(archive).with_context(|| format!("listing {}", archive.display()))? {
        let path = entry?.path();
        let file = match path.is_dir() {
            true => path
                .join(path.file_name().expect("a listed entry has a name"))
                .with_extension("db"),
            false => path,
        };
        if file.extension().is_some_and(|extension| extension == "db") && file.is_file() {
            found.push((start_hour(&file)?, file));
        }
    }
    found.sort();
    let mut readable = Vec::new();
    for (_, file) in found {
        if let Err(error) = Week::open(&file) {
            eprintln!(
                "stopping before {}, which doesn't open yet: {error:#}",
                file.display()
            );
            break;
        }
        readable.push(file);
    }
    Ok(readable)
}

/// The start hour in a week file's name, `w<NN>_<hours>.db`.
fn start_hour(file: &Path) -> anyhow::Result<u32> {
    let stem = file
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default();
    stem.split_once('_')
        .and_then(|(_, hours)| hours.parse().ok())
        .with_context(|| format!("{} isn't named w<NN>_<hours>.db", file.display()))
}

/// Checkpoint four independent level-6 subtrees (128 × 128 tiles) at a time. Morton
/// order puts every tile of a region together, including on a resumed run.
fn region(page: &PageId) -> u32 {
    page.ancestor(SHARD_LEVEL + 1).morton()
}

/// Bind each compressed history to its tile, independent of other regions' contents.
fn tile_hash(page: PageId, history: &[u8]) -> [u8; 32] {
    *blake3::Hasher::new()
        .update(&page.morton().to_le_bytes())
        .update(history)
        .finalize()
        .as_bytes()
}

/// Install the week, then commit its upper levels, completion marker and manifest together.
fn encode_week<'a>(
    week: &Week,
    mut batch: Batch<'a>,
    state: &mut State,
) -> anyhow::Result<(Batch<'a>, usize, usize)> {
    let work = batch.root();
    let previous = read_json::<Manifest>(&work.join(MANIFEST))?;
    let append = previous.is_some();
    let mut manifest = previous.unwrap_or_else(|| empty_manifest(hour_ms(week.first())));
    ensure!(
        manifest.format == FORMAT && manifest.palette == PALETTE,
        "{} holds another format or palette; delete it and convert again",
        work.display()
    );

    let mut tiles: Vec<_> = week.tiles()?.into_iter().map(PageId::of_tile).collect();
    tiles.sort_by_key(|page| page.morton());
    for page in &tiles {
        let bounds = &mut manifest.tiles;
        bounds.x = [bounds.x[0].min(page.x), bounds.x[1].max(page.x)];
        bounds.y = [bounds.y[0].min(page.y), bounds.y[1].max(page.y)];
    }

    let mut pages = 0;
    let mut skip = 0;
    // Only installed regions must match. A download can finish an unreadable
    // region between attempts without invalidating the work already on disk.
    let mut source = blake3::Hasher::new();
    if let Some(progress) = state.pending.take() {
        ensure!(
            (week.first(), week.last()) == (progress.first, progress.last),
            "expected to resume snapshot hours {}–{}, found {}",
            progress.first,
            progress.last,
            week.path.display()
        );
        skip = tiles.partition_point(|tile| region(tile) <= progress.region);
        for &page in &tiles[..skip] {
            let history = week.history(TileId::new(page.x, page.y))?;
            source.update(&tile_hash(page, &history));
        }
        ensure!(
            progress.source_hash == source.finalize().to_hex().as_str(),
            "checkpoint hash mismatch for completed regions of {}. Resume with the binary that wrote the checkpoint and the original weekly database.",
            week.path.display()
        );
        pages = progress.pages;
        manifest.activity.counts = progress.counts;
        manifest.end_ms = progress.end_ms;
    }
    let start_ms = manifest.start_ms;
    let bucket = |at_ms: u64| (at_ms.saturating_sub(start_ms) / BUCKET_MS) as usize;
    let mut counts: Vec<AtomicU64> = manifest
        .activity
        .counts
        .iter()
        .map(|&count| AtomicU64::new(count))
        .collect();
    counts.resize_with(
        counts.len().max(bucket(hour_ms(week.last())) + 1),
        AtomicU64::default,
    );
    let latest = AtomicU64::new(manifest.end_ms.max(hour_ms(week.last())));

    let total = tiles.len();
    let mut completed = skip;
    for group in tiles[skip..].chunk_by(|a, b| region(a) == region(b)) {
        let pyramid = Pyramid::new(batch, 0..=SHARD_LEVEL, append);
        encode_region(&pyramid, week, group, &counts, &latest, bucket, &mut source)?;
        let (staged, written) = pyramid.close()?;
        pages += written.pages;
        state.pending = Some(Progress {
            first: week.first(),
            last: week.last(),
            source_hash: source.finalize().to_hex().to_string(),
            region: region(&group[0]),
            pages,
            counts: counts.iter().map(|n| n.load(Ordering::Relaxed)).collect(),
            end_ms: latest.load(Ordering::Relaxed),
        });
        staged.stage(STATE.into(), &serde_json::to_vec(state)?)?;
        batch = staged.checkpoint()?;
        completed += group.len();
        eprintln!(
            "{}: checkpointed {completed}/{total} tiles",
            week.path.display()
        );
    }

    manifest.end_ms = latest.into_inner();
    manifest.activity.counts = counts.into_iter().map(AtomicU64::into_inner).collect();
    let pyramid = Pyramid::new(batch, SHARD_LEVEL + 1..=TOP, append);
    build_above_regions(&pyramid, hour_ms(week.first()), manifest.end_ms)?;
    let (batch, written) = pyramid.close()?;
    state.through = week.last();
    state.pending = None;
    batch.stage(STATE.into(), &serde_json::to_vec(state)?)?;
    batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    Ok((batch.checkpoint()?, tiles.len(), pages + written.pages))
}

fn encode_region(
    pyramid: &Pyramid<'_>,
    week: &Week,
    tiles: &[PageId],
    counts: &[AtomicU64],
    latest: &AtomicU64,
    bucket: impl Fn(u64) -> usize + Sync,
    source: &mut blake3::Hasher,
) -> anyhow::Result<()> {
    // Workers finish out of order. Keep just this region's digests in Morton order.
    let mut inputs: Vec<_> = tiles.iter().map(|&page| (page, [0; 32])).collect();
    pyramid.build(
        &mut inputs,
        |(page, _)| *page,
        |pyramid, id, items| {
            // Preserve the SQLite index's (x, y) order for simultaneous changes
            // without renumbering existing tiles when a missing tile arrives.
            let seq = u32::from(id.x) * u32::from(CANVAS_TILES) + u32::from(id.y);
            let mut leaf = pyramid.leaf(id)?;
            let history = week.history(TileId::new(id.x, id.y))?;
            items[0].1 = tile_hash(id, &history);
            replay(&history, |hour, pixels| {
                let at_ms = hour_ms(hour);
                let first = leaf.state().is_none();
                let differ = leaf.push(pyramid, at_ms, seq, pixels)?;
                if !first {
                    counts[bucket(at_ms).min(counts.len() - 1)]
                        .fetch_add(differ, Ordering::Relaxed);
                }
                latest.fetch_max(at_ms, Ordering::Relaxed);
                Ok(())
            })
            .with_context(|| {
                format!(
                    "replaying tile {},{} of {}",
                    id.x,
                    id.y,
                    week.path.display()
                )
            })?;
            leaf.finish(pyramid)
        },
    )?;
    for (_, hash) in inputs {
        source.update(&hash);
    }
    Ok(())
}

/// A timelapse starting at `start_ms` with nothing in it yet, credited to Eralyon. Its tile
/// bounds are empty (`x` runs from the last column to the first) until a week adds tiles.
fn empty_manifest(start_ms: u64) -> Manifest {
    Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms,
        end_ms: start_ms,
        tiles: TileBounds {
            x: [u16::MAX, 0],
            y: [u16::MAX, 0],
        },
        activity: Activity {
            bucket_ms: BUCKET_MS,
            counts: Vec::new(),
        },
        unwatched: Vec::new(),
        journal_offset: 0,
        source: Some(provenance().into()),
    }
}
