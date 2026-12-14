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
//! Each page's counts are kept, and slide with the window: a step counts only the changes
//! entering and leaving it, and writes only the rows whose counts changed. A page is counted
//! afresh only for another heat or window, or a jump of a window's length or more. Panning
//! and zooming change nothing counted, so a page coming back into view costs nothing while
//! its window holds, within [`CACHE_BUDGET`].
//!
//! A segment's keyframe takes the change that opened it, so each segment boundary in the
//! window drops one change per pixel it touched: counts are lower bounds, as the dataset's
//! are.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use wpa_codec::{Decoder, PAGE_SAMPLES};
use wpa_pyramid::{PAGE, PageId};

use crate::gpu::JOIN_ROWS;
use crate::heat::{DAY_MS, Heat, nice_ceiling};
use crate::loader::Loader;
use crate::pages::Pages;
use crate::view::Frame;

/// Windows are counted at this many steps along their length, so playback moves a page's
/// counts a few hundred times across a window rather than every frame.
const STEPS_PER_WINDOW: u64 = 512;
/// The least step, and the step for all time.
const MIN_STEP_MS: u64 = 60_000;
const ALL_TIME_STEP_MS: u64 = 3_600_000;
/// The share of counted pixels the legend's top sits above.
const TOP_QUANTILE: f64 = 0.99;
/// Bytes of counts kept, past which the pages out of view least recently shown are dropped.
const CACHE_BUDGET: usize = 64 << 20;
/// The highest count the GPU holds: a byte per pixel.
const SHOWN_MAX: u16 = 255;
/// Words of a page's row bitset.
const ROW_WORDS: usize = PAGE.div_ceil(64) as usize;

/// Writes whole rows of a level-0 slot's per-pixel heat: a capped count per sample.
pub type Write<'a> = dyn FnMut(u32, Range<u32>, &[u8]) + 'a;

/// What a page's counts count: another heat or window counts them afresh.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Key {
    heat: Heat,
    /// The window's length; `None` for all time.
    window: Option<u64>,
}

/// The per-pixel heat of the level-0 pages, kept for those in view and recently shown.
#[derive(Default)]
pub struct PixelHeat {
    pages: HashMap<PageId, Counts>,
    /// Whose counts each level-0 slot's layer of the GPU's pixel heat holds.
    layers: HashMap<u32, PageId>,
    frame: u64,
    /// A row run's capped counts, on their way to the GPU.
    scratch: Vec<u8>,
}

