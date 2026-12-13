//! **wpa-backfill**: a timelapse of the canvas from before the archive started, built from
//! [Wplace Daily Archives](https://wplace.eralyon.net), the near-daily snapshots Hugi-R
//! collects ([`eralyon`] reads them).
//!
//! [`convert`] reads the archive one week's file at a time, oldest first, and feeds each
//! tile's snapshots straight into the encoder's own [`Pyramid`] as level-0 states, dated at
//! their snapshot hour. A snapshot equal to the one before adds no event. Each week is
//! installed together, manifest last, then uploaded under a folder of the bucket
//! ([`Uploader::under`]), and the segments uploaded are deleted but each page's last, which
//! the next week resumes. Memory holds a few pages per thread and the week's tile list;
//! disk holds each page's last segment, as a live shard's hot volume does, whatever the
//! archive's length.
//!
//! A run resumes after the last week it finished: the work directory's `.backfill.json`
//! names it, installed with that week's pages, so a week cut short is encoded again from
//! the pages as the week before left them. A week killed while installing is finished
//! installing first, before the run reads its progress or uploads.

pub mod eralyon;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use wpa_codec::manifest::{Activity, FORMAT, MANIFEST, Manifest, Provenance, TileBounds};
use wpa_encode::{Batch, PALETTE, Pyramid, read_json};
use wpa_publish::{Sent, Uploader};
use wpa_pyramid::{PageId, TOP};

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
/// upload each through `uploader` as it is done. `done` hears of each week finished.
pub fn convert(
    archive: &Path,
    work: &Path,
    uploader: &Uploader,
    mut done: impl FnMut(&WeekReport),
) -> anyhow::Result<()> {
    let weeks = weeks(archive)?;
    // Finish installing a week a kill cut short, so its progress and manifest agree before
    // anything reads or uploads them.
    drop(Batch::open(work)?);
    if work.join(MANIFEST).exists() {
        // Finish what an earlier run installed but didn't upload.
        uploader.upload()?;
        uploader.prune_segments()?;
    }
    for path in weeks {
        let week = Week::open(&path)?;
        let through = read_json::<State>(&work.join(STATE))?
            .unwrap_or_default()
            .through;
        if week.last() <= through {
            continue;
        }
        ensure!(
            week.first() > through,
            "{} overlaps the weeks already converted, which run to hour {through}",
            path.display()
        );
        let (tiles, pages) = encode_week(&week, work)?;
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

/// Encode `week` onto the timelapse in `work` and install it, with the state naming it
/// done. Returns the tiles read and the pages whose history changed.
fn encode_week(week: &Week, work: &Path) -> anyhow::Result<(usize, usize)> {
    let batch = Batch::open(work)?;
    let previous = read_json::<Manifest>(&work.join(MANIFEST))?;
    let append = previous.is_some();
    let mut manifest = previous.unwrap_or_else(|| empty_manifest(hour_ms(week.first())));
    ensure!(
        manifest.format == FORMAT && manifest.palette == PALETTE,
        "{} holds another format or palette; delete it and convert again",
        work.display()
    );

    let mut tiles: Vec<(PageId, u32)> = week
        .tiles()?
        .into_iter()
        .map(PageId::of_tile)
        .zip(0..)
        .collect();
    tiles.sort_by_key(|(page, _)| page.morton());
    for (page, _) in &tiles {
        let bounds = &mut manifest.tiles;
        bounds.x = [bounds.x[0].min(page.x), bounds.x[1].max(page.x)];
        bounds.y = [bounds.y[0].min(page.y), bounds.y[1].max(page.y)];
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

    let pyramid = Pyramid::new(batch, 0..=TOP, append);
    pyramid.build(
        &mut tiles,
        |(page, _)| *page,
        |pyramid, id, items| {
            let seq = items[0].1;
            let mut leaf = pyramid.leaf(id)?;
            let history = week.history(wpa_contracts::TileId::new(id.x, id.y))?;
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
    let (batch, written) = pyramid.close()?;

    manifest.end_ms = latest.into_inner();
    manifest.activity.counts = counts.into_iter().map(AtomicU64::into_inner).collect();
    batch.stage(
        STATE.into(),
        &serde_json::to_vec(&State {
            through: week.last(),
        })?,
    )?;
    batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    batch.publish()?;
    Ok((tiles.len(), written.pages))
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
        source: Some(provenance()),
    }
}
