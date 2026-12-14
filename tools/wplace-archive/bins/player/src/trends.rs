//! The trend dataset as the heatmap reads it: the index, and the block files of the periods a
//! window covers at the trend level in view, fetched as the view asks for them and kept.
//! [`Trends::grid`] turns them into a [`HeatGrid`], the per-area counts the GPU colours,
//! counting each file in once as it arrives; only another heat, window period, trend level
//! or a pan past the grid's snapped edge starts the counts again. A file that failed to load
//! is fetched again after [`RETRY`] while the heatmap wants it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use web_time::Instant;
use wpa_codec::trends::{BLOCK, Measure, TrendIndex, area_at, block_path, decode_rows};
use wpa_pyramid::{TILE, pages_per_side};

use crate::heat::{
    Cover, HEAT_SIDE, Heat, Layers, Legend, Share, areas_in_view, cover, nice_ceiling, trend_level,
};
use crate::loader::{Fetched, Loader, RETRY, due};
use crate::view::Frame;

/// The least pixel changes an area needs in the window for its overpaint share to be drawn:
/// fewer, and a handful of strokes would read as a fight.
pub const CONTESTED_SUPPORT: f32 = 200.0;
/// The share of areas in view the legend's top sits above, so one outlier doesn't wash the
/// rest out.
const TOP_QUANTILE: f64 = 0.99;
/// Trend files loading at once at most. The rest wait their turn, nearest the view's centre
/// first, so a pan or zoom leaves few fetches behind for a view no longer shown.
const MAX_LOADING: usize = 8;
/// The texels hold the areas in view rounded out to multiples of this many, so a pan within
/// them keeps the texels and only counts in the files it brings into view.
const SNAP_AREAS: i32 = 16;

/// The next [`HeatGrid::version`].
static VERSIONS: AtomicU64 = AtomicU64::new(0);

/// The counts of one heatmap's areas in view, ready for the GPU.
#[derive(Clone, Debug, PartialEq)]
pub struct HeatGrid {
    pub heat: Heat,
    /// The trend level its areas are at.
    pub level: u8,
    /// The areas, as column and row ranges; columns unwrapped.
    pub columns: Range<i32>,
    pub rows: Range<i32>,
    /// Per layer, its texels row by row: for each area, its count in the whole periods, the
    /// window's last day and its first day. Layer 0 holds the measure the heat counts
    /// (changes, or pixel changes for contested), layer 1 the overpaints.
    pub texels: [Vec<[f32; 4]>; 2],
    /// The weights of the window's last and first days ([`Cover`]).
    pub end: f32,
    pub start: f32,
    pub legend: Legend,
    /// Each build of the texels gets its own, across every timelapse's heatmap, so they are
    /// uploaded only when they change, and never left over from another timelapse's.
    pub version: u64,
}

impl HeatGrid {
    /// Canvas pixels along an area's side.
    pub fn area(&self) -> f64 {
        f64::from(TILE << self.level)
    }

    /// Tiles in an area.
    pub fn tiles(&self) -> f32 {
        (1u32 << (2 * self.level)) as f32
    }

    /// The texels in use along each side.
    pub fn size(&self) -> [u32; 2] {
        [self.columns.len() as u32, self.rows.len() as u32]
    }

    /// Layer `layer` of texel `i` with the day weights applied.
    fn weighted(&self, layer: usize, i: usize) -> f32 {
        let [whole, end, start, _] = self.texels[layer][i];
        whole + end * self.end + start * self.start
    }

    /// The value at the top of the ramp for the counts of the areas in view, `columns` ×
    /// `rows` (within the grid's): the busiest areas' changes per tile, or the most
    /// contested areas' overpaint share.
    fn top(&self, columns: &Range<i32>, rows: &Range<i32>) -> f32 {
        let width = self.columns.len();
        let column = |c: i32| (c - self.columns.start) as usize;
        let values: Vec<f32> = rows
            .clone()
            .flat_map(|row| {
                let first = (row - self.rows.start) as usize * width;
                (first + column(columns.start)..first + column(columns.end)).filter_map(|i| {
                    let counted = self.weighted(0, i);
                    match self.heat {
                        Heat::Activity => (counted > 0.0).then(|| counted / self.tiles()),
                        Heat::Contested => (counted >= CONTESTED_SUPPORT).then(|| self.weighted(1, i) / counted),
                    }
                })
            })
            .collect();
        let top = quantile(values, TOP_QUANTILE);
        match self.heat {
            Heat::Activity => nice_ceiling(top),
            Heat::Contested => nice_ceiling(top.max(0.01)).min(1.0),
        }
    }

