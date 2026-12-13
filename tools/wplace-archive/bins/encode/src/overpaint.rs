//! Each tile's pixel changes and overpaints per UTC day, which the trend rollup adds to the
//! dataset (see [`wpa_codec::trends`]).
//!
//! An overpaint is a pixel change to a pixel that already changed earlier the same day, so a
//! tile carries the set of pixels it has changed today from one encode to the next:
//! `.encode-today/<day>/<tile>.bin`, a zstd-compressed bitmap of its pixels, row-major, one
//! bit each. Days only move forward for a tile, so a day's directory is dead once every tile
//! has moved past it, and [`prune`] deletes it.

use std::fs;
use std::io;
use std::path::Path;

use anyhow::Context;
use wpa_codec::trends::PixelCount;

use crate::batch::Batch;

const TODAY: &str = ".encode-today";
const DAY_MS: u64 = 86_400_000;
const WORDS: usize = (wpa_pyramid::PAGE_SAMPLES).div_ceil(64);
/// Days a directory of day bitmaps is kept after the latest day an encode saw. A tile's change
/// lands no earlier than its last check, at most `max_poll_interval` (hours) ago, but after
/// an archiver outage its first capture can carry a change from days back (`Last-Modified`).
/// Three days cover outages of up to about two; after a longer one, an overpaint on a day
/// already pruned counts as a first change.
const KEEP_DAYS: u32 = 3;
const ZSTD_LEVEL: i32 = 3;

/// One tile's counts for the day of its latest change.
pub struct DayPixels {
    tile: u32,
    day: Option<u32>,
    /// The pixels changed so far this day.
    changed: Box<[u64; WORDS]>,
    dirty: bool,
    pixels: u32,
    overpaints: u32,
}

impl DayPixels {
    pub fn new(tile: u32) -> Self {
        Self {
            tile,
            day: None,
            changed: Box::new([0; WORDS]),
            dirty: false,
            pixels: 0,
            overpaints: 0,
        }
    }

    /// Count the tile changing from `old` to `new` (palette indices) at `at_ms`. Finishing a
    /// day stages its bitmap and adds its counts to `out`.
    pub fn count(
        &mut self,
        batch: &Batch<'_>,
        at_ms: u64,
        old: &[u8],
        new: &[u8],
        out: &mut Vec<PixelCount>,
    ) -> anyhow::Result<()> {
        let day = u32::try_from(at_ms / DAY_MS).context("days since the epoch fit in u32")?;
        if self.day != Some(day) {
            self.finish_day(batch, out)?;
            self.load(batch.root(), day)?;
        }
        // A tile holds fewer pixels than u32 counts.
        let (mut pixels, mut overpaints) = (0u32, 0u32);
        for (i, _) in old.iter().zip(new).enumerate().filter(|(_, (a, b))| a != b) {
            let (word, bit) = (i / 64, 1u64 << (i % 64));
            pixels += 1;
            if self.changed[word] & bit != 0 {
                overpaints += 1;
            } else {
                self.changed[word] |= bit;
                self.dirty = true;
            }
        }
        // A day's counts past u32 go out as more than one count, which the rollup sums.
        if self.pixels.checked_add(pixels).is_none() {
            self.take_counts(day, out);
        }
        self.pixels += pixels;
        self.overpaints += overpaints;
        Ok(())
    }

    /// Add the counts so far to `out` and start them again from 0.
    fn take_counts(&mut self, day: u32, out: &mut Vec<PixelCount>) {
        if self.pixels > 0 {
            out.push(PixelCount {
                day,
                tile: self.tile,
                pixels: std::mem::take(&mut self.pixels),
                overpaints: std::mem::take(&mut self.overpaints),
            });
        }
    }

    /// Stage what is left and add its counts to `out`.
    pub fn finish(mut self, batch: &Batch<'_>, out: &mut Vec<PixelCount>) -> anyhow::Result<()> {
        self.finish_day(batch, out)
    }

    fn finish_day(&mut self, batch: &Batch<'_>, out: &mut Vec<PixelCount>) -> anyhow::Result<()> {
        let Some(day) = self.day else { return Ok(()) };
        if self.dirty {
            let bytes: Vec<u8> = self
                .changed
                .iter()
                .flat_map(|word| word.to_le_bytes())
                .collect();
            batch.stage(
                path(day, self.tile),
                &zstd::bulk::compress(&bytes, ZSTD_LEVEL)?,
            )?;
        }
        self.take_counts(day, out);
        Ok(())
    }

    /// Start `day` from the pixels an earlier encode saw change in it.
    fn load(&mut self, root: &Path, day: u32) -> anyhow::Result<()> {
        *self = Self {
            day: Some(day),
            ..Self::new(self.tile)
        };
        let file = root.join(path(day, self.tile));
        let compressed = match fs::read(&file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error).with_context(|| format!("reading {}", file.display())),
        };
        let bytes = zstd::bulk::decompress(&compressed, WORDS * 8)
            .with_context(|| format!("reading {}", file.display()))?;
        for (word, chunk) in self.changed.iter_mut().zip(bytes.chunks_exact(8)) {
            *word = u64::from_le_bytes(chunk.try_into().expect("8 bytes"));
        }
        Ok(())
    }
}

fn path(day: u32, tile: u32) -> String {
    format!("{TODAY}/{day}/{tile}.bin")
}

/// Delete the day bitmaps no tile can come back to: days more than [`KEEP_DAYS`] before
/// `latest`.
pub fn prune(root: &Path, latest: u32) -> anyhow::Result<()> {
    let dir = root.join(TODAY);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).with_context(|| format!("listing {}", dir.display())),
    };
    for entry in entries {
        let path = entry?.path();
        let day = path
            .file_name()
            .and_then(|name| name.to_str()?.parse::<u32>().ok());
        if day.is_some_and(|day| day + KEEP_DAYS < latest) {
            fs::remove_dir_all(&path).with_context(|| format!("deleting {}", path.display()))?;
        }
    }
    Ok(())
}
