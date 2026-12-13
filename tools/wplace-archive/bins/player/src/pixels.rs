//! The heatmap pixel by pixel, zoomed in on level 0: counted from the decoded events of the
//! pages on screen. Their segments back to the window's start are loaded too, usually none
//! beyond the ones playback holds, as a page's segment spans days; a page needing more than
//! [`MAX_HISTORY`](crate::pages::MAX_HISTORY) keeps the whole view per area, as it does while they load, so one view
//! never mixes two scales.
//!
//! - [`Heat::Activity`]: each pixel's changes in the window.
//! - [`Heat::Contested`]: each pixel's overpaints in the window: its changes after its
//!   first change of the same UTC day, as the trend dataset counts them per area.
//!
//! A segment's keyframe takes the change that opened it, so each segment boundary in the
//! window drops one change per pixel it touched: counts are lower bounds, as the dataset's
//! are.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use wpa_codec::{Decoder, PAGE_SAMPLES};
use wpa_pyramid::PageId;

use crate::heat::{DAY_MS, Heat, nice_ceiling};
use crate::loader::Loader;
use crate::pages::Pages;
use crate::view::Frame;

/// Windows are counted at this many steps along their length, so playback recounts a page
/// a few hundred times across a window rather than every frame.
const STEPS_PER_WINDOW: u64 = 512;
/// The least step, and the step for all time.
const MIN_STEP_MS: u64 = 60_000;
const ALL_TIME_STEP_MS: u64 = 3_600_000;
/// The share of counted pixels the legend's top sits above.
const TOP_QUANTILE: f64 = 0.99;

/// What a page's counts were made from; a change recounts them.
#[derive(Clone, PartialEq, Eq)]
struct Counted {
    heat: Heat,
    from: u64,
    to: u64,
    slot: u32,
    segments: Range<usize>,
}

/// The per-pixel heat of the level-0 pages in view.
#[derive(Default)]
pub struct PixelHeat {
    counted: HashMap<PageId, (Counted, [u32; 256])>,
    /// Each pixel's last change day, while counting a page.
    days: Vec<u32>,
}

impl PixelHeat {
    /// Count the pixels of `frame`'s level-0 pages for `heat` over `from..=to` (`from` `None`
    /// for all time), writing each recounted page into its GPU slot's layer through
    /// `write`; `pages` keeps their segments for the window loaded, fetching what is missing
    /// from `loader`. Returns the pages with per-pixel heat this frame, and the value at the
    /// top of their ramp: none unless the frame draws level 0 and every page in view drawn
    /// from its own slot has its window's history loaded.
    #[allow(clippy::too_many_arguments)]
    pub fn update(
        &mut self,
        heat: Heat,
        frame: &Frame,
        pages: &mut Pages,
        loader: &mut Loader,
        from: Option<u64>,
        to: u64,
        write: &mut dyn FnMut(u32, &[u8]),
    ) -> (HashSet<PageId>, f32) {
        let Some(grid) = frame.grids.first().filter(|grid| grid.level == 0) else {
            self.counted.clear();
            return (HashSet::new(), 0.0);
        };
        let step = match from {
            Some(from) => ((to - from) / STEPS_PER_WINDOW).max(MIN_STEP_MS),
            None => ALL_TIME_STEP_MS,
        };
        let to = to - to % step;
        let from = from.map_or(0, |from| from - from % step);
        let in_view: HashSet<PageId> = grid.pages().collect();
        self.counted.retain(|page, _| in_view.contains(page));
        // From the start of the window's first day, for the overpaints' earlier changes.
        let since = from - from % DAY_MS;
        let (mut drawn, mut covered) = (Vec::new(), true);
        for &page in &in_view {
            match pages.hold_history(page, since, to, loader) {
                None => {}
                Some(true) => drawn.push(page),
                Some(false) => covered = false,
            }
        }
        // One page counted per area beside pixels would mix two scales: all wait.
        if !covered {
            return (HashSet::new(), 0.0);
        }
        let mut shown = HashSet::new();
        for page in drawn {
            let Some((slot, segments, decoders)) = pages.history(page, since, to) else {
                continue;
            };
            let counted = Counted {
                heat,
                from,
                to,
                slot,
                segments,
            };
            if self
                .counted
                .get(&page)
                .is_none_or(|(last, _)| *last != counted)
            {
                let counts = self.count(heat, &decoders, from, to);
                write(slot, &counts);
                let mut histogram = [0u32; 256];
                for &count in &counts {
                    histogram[usize::from(count)] += 1;
                }
                self.counted.insert(page, (counted, histogram));
            }
            shown.insert(page);
        }
        let mut histogram = [0u64; 256];
        for (_, counts) in shown.iter().filter_map(|page| self.counted.get(page)) {
            for (total, &n) in histogram.iter_mut().zip(counts) {
                *total += u64::from(n);
            }
        }
        (shown, top(&histogram))
    }