impl PixelHeat {
    /// Bring the counts of `frame`'s level-0 pages up to date for `heat` over the window of
    /// length `window` (`None` for all time) ending at `t`, writing the rows that changed
    /// into each page's GPU slot through `write`; `pages` keeps their segments for the
    /// window loaded, fetching what is missing from `loader`. Returns the pages with
    /// per-pixel heat this frame, and the value at the top of their ramp: none unless the
    /// frame draws level 0 and every page in view drawn from its own slot has its window's
    /// history loaded.
    #[allow(clippy::too_many_arguments)]
    pub fn update(
        &mut self,
        heat: Heat,
        window: Option<u64>,
        frame: &Frame,
        pages: &mut Pages,
        loader: &mut Loader,
        t: u64,
        write: &mut Write<'_>,
    ) -> (HashSet<PageId>, f32) {
        self.frame += 1;
        let Some(grid) = frame.grids.first().filter(|grid| grid.level == 0) else {
            return (HashSet::new(), 0.0);
        };
        let key = Key { heat, window };
        let step = window.map_or(ALL_TIME_STEP_MS, |d| (d / STEPS_PER_WINDOW).max(MIN_STEP_MS));
        let to = t - t % step;
        let from = window.map_or(0, |d| {
            let from = t.saturating_sub(d);
            from - from % step
        });
        let in_view: HashSet<PageId> = grid.pages().collect();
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
            let Some((slot, ..)) = pages.history(page, since, to) else {
                continue;
            };
            let history = |lo, hi| pages.history(page, lo, hi).map(|(_, _, decoders)| decoders);
            if self.show(page, slot, key, [from, to], &history, write) {
                shown.insert(page);
            }
        }
        self.keep_within(CACHE_BUDGET, &in_view);
        let mut histogram = [0u64; 256];
        for counts in shown.iter().filter_map(|page| self.pages.get(page)) {
            for (total, &n) in histogram.iter_mut().zip(&counts.tally.histogram) {
                *total += u64::from(n);
            }
        }
        (shown, top(&histogram))
    }

    /// Forget what the GPU's slots hold, for another timelapse to draw into them: the counts
    /// stay, and are written whole again into whichever slots their pages get.
    pub fn release_slots(&mut self) {
        self.layers.clear();
    }

    /// Bring `page`'s counts to the window `(from, to]` for `key`, and write the rows that
    /// changed into its GPU `slot`. Counts already there are left be; counts of `key` less
    /// than a window away slide there; any others are counted afresh. `history(lo, hi)`
    /// gives the decoders of the page's changes from `lo` to `hi`, if loaded. Returns
    /// whether the page has its counts.
    fn show<'d>(
        &mut self,
        page: PageId,
        slot: u32,
        key: Key,
        [from, to]: [u64; 2],
        history: &dyn Fn(u64, u64) -> Option<Vec<&'d Decoder>>,
        write: &mut Write<'_>,
    ) -> bool {
        let fresh = match self.pages.get_mut(&page) {
            Some(counts) if counts.key == key && (counts.from, counts.to) == (from, to) => false,
            Some(counts) if counts.key == key && key.window.is_none_or(|d| counts.to.abs_diff(to) < d) => {
                let decoders = history(counts.from.min(from), counts.to.max(to));
                !decoders.is_some_and(|decoders| counts.slide(&decoders, from, to))
            }
            _ => true,
        };
        if fresh {
            let Some(decoders) = history(from - from % DAY_MS, to) else {
                return false;
            };
            self.pages.insert(page, Counts::count(key, &decoders, from, to));
        }
        let Self { pages, layers, scratch, frame, .. } = self;
        let counts = pages.get_mut(&page).expect("counted above");
        // The slot's layer holds another page's counts, or none of these yet.
        let whole = layers.insert(slot, page) != Some(page) || counts.slot != Some(slot);
        counts.write(slot, whole, scratch, write);
        counts.shown = *frame;
        true
    }

    /// Drop the counts of pages out of view, least recently shown first, until all of them
    /// hold at most `budget` bytes; those in `in_view` stay whatever they hold.
    fn keep_within(&mut self, budget: usize, in_view: &HashSet<PageId>) {
        let mut total: usize = self.pages.values().map(Counts::memory).sum();
        if total <= budget {
            return;
        }
        let mut gone: Vec<(u64, PageId)> = self
            .pages
            .iter()
            .filter(|(page, _)| !in_view.contains(page))
            .map(|(&page, counts)| (counts.shown, page))
            .collect();
        gone.sort_unstable();
        for (_, page) in gone {
            if total <= budget {
                break;
            }
            total -= self.pages.remove(&page).map_or(0, |counts| counts.memory());
        }
    }
}

/// One page's per-pixel heat over the window `(from, to]`, kept in step as it moves.
struct Counts {
    key: Key,
    from: u64,
    to: u64,
    tally: Tally,
    /// For overpaints, each pixel's changes on the day at the window's end and its start.
    head: Option<Day>,
    tail: Option<Day>,
    /// The level-0 slot whose layer was last written with these counts.
    slot: Option<u32>,
    /// The frame it was last shown in.
    shown: u64,
}