    /// Count a block file's `rows` into channel `channel` of layer `layer`, at every copy
    /// of each area across the world in the grid.
    fn count(&mut self, rows: &[(u32, u64)], layer: usize, channel: usize) {
        let width = self.columns.len();
        let side = i32::from(pages_per_side(self.level));
        for &(area, count) in rows {
            let area = area_at(self.level, area);
            let (x, y) = (i32::from(area.x), i32::from(area.y));
            if !self.rows.contains(&y) {
                continue;
            }
            let row = (y - self.rows.start) as usize * width;
            let first = self.columns.start + (x - self.columns.start).rem_euclid(side);
            for column in (first..self.columns.end).step_by(side as usize) {
                self.texels[layer][row + (column - self.columns.start) as usize][channel] += count as f32;
            }
        }
    }
}

/// The value `q` of the way up `values`, 0 when empty.
fn quantile(mut values: Vec<f32>, q: f64) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let at = ((values.len() - 1) as f64 * q).round() as usize;
    *values.select_nth_unstable_by(at, f32::total_cmp).1
}

#[derive(Default)]
enum Index {
    #[default]
    Unrequested,
    Loading,
    Ready(TrendIndex),
    Absent,
    /// Failed to load then, and fetched again [`RETRY`] after.
    Failed(Instant),
}

enum Block {
    Loading,
    /// `(area index, count)`; empty when the file doesn't exist.
    Ready(Vec<(u32, u64)>),
    /// Failed to load then, and fetched again [`RETRY`] after.
    Failed(Instant),
}

/// What the texels count; a change starts them again from nothing.
#[derive(PartialEq)]
struct Built {
    heat: Heat,
    level: u8,
    columns: Range<i32>,
    rows: Range<i32>,
    parts: Vec<(wpa_codec::trends::Grain, String, Share)>,
}

#[derive(Default)]
pub struct Trends {
    index: Index,
    blocks: HashMap<String, Block>,
    built: Option<Built>,
    grid: Option<HeatGrid>,
    /// The block files counted into `grid`'s texels.
    counted: HashSet<String>,
    /// The areas in view, as column and row ranges, that `grid`'s legend top was taken over.
    topped: Option<(Range<i32>, Range<i32>)>,
    /// Whether the last grid waits to fetch again what failed to load.
    retrying: bool,
}

impl Trends {
    /// Take in a finished trend fetch; other fetches are ignored. Returns a message for a
    /// failure worth showing.
    pub fn receive(&mut self, fetched: Fetched) -> Option<String> {
        match fetched {
            Fetched::TrendIndex(Ok(Some(index))) if index.format == wpa_codec::trends::FORMAT => {
                self.index = Index::Ready(index);
                None
            }
            Fetched::TrendIndex(Ok(_)) => {
                self.index = Index::Absent;
                None
            }
            Fetched::TrendIndex(Err(error)) => {
                self.index = Index::Failed(Instant::now());
                Some(format!("{error:#}"))
            }
            Fetched::Trend(path, result) => {
                let (block, error) =
                    match result.and_then(|bytes| bytes.map(|b| decode_rows(&b)).transpose()) {
                        Ok(rows) => (Block::Ready(rows.unwrap_or_default()), None),
                        Err(error) => (Block::Failed(Instant::now()), Some(format!("{path}: {error:#}"))),
                    };
                self.blocks.insert(path, block);
                error
            }
            _ => None,
        }
    }

    /// Whether nothing asked for is still loading.
    pub fn settled(&self) -> bool {
        !matches!(self.index, Index::Loading)
            && !self
                .blocks
                .values()
                .any(|block| matches!(block, Block::Loading))
    }