    /// Each pixel's count, saturating at 255.
    fn count(&mut self, heat: Heat, decoders: &[&Decoder], from: u64, to: u64) -> Vec<u8> {
        let mut counts = vec![0u8; PAGE_SAMPLES];
        self.days.clear();
        self.days.resize(PAGE_SAMPLES, u32::MAX);
        // Overpaints need the day's earlier changes, even before the window starts.
        let day_start = from - from % DAY_MS;
        for decoder in decoders {
            for (at, samples) in decoder.changes() {
                if at > to {
                    break;
                }
                if at < day_start {
                    continue;
                }
                let day = (at / DAY_MS) as u32;
                for sample in samples {
                    let sample = sample as usize;
                    let again = self.days[sample] == day;
                    self.days[sample] = day;
                    let counts_here = match heat {
                        Heat::Activity => true,
                        Heat::Contested => again,
                    };
                    if at > from && counts_here {
                        counts[sample] = counts[sample].saturating_add(1);
                    }
                }
            }
        }
        counts
    }
}

/// The ramp's top for counts whose histogram (by count) is `histogram`: the count
/// [`TOP_QUANTILE`] of the way up the pixels counting more than zero.
fn top(histogram: &[u64; 256]) -> f32 {
    let counted: u64 = histogram[1..].iter().sum();
    if counted == 0 {
        return 1.0;
    }
    let target = (counted as f64 * TOP_QUANTILE).ceil() as u64;
    let mut seen = 0;
    for (count, &n) in histogram.iter().enumerate().skip(1) {
        seen += n;
        if seen >= target {
            return nice_ceiling(count as f32);
        }
    }
    nice_ceiling(255.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_codec::SegmentWriter;

    const HOUR_MS: u64 = 3_600_000;
    const PALETTE: [[u8; 4]; 3] = [[0, 0, 0, 0], [255, 0, 0, 255], [0, 0, 255, 255]];

    /// Pixel 0 changes at 01:00 and 02:00 and again at 01:00 the next day; pixel 1 at 03:00.
    /// Counted from 01:30: activity counts the changes after it; an overpaint counts the
    /// 02:00 change, whose earlier change that day came before the window, but not the next
    /// day's first.
    #[test]
    fn pixels_count_their_changes_and_overpaints_in_the_window() {
        let day = 20_435 * DAY_MS;
        let mut state = vec![0u8; PAGE_SAMPLES];
        let mut writer = SegmentWriter::new(day, &state, &PALETTE).unwrap();
        for (hours, pixel, colour) in [(1, 0, 1), (2, 0, 2), (3, 1, 1), (25, 0, 1)] {
            state[pixel] = colour;
            writer.push(day + hours * HOUR_MS, &state).unwrap();
        }
        let decoder = Decoder::new(&writer.encode().unwrap(), &PALETTE).unwrap();
        let (from, to) = (day + 3 * HOUR_MS / 2, day + 26 * HOUR_MS);
        let mut heat = PixelHeat::default();
        let activity = heat.count(Heat::Activity, &[&decoder], from, to);
        assert_eq!((activity[0], activity[1], activity[2]), (2, 1, 0));
        let contested = heat.count(Heat::Contested, &[&decoder], from, to);
        assert_eq!((contested[0], contested[1]), (1, 0));
    }
}
