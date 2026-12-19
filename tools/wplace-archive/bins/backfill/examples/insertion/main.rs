//! Offline historical insertion trial. See docs/research/history-insertion.md.
//! Accepts only normalized local samples and creates a fresh file-backed bucket.
mod resolve;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context, Result, ensure};
use resolve::{Decision, Observation, resolve};
use wpa_codec::Decoder;
use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_contracts::CANVAS_TILES;
use wpa_encode::{Batch, PALETTE, Pyramid};
use wpa_publish::{Bucket, FILE_SCHEME, Remote, Uploader, unpack};
use wpa_pyramid::{PAGE_SAMPLES, TOP};

const HOUR: u64 = 3_600_000;

fn read_state(dir: &Path, hash: &str) -> Result<Vec<u8>> {
    let bytes = fs::read(dir.join(hash)).with_context(|| format!("reading {hash}"))?;
    let pixels = zstd::bulk::decompress(&bytes, PAGE_SAMPLES)?;
    ensure!(
        pixels.len() == PAGE_SAMPLES && pixels.iter().all(|&p| usize::from(p) < PALETTE.len()),
        "invalid native pixels"
    );
    ensure!(
        blake3::hash(&pixels).to_hex().as_str() == hash,
        "state hash mismatch"
    );
    Ok(pixels)
}

fn encode(dir: &Path, states: &Path, rows: &mut [&Observation], end_ms: u64) -> Result<()> {
    let start_ms = rows
        .iter()
        .map(|r| r.time())
        .min()
        .context("no accepted observations")?;
    let bucket = |t| ((t - start_ms) / HOUR) as usize;
    let counts: Vec<_> = (0..=bucket(end_ms)).map(|_| AtomicU64::new(0)).collect();
    let mut tiles = TileBounds {
        x: [u16::MAX, 0],
        y: [u16::MAX, 0],
    };
    for r in rows.iter() {
        for (bounds, v) in [(&mut tiles.x, r.x), (&mut tiles.y, r.y)] {
            bounds[0] = bounds[0].min(v);
            bounds[1] = bounds[1].max(v);
        }
    }

    let pyramid = Pyramid::new(Batch::open(dir)?, 0..=TOP, false);
    pyramid.build(
        rows,
        |r| r.page(),
        |p, id, items| {
            let seq = u32::from(id.x) * u32::from(CANVAS_TILES) + u32::from(id.y);
            let mut leaf = p.leaf(id)?;
            for r in items {
                let pixels = read_state(states, &r.state)?;
                let first = leaf.state().is_none();
                let changed = leaf.push(p, r.time(), seq, &pixels)?;
                if !first {
                    counts[bucket(r.time())].fetch_add(changed, Ordering::Relaxed);
                }
            }
            leaf.finish(p)
        },
    )?;
    let (batch, written) = pyramid.close()?;
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms,
        end_ms,
        tiles,
        activity: Activity {
            bucket_ms: HOUR,
            counts: counts.into_iter().map(AtomicU64::into_inner).collect(),
        },
        unwatched: Vec::new(),
        journal_offset: 0,
        // The format has one source slot. The trial keeps per-observation credits in the audit.
        source: None,
    };
    batch.stage(MANIFEST.into(), &serde_json::to_vec(&manifest)?)?;
    batch.checkpoint()?;
    println!(
        "{} observations, {} pages, {} segments",
        rows.len(),
        written.pages,
        written.segments
    );
    Ok(())
}

async fn verify(bucket: &Bucket, rows: &[&Observation]) -> Result<()> {
    let client = bucket.client()?;
    let remote = Remote::new(&*client, "");
    let manifest = remote.manifest().await?.context("missing manifest")?;
    let files = unpack(&remote, &manifest).await?;
    for tile in rows.chunk_by(|a, b| a.page() == b.page()) {
        let page = tile[0].page();
        let index: PageIndex = serde_json::from_slice(&files[&index_path(page)])?;
        let mut segments = (0..index.segments.len())
            .map(|n| Decoder::new(&files[&segment_path(page, n)], &PALETTE))
            .collect::<Result<Vec<_>>>()?;
        let mut check = |at, hash: &str| -> Result<()> {
            let d = &mut segments[index.segment_at(at).context("missing segment")?];
            d.seek(at);
            ensure!(
                blake3::hash(d.state()).to_hex().as_str() == hash,
                "wrong state at {page:?} {at}"
            );
            Ok(())
        };
        for r in tile.iter().chain(tile.iter().rev()) {
            check(r.time(), &r.state)?;
        }
        for pair in tile.windows(2) {
            if pair[0].time() < pair[1].time() {
                check(pair[1].time() - 1, &pair[0].state)?;
            }
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [input, output, mode] = args.as_slice() else {
        anyhow::bail!("usage: insertion INPUT.jsonl NEW_DIRECTORY baseline|merged|reference");
    };
    let mode = mode.to_str().context("invalid mode")?;
    ensure!(
        matches!(mode, "baseline" | "merged" | "reference"),
        "unknown mode"
    );
    let input = Path::new(input);
    let states = input.parent().unwrap().join("states");
    let mut observations = Vec::new();
    for line in BufReader::new(fs::File::open(input)?).lines() {
        let row: Observation = serde_json::from_str(&line?)?;
        row.validate()?;
        if mode != "baseline" || row.baseline() {
            observations.push(row);
        }
    }
    observations.sort_by_key(|r| (r.page().morton(), r.time(), !r.baseline()));
    let output = Path::new(output);
    fs::create_dir(output)?;
    let root = output.canonicalize()?;
    let local = root.to_str().context("output path must be UTF-8")?;
    let mut audit = fs::File::create_new(output.join("audit.jsonl"))?;
    let mut rows = Vec::new();
    let mut accepted = Vec::new();
    for tile in observations.chunk_by(|a, b| a.page() == b.page()) {
        for (r, decision) in tile.iter().zip(resolve(tile)?) {
            serde_json::to_writer(
                &mut audit,
                &serde_json::json!({"observation":r,"decision":decision}),
            )?;
            writeln!(audit)?;
            if !matches!(decision, Decision::Review | Decision::Seed) {
                accepted.push(r);
                if mode == "reference" || decision != Decision::Repeat {
                    rows.push(r);
                }
            }
        }
    }
    let work = output.join("work");
    let end_ms = accepted
        .iter()
        .map(|r| r.time())
        .max()
        .context("no accepted observations")?;
    encode(&work, &states, &mut rows, end_ms)?;
    let bucket = Bucket::with_env_keys(&format!("{FILE_SCHEME}{local}"), "packed")?;
    let sent = Uploader::new(work, bucket.clone())?.upload()?;
    println!("{} packs, {} bytes before manifest", sent.packs, sent.bytes);
    tokio::runtime::Runtime::new()?.block_on(verify(&bucket, &accepted))?;
    if let Ok(io) = fs::read_to_string("/proc/self/io") {
        print!("{io}");
    }
    Ok(())
}