    /// The heatmap is off: nothing it wanted waits to be fetched again.
    pub fn hide(&mut self) {
        self.retrying = false;
    }

    /// How soon the heatmap needs another frame though nothing else changes: after [`RETRY`],
    /// to fetch again what failed to load; or not at all.
    pub fn next_frame(&self) -> Option<Duration> {
        self.retrying.then_some(RETRY)
    }

    /// The heatmap `layers` asks for over `frame` at time `t`, once the trend index is in;
    /// areas whose files are still loading count nothing until they arrive. Requests what is
    /// missing from `loader`. `None` without a heatmap, or a dataset to draw one from.
    pub fn grid(
        &mut self,
        layers: &Layers,
        frame: &Frame,
        t: u64,
        loader: &mut Loader,
    ) -> Option<&HeatGrid> {
        self.retrying = false;
        let heat = layers.heat?;
        let index = match &self.index {
            Index::Failed(at) if !due(*at) => {
                self.retrying = true;
                return None;
            }
            Index::Unrequested | Index::Failed(_) => {
                loader.trend_index();
                self.index = Index::Loading;
                return None;
            }
            Index::Loading | Index::Absent => return None,
            Index::Ready(index) => index,
        };
        let cover = cover(
            index,
            layers.window.duration_ms().map(|d| t.saturating_sub(d)),
            t,
        );
        let since_ms = index.pixels_from_ms;
        let level = trend_level(frame.scale, frame.size);
        let corner = [0, 1].map(|i| frame.reference[i] + frame.origin[i]);
        let far = [0, 1].map(|i| corner[i] + frame.size[i] * frame.scale);
        let (columns, rows) = areas_in_view(level, corner[0]..far[0], corner[1]..far[1]);
        let files = files(heat, level, &columns, &rows, &cover);
        self.request(&files, loader);

        let (grid_columns, grid_rows) = snapped(level, &columns, &rows);
        let built = Built { heat, level, columns: grid_columns, rows: grid_rows, parts: cover.parts.clone() };
        let mut changed = self.built.as_ref() != Some(&built);
        if changed {
            let legend = Legend { heat, window: layers.window, top: 1.0, per_pixel: false, since_ms };
            let size = built.columns.len() * built.rows.len();
            self.grid = Some(HeatGrid {
                heat,
                level,
                columns: built.columns.clone(),
                rows: built.rows.clone(),
                texels: [vec![[0.0; 4]; size], vec![[0.0; 4]; size]],
                end: 0.0,
                start: 0.0,
                legend,
                version: 0,
            });
            self.built = Some(built);
            self.counted.clear();
        }
        let grid = self.grid.as_mut().expect("built above");
        for (path, layer, channel) in &files {
            if let Some(Block::Ready(rows)) = self.blocks.get(path)
                && self.counted.insert(path.clone())
            {
                grid.count(rows, *layer, *channel);
                changed = true;
            }
        }
        (grid.end, grid.start) = (cover.end, cover.start);
        grid.legend.window = layers.window;
        if changed {
            grid.version = VERSIONS.fetch_add(1, Ordering::Relaxed);
        }
        let view = (columns, rows);
        if changed || self.topped.as_ref() != Some(&view) {
            grid.legend.top = grid.top(&view.0, &view.1);
            self.topped = Some(view);
        }
        Some(grid)
    }

    /// Fetch the files of `files` not loaded yet, in turn, while fewer than [`MAX_LOADING`]
    /// are loading.
    fn request(&mut self, files: &[(String, usize, usize)], loader: &mut Loader) {
        let mut loading = self.blocks.values().filter(|block| matches!(block, Block::Loading)).count();
        for (path, ..) in files {
            match self.blocks.get(path) {
                Some(Block::Ready(_) | Block::Loading) => {}
                Some(Block::Failed(at)) if !due(*at) => self.retrying = true,
                None | Some(Block::Failed(_)) if loading < MAX_LOADING => {
                    loader.trend(path.clone());
                    self.blocks.insert(path.clone(), Block::Loading);
                    loading += 1;
                }
                None | Some(Block::Failed(_)) => {}
            }
        }
    }
}

