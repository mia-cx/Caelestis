//! The flashes on screen: when each sample drawn last changed, as a stamp per sample beside each
//! page slot, which `map.wgsl` lays white over and fades ([`wpa_view::flash`]).
//!
//! A stamp is one byte: 0 for none, else the clock in [`TICKS`]ths of a second, which comes
//! round every five seconds. Stamps are cleared well before then, or an old one would flash
//! again.

use std::collections::HashMap;
use std::ops::Range;

use wpa_pyramid::{PAGE, PAGE_SAMPLES};
use wpa_view::flash::FADE;

use crate::gpu::{Area, Map, pack_area, upload_areas};
use crate::pages::Flashed;

/// Ticks a second; [`FADE`] of them, `FLASH_TICKS` in `map.wgsl`, is how long one flashes.
const TICKS: f64 = 50.0;
/// Ticks before the clock comes round.
const ROUND: u32 = 255;
/// Seconds after which a page's old stamps are cleared while newer ones still arrive.
const CLEAR_AFTER: f64 = 4.0;

/// A GPU slot: its pool (0 for level 0, 1 for the colour levels) and number.
pub type Slot = (usize, u32);

#[derive(Default)]
pub struct Flashes {
    pages: HashMap<Slot, Stamps>,
    /// Reusable buffer for packing narrow multi-row flash areas before GPU upload.
    scratch: Vec<u8>,
}

/// A slot's stamps, as on the GPU.
struct Stamps {
    stamps: Vec<u8>,
    /// The rows holding any.
    rows: Range<u32>,
    /// When its oldest and newest stamps may be from, in seconds.
    oldest: f64,
    newest: f64,
}

impl Stamps {
    fn write_rows(&self, slot: Slot, rows: Range<u32>, gpu: &dyn Map, active: Option<bool>) {
        let bytes = (rows.start * PAGE) as usize..(rows.end * PAGE) as usize;
        gpu.write_flash(slot, Area::rows(rows), &self.stamps[bytes], active);
    }

    fn clear(mut self, slot: Slot, gpu: &dyn Map) {
        self.stamps.fill(0);
        self.write_rows(slot, self.rows.clone(), gpu, Some(false));
    }
}

/// The clock at `now` seconds, in whole ticks from 0 up to [`ROUND`].
fn clock(now: f64) -> u32 {
    (now * TICKS).rem_euclid(f64::from(ROUND)) as u32
}

impl Flashes {
    /// Stamp what this frame changed at `now` (seconds), and clear what has faded or whose slot
    /// went to another page.
    pub fn update(&mut self, flashed: Flashed, now: f64, gpu: &dyn Map) {
        for slot in flashed.refilled {
            if let Some(stamps) = self.pages.remove(&slot) {
                stamps.clear(slot, gpu);
            }
        }
        let faded: Vec<Slot> = self.pages.iter().filter(|(_, page)| now - page.newest > FADE).map(|(&slot, _)| slot).collect();
        for slot in faded {
            if let Some(stamps) = self.pages.remove(&slot) {
                stamps.clear(slot, gpu);
            }
        }
        let tick = clock(now);
        for (&slot, page) in self.pages.iter_mut().filter(|(_, page)| now - page.oldest > CLEAR_AFTER) {
            let old = |stamp: u8| (tick + ROUND + 1 - u32::from(stamp)) % ROUND > (FADE * TICKS) as u32;
            page.stamps.iter_mut().filter(|stamp| **stamp > 0 && old(**stamp)).for_each(|stamp| *stamp = 0);
            page.oldest = now - FADE;
            // Only already-faded stamps changed to 0: scrub the GPU texture without spoiling flashes.
            page.write_rows(slot, page.rows.clone(), gpu, None);
        }
        let mut ranges: Vec<Range<u32>> = Vec::new();
        for (slot, samples) in flashed.changed {
            let page = self.pages.entry(slot).or_insert_with(|| Stamps {
                stamps: vec![0; PAGE_SAMPLES],
                rows: samples[0] / PAGE..samples[0] / PAGE,
                oldest: now,
                newest: now,
            });
            page.newest = now;
            ranges.clear();
            for sample in samples {
                page.stamps[sample as usize] = tick as u8 + 1;
                match ranges.last_mut() {
                    Some(last) if sample == last.end => last.end = sample + 1,
                    Some(last) if sample < last.end => {}
                    _ => ranges.push(sample..sample + 1),
                }
            }
            for area in upload_areas(&ranges, 0) {
                page.rows = page.rows.start.min(area.rows.start)..page.rows.end.max(area.rows.end);
                let packed = pack_area(&area, 0, &page.stamps, &mut self.scratch);
                gpu.write_flash(slot, area, packed, Some(true));
            }
        }
    }

    /// Whether anything is still fading, so the map needs another frame.
    pub fn any(&self) -> bool {
        !self.pages.is_empty()
    }

    /// Clear every flash.
    pub fn stop(&mut self, gpu: &dyn Map) {
        for (slot, stamps) in self.pages.drain() {
            stamps.clear(slot, gpu);
        }
    }

    /// The clock as `map.wgsl` reads it: a tick past `now`'s, since 0 draws no flashes.
    pub fn now(now: f64) -> f32 {
        (clock(now) + 1) as f32
    }
}