impl Counts {
    /// `key`'s counts over `(from, to]`, from `decoders`, which hold every change from the
    /// start of `from`'s day to `to`.
    fn count(key: Key, decoders: &[&Decoder], from: u64, to: u64) -> Self {
        let mut counts = Self {
            key,
            from,
            to: from,
            tally: Tally::new(),
            head: None,
            tail: None,
            slot: None,
            shown: 0,
        };
        if key.heat == Heat::Contested {
            // The day's changes before the window, for its overpaints.
            let mut day = Day::at(from);
            let since = from - from % DAY_MS;
            each_change(decoders, since.saturating_sub(1), from, |at, sample| {
                day.pass(at, sample);
            });
            counts.head = Some(day.clone());
            counts.tail = Some(day);
        }
        shift(&mut counts.tally, &mut counts.head, decoders, from, to, true);
        counts.to = to;
        counts
    }

    fn memory(&self) -> usize {
        let days: usize = [&self.head, &self.tail].into_iter().flatten().map(|day| day.changes.len()).sum();
        (self.tally.counts.len() + days) * size_of::<u16>()
    }

    /// Move the window to `(from, to]`, counting only the changes entering and leaving it,
    /// from `decoders`, which hold every change between the two windows. Returns `false`,
    /// with the counts left part way, when they must be counted afresh instead: moving an
    /// edge back before the day its overpaints are tracked on, or giving back changes after
    /// a count overflowed.
    fn slide(&mut self, decoders: &[&Decoder], from: u64, to: u64) -> bool {
        let reaches = |day: &Option<Day>, edge: u64| day.as_ref().is_none_or(|day| edge / DAY_MS >= day.day);
        let gives_back = from > self.from || to < self.to;
        if !reaches(&self.head, to) || !reaches(&self.tail, from) || (self.tally.overflowed && gives_back) {
            return false;
        }
        // Take changes in before giving any back, so no count runs below zero.
        if to > self.to {
            shift(&mut self.tally, &mut self.head, decoders, self.to, to, true);
            self.to = to;
        }
        shift(&mut self.tally, &mut self.tail, decoders, self.from, from, false);
        shift(&mut self.tally, &mut self.head, decoders, self.to, to, true);
        (self.from, self.to) = (from, to);
        true
    }

    /// Write the rows that changed into `slot`, or every row when `whole`.
    fn write(&mut self, slot: u32, whole: bool, scratch: &mut Vec<u8>, write: &mut Write<'_>) {
        let tally = &mut self.tally;
        if whole {
            tally.dirty = Rows::all();
        }
        for rows in tally.dirty.runs() {
            let samples = rows.start as usize * PAGE as usize..rows.end as usize * PAGE as usize;
            scratch.clear();
            scratch.extend(tally.counts[samples].iter().map(|&n| n.min(SHOWN_MAX) as u8));
            write(slot, rows, scratch);
        }
        tally.dirty = Rows::default();
        self.slot = Some(slot);
    }
}

/// Move an edge of the window from `edge` to `to` over `decoders`' changes, which hold every
/// change between, telling overpaints by `day`: moving the window's end (`end`) forward, or
/// its start back, counts the changes it passes into `tally`; the other ways, out of it.
fn shift(tally: &mut Tally, day: &mut Option<Day>, decoders: &[&Decoder], edge: u64, to: u64, end: bool) {
    let into = (to > edge) == end;
    if to > edge {
        each_change(decoders, edge, to, |at, sample| {
            if day.as_mut().is_none_or(|day| day.pass(at, sample)) {
                tally.count(sample, into);
            }
        });
    } else if to < edge {
        let mut samples = Vec::new();
        each_change(decoders, to, edge, |_, sample| samples.push(sample));
        for sample in samples.into_iter().rev() {
            if day.as_mut().is_none_or(|day| day.unpass(sample)) {
                tally.count(sample, into);
            }
        }
    }
}

/// Each pixel's count over a window, and what follows from it.
struct Tally {
    /// The GPU gets each capped at [`SHOWN_MAX`].
    counts: Vec<u16>,
    /// Pixels by capped count, for the legend's top.
    histogram: [u32; 256],
    /// A count reached `u16::MAX` and stopped there: giving changes back would undercount,
    /// so the page is counted afresh instead.
    overflowed: bool,
    /// Rows whose capped counts changed since they were last written to the GPU.
    dirty: Rows,
}