/// The block files the heatmap reads for the areas `columns` × `rows` of `level`, nearest
/// the view's centre first: each with the layer and channel it counts into.
fn files(heat: Heat, level: u8, columns: &Range<i32>, rows: &Range<i32>, cover: &Cover) -> Vec<(String, usize, usize)> {
    let measures: &[Measure] = match heat {
        Heat::Activity => &[Measure::Changes],
        Heat::Contested => &[Measure::Pixels, Measure::Overpaints],
    };
    let side = i32::from(pages_per_side(level));
    let block = i32::from(BLOCK);
    // Each block along an axis by how far its area nearest the centre of `range` is from it.
    let nearest = |range: &Range<i32>, block_of: &dyn Fn(i32) -> i32| {
        let centre = range.start + range.len() as i32 / 2;
        let mut near: BTreeMap<i32, i32> = BTreeMap::new();
        for i in range.clone() {
            let distance = (i - centre).abs();
            near.entry(block_of(i)).and_modify(|d| *d = (*d).min(distance)).or_insert(distance);
        }
        near
    };
    let block_columns = nearest(columns, &|c| c.rem_euclid(side) / block);
    let block_rows = nearest(rows, &|r| r / block);
    let mut blocks: Vec<(i32, i32, i32)> = block_rows
        .iter()
        .flat_map(|(&by, &dy)| block_columns.iter().map(move |(&bx, &dx)| (dx.max(dy), bx, by)))
        .collect();
    blocks.sort_unstable();
    let mut files = Vec::new();
    for (_, bx, by) in blocks {
        for (grain, key, share) in &cover.parts {
            for (layer, &measure) in measures.iter().enumerate() {
                let path = block_path(measure, *grain, key, level, bx as u16, by as u16);
                files.push((path, layer, share.channel()));
            }
        }
    }
    files
}

/// The grid of areas the texels hold for the areas in view, `columns` × `rows` of `level`:
/// those rounded out to [`SNAP_AREAS`], within the canvas's rows and the texture.
fn snapped(level: u8, columns: &Range<i32>, rows: &Range<i32>) -> (Range<i32>, Range<i32>) {
    let out = |range: &Range<i32>| {
        range.start.div_euclid(SNAP_AREAS) * SNAP_AREAS..(range.end + SNAP_AREAS - 1).div_euclid(SNAP_AREAS) * SNAP_AREAS
    };
    let side = i32::from(pages_per_side(level));
    let (snapped_columns, snapped_rows) = (out(columns), out(rows));
    let snapped_rows = snapped_rows.start.max(0)..snapped_rows.end.min(side);
    let fits = [&snapped_columns, &snapped_rows].iter().all(|range| range.len() <= HEAT_SIDE as usize);
    if fits { (snapped_columns, snapped_rows) } else { (columns.clone(), rows.clone()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_codec::trends::Grain;

    /// The files of the blocks nearest the view's centre come first, so they load first.
    #[test]
    fn the_files_nearest_the_centre_come_first() {
        let cover = Cover { parts: vec![(Grain::Day, "2026-12-14".into(), Share::Whole)], end: 0.0, start: 0.0 };
        // Areas 200..900 across blocks 0 to 3 of 256 areas, centred on area 550 in block 2;
        // rows 500..600 across blocks 1 and 2.
        let order: Vec<String> = files(Heat::Activity, 0, &(200..900), &(500..600), &cover)
            .into_iter()
            .map(|(path, ..)| path)
            .collect();
        let at = |bx, by| block_path(Measure::Changes, Grain::Day, "2026-12-14", 0, bx, by);
        assert_eq!(order.len(), 8);
        assert_eq!(order[0], at(2, 2));
        assert_eq!(order[1..4].iter().collect::<HashSet<_>>(), [at(1, 1), at(1, 2), at(2, 1)].iter().collect());
        assert_eq!(order[6..].iter().collect::<HashSet<_>>(), [at(0, 1), at(0, 2)].iter().collect());
    }
}