impl Tally {
    fn new() -> Self {
        let mut histogram = [0; 256];
        histogram[0] = PAGE_SAMPLES as u32;
        Self { counts: vec![0; PAGE_SAMPLES], histogram, overflowed: false, dirty: Rows::default() }
    }

    /// Count `sample`'s change into the window, or out of it.
    fn count(&mut self, sample: usize, into: bool) {
        let n = self.counts[sample];
        let m = match (into, n) {
            (true, u16::MAX) => {
                self.overflowed = true;
                return;
            }
            (true, n) => n + 1,
            (false, n) => n - 1,
        };
        self.counts[sample] = m;
        if n.min(m) < SHOWN_MAX {
            self.histogram[usize::from(n)] -= 1;
            self.histogram[usize::from(m)] += 1;
            self.dirty.mark(sample);
        }
    }
}

/// Each pixel's changes on one UTC day, up to an edge of the window: a change after the
/// pixel's first that day is an overpaint.
#[derive(Clone)]
struct Day {
    day: u64,
    changes: Vec<u16>,
}

impl Day {
    /// No changes yet on the day of `edge`.
    fn at(edge: u64) -> Self {
        Self { day: edge / DAY_MS, changes: vec![0; PAGE_SAMPLES] }
    }

    /// Take in `sample`'s change at `at`, the next past the edge: whether it overpaints.
    fn pass(&mut self, at: u64, sample: usize) -> bool {
        let day = at / DAY_MS;
        if day != self.day {
            self.changes.fill(0);
            self.day = day;
        }
        let n = &mut self.changes[sample];
        *n = n.saturating_add(1);
        *n >= 2
    }

    /// Give back `sample`'s change at the edge, its latest that day: whether it overpainted.
    fn unpass(&mut self, sample: usize) -> bool {
        let n = &mut self.changes[sample];
        *n -= 1;
        *n >= 1
    }
}

/// Call `f` with each change after `after` up to `to` of `decoders`, oldest first: its time
/// and sample.
fn each_change(decoders: &[&Decoder], after: u64, to: u64, mut f: impl FnMut(u64, usize)) {
    for decoder in decoders {
        if decoder.end_ms() <= after {
            continue;
        }
        for (at, samples) in decoder.changes() {
            if at > to {
                return;
            }
            if at > after {
                samples.for_each(|sample| f(at, sample as usize));
            }
        }
    }
}

/// A page's rows, as a bitset.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
struct Rows([u64; ROW_WORDS]);

impl Rows {
    fn all() -> Self {
        let mut rows = Self::default();
        (0..PAGE as usize).for_each(|row| rows.0[row / 64] |= 1 << (row % 64));
        rows
    }

    /// Mark the row holding `sample`.
    fn mark(&mut self, sample: usize) {
        let row = sample / PAGE as usize;
        self.0[row / 64] |= 1 << (row % 64);
    }

    /// The marked rows, as runs joined across gaps of up to [`JOIN_ROWS`].
    fn runs(&self) -> Vec<Range<u32>> {
        let mut runs: Vec<Range<u32>> = Vec::new();
        let marked = (0..PAGE).filter(|&row| self.0[row as usize / 64] & 1 << (row % 64) != 0);
        for row in marked {
            match runs.last_mut() {
                Some(last) if row <= last.end + JOIN_ROWS => last.end = row + 1,
                _ => runs.push(row..row + 1),
            }
        }
        runs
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
    use std::cell::Cell;
    use wpa_codec::SegmentWriter;

    const HOUR_MS: u64 = 3_600_000;
    const PALETTE: [[u8; 4]; 3] = [[0, 0, 0, 0], [255, 0, 0, 255], [0, 0, 255, 255]];
    const DAY: u64 = 20_435 * DAY_MS;

    /// A segment from `DAY` whose pixel `pixel` turns `colour` at each `(minutes, pixel, colour)`.
    fn segment(changes: &[(u64, usize, u8)]) -> Decoder {
        let mut state = vec![0u8; PAGE_SAMPLES];
        let mut writer = SegmentWriter::new(DAY, &state, &PALETTE).unwrap();
        for &(minutes, pixel, colour) in changes {
            state[pixel] = colour;
            writer.push(DAY + minutes * 60_000, &state).unwrap();
        }
        Decoder::new(&writer.encode().unwrap(), &PALETTE).unwrap()
    }

    fn capped(counts: &Counts) -> Vec<u8> {
        counts.tally.counts.iter().map(|&n| n.min(SHOWN_MAX) as u8).collect()
    }

    /// Each pixel's capped count over `(from, to]`, counted in one pass from the start of
    /// `from`'s day, as the player first counted them.
    fn reference(heat: Heat, decoders: &[&Decoder], from: u64, to: u64) -> Vec<u8> {
        let (mut counts, mut days) = (vec![0u8; PAGE_SAMPLES], vec![u64::MAX; PAGE_SAMPLES]);
        each_change(decoders, (from - from % DAY_MS).saturating_sub(1), to, |at, sample| {
            let again = days[sample] == at / DAY_MS;
            days[sample] = at / DAY_MS;
            if at > from && (heat == Heat::Activity || again) {
                counts[sample] = counts[sample].saturating_add(1);
            }
        });
        counts
    }

    /// Pixel 0 changes at 01:00 and 02:00 and again at 01:00 the next day; pixel 1 at 03:00.
    /// Counted from 01:30: activity counts the changes after it; an overpaint counts the
    /// 02:00 change, whose earlier change that day came before the window, but not the next
    /// day's first.
    #[test]
    fn pixels_count_their_changes_and_overpaints_in_the_window() {
        let decoder = segment(&[(60, 0, 1), (120, 0, 2), (180, 1, 1), (25 * 60, 0, 1)]);
        let (from, to) = (DAY + 3 * HOUR_MS / 2, DAY + 26 * HOUR_MS);
        let activity = Counts::count(Key { heat: Heat::Activity, window: None }, &[&decoder], from, to);
        assert_eq!(capped(&activity)[..3], [2, 1, 0]);
        let contested = Counts::count(Key { heat: Heat::Contested, window: None }, &[&decoder], from, to);
        assert_eq!(capped(&contested)[..2], [1, 0]);
    }

    /// Two days of a few pixels changing again and again, over two segments: sliding a
    /// window forward and back by steps and leaps, across midnight both ways, always lands
    /// on the counts, histogram and overpaints of counting that window afresh.
    #[test]
    fn sliding_counts_match_counting_afresh_forward_and_back_across_midnight() {
        // A small deterministic generator: one of four pixels, one on a far row, changes
        // colour every 7 to 50 minutes.
        let pixels = [0, 1, 2, 990_001];
        let (mut changes, mut colours, mut minutes, mut seed) = (Vec::new(), [1u8; 4], 0u64, 7u64);
        while minutes < 2 * 24 * 60 + 600 {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            minutes += 7 + (seed >> 33) % 44;
            let i = (seed >> 20) as usize % pixels.len();
            colours[i] = 3 - colours[i];
            changes.push((minutes, pixels[i], colours[i]));
        }
        let split = changes.len() / 2;
        let (first, second) = (segment(&changes[..split]), segment(&changes[split..]));
        let decoders = [&first, &second];
        let window = 6 * HOUR_MS;
        let starts = [20, 21, 30, 29, 23, 24, 26, 25, 40, 47, 48, 47, 52, 44, 43, 50];
        for heat in [Heat::Activity, Heat::Contested] {
            let key = Key { heat, window: Some(window) };
            let at = |hours: u64| DAY + hours * HOUR_MS;
            let mut sliding = Counts::count(key, &decoders, at(starts[0]) - window, at(starts[0]));
            for &hours in &starts[1..] {
                let (from, to) = (at(hours) - window, at(hours));
                if !sliding.slide(&decoders, from, to) {
                    // Only moving back past an edge's day counts afresh.
                    assert!(heat == Heat::Contested && to < sliding.to, "{heat:?} at {hours} h");
                    sliding = Counts::count(key, &decoders, from, to);
                }
                let fresh = Counts::count(key, &decoders, from, to);
                assert_eq!(capped(&fresh), reference(heat, &decoders, from, to), "{heat:?} at {hours} h");
                assert_eq!(capped(&sliding), capped(&fresh), "{heat:?} at {hours} h");
                assert_eq!(sliding.tally.histogram, fresh.tally.histogram, "{heat:?} at {hours} h");
                assert!(fresh.tally.histogram[0] < PAGE_SAMPLES as u32, "{heat:?} at {hours} h counts something");
            }
        }
    }

    /// With the window unchanged, a page panned out of view and back, or seen again after
    /// zooming out and in, is neither counted again nor written again.
    #[test]
    fn panning_and_zooming_with_the_window_unchanged_recompute_nothing() {
        let decoder = segment(&[(60, 5, 1), (120, 7, 2)]);
        let key = Key { heat: Heat::Activity, window: Some(DAY_MS) };
        let window = [DAY, DAY + 3 * HOUR_MS];
        let (asked, rows) = (Cell::new(0), Cell::new(0));
        let history = |_: u64, _: u64| {
            asked.set(asked.get() + 1);
            Some(vec![&decoder])
        };
        let mut write = |_: u32, written: Range<u32>, _: &[u8]| rows.set(rows.get() + written.len());
        let mut heat = PixelHeat::default();
        let [a, b, c] = [10, 11, 12].map(|x| PageId::new(0, x, 10));
        for (page, slot) in [(a, 0), (b, 1)] {
            assert!(heat.show(page, slot, key, window, &history, &mut write));
        }
        assert_eq!((asked.get(), rows.get()), (2, 2 * PAGE as usize));

        // Panned east, so `a` leaves the view and `c` comes in; then back west, as zooming
        // out (no level 0 drawn, so nothing shown) and back in also brings them back.
        assert!(heat.show(c, 2, key, window, &history, &mut write));
        asked.set(0);
        rows.set(0);
        for (page, slot) in [(a, 0), (b, 1)] {
            assert!(heat.show(page, slot, key, window, &history, &mut write));
        }
        assert_eq!((asked.get(), rows.get()), (0, 0));
    }

    /// A step writes only the rows it changed; standing still writes nothing.
    #[test]
    fn a_step_writes_only_the_rows_it_changed() {
        let decoder = segment(&[(60, 5, 1), (120, 3 * PAGE as usize + 1, 1), (180, 990_001, 2)]);
        let key = Key { heat: Heat::Activity, window: Some(DAY_MS) };
        let mut counts = Counts::count(key, &[&decoder], DAY, DAY + 90);
        let written = |counts: &mut Counts, whole| {
            let mut writes = Vec::new();
            let mut write = |slot: u32, rows: Range<u32>, bytes: &[u8]| writes.push((slot, rows, bytes.len()));
            counts.write(4, whole, &mut Vec::new(), &mut write);
            writes
        };
        assert_eq!(written(&mut counts, true), [(4, 0..PAGE, PAGE_SAMPLES)]);

        assert!(counts.slide(&[&decoder], DAY, DAY + 4 * HOUR_MS));
        assert_eq!(written(&mut counts, false), [(4, 0..4, 4 * PAGE as usize), (4, 990..991, PAGE as usize)]);

        assert!(counts.slide(&[&decoder], DAY, DAY + 4 * HOUR_MS));
        assert!(written(&mut counts, false).is_empty());
    }
}
