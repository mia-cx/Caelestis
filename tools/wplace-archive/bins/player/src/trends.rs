//! The trend dataset as the heatmap reads it: the index, and the block files of the periods a
//! window covers at the trend level in view, fetched as the view asks for them and kept.
//! [`Trends::grid`] turns them into a [`HeatGrid`], the per-area counts the GPU colours.
//! A file that failed to load is fetched again after [`RETRY`] while the heatmap wants it.

use std::collections::{BTreeSet, HashMap};
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use web_time::Instant;
use wpa_codec::trends::{BLOCK, Measure, TrendIndex, area_at, block_path, decode_rows};
use wpa_pyramid::{TILE, pages_per_side};

use crate::heat::{
    Cover, Heat, Layers, Legend, Share, areas_in_view, cover, nice_ceiling, trend_level,
};
use crate::loader::{Fetched, Loader, RETRY, due};
use crate::view::Frame;

/// The least pixel changes an area needs in the window for its overpaint share to be drawn:
/// fewer, and a handful of strokes would read as a fight.
pub const CONTESTED_SUPPORT: f32 = 200.0;
/// The share of areas in view the legend's top sits above, so one outlier doesn't wash the
/// rest out.
const TOP_QUANTILE: f64 = 0.99;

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

    /// The value at the top of the ramp for the counts in view: the busiest areas'
    /// changes per tile, or the most contested areas' overpaint share.
    fn top(&self) -> f32 {
        let values: Vec<f32> = (0..self.texels[0].len())
            .filter_map(|i| {
                let counted = self.weighted(0, i);
                match self.heat {
                    Heat::Activity => (counted > 0.0).then(|| counted / self.tiles()),
                    Heat::Contested => {
                        (counted >= CONTESTED_SUPPORT).then(|| self.weighted(1, i) / counted)
                    }
                }
            })
            .collect();
        let top = quantile(values, TOP_QUANTILE);
        match self.heat {
            Heat::Activity => nice_ceiling(top),
            Heat::Contested => nice_ceiling(top.max(0.01)).min(1.0),
        }
    }
}

/// The value `q` of the way up `values`, 0 when empty.
fn quantile(mut values: Vec<f32>, q: f64) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f32::total_cmp);
    values[((values.len() - 1) as f64 * q).round() as usize]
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

/// What the texels were built from; a change rebuilds them.
#[derive(PartialEq)]
struct Built {
    heat: Heat,
    level: u8,
    columns: Range<i32>,
    rows: Range<i32>,
    parts: Vec<(wpa_codec::trends::Grain, String, Share)>,
    ready: usize,
}

#[derive(Default)]
pub struct Trends {
    index: Index,
    blocks: HashMap<String, Block>,
    built: Option<Built>,
    grid: Option<HeatGrid>,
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

        let files = self.files(heat, level, &columns, &rows, &cover);
        let mut ready = 0;
        for (path, ..) in &files {
            match self.blocks.get(path) {
                Some(Block::Ready(_)) => ready += 1,
                Some(Block::Loading) => {}
                Some(Block::Failed(at)) if !due(*at) => self.retrying = true,
                None | Some(Block::Failed(_)) => {
                    loader.trend(path.clone());
                    self.blocks.insert(path.clone(), Block::Loading);
                }
            }
        }
        let built = Built {
            heat,
            level,
            columns,
            rows,
            parts: cover.parts.clone(),
            ready,
        };
        if self.built.as_ref() != Some(&built) {
            let version = VERSIONS.fetch_add(1, Ordering::Relaxed);
            let legend = Legend {
                heat,
                window: layers.window,
                top: 1.0,
                per_pixel: false,
                since_ms,
            };
            let mut grid = self.build(&built, &files, legend, version);
            (grid.end, grid.start) = (cover.end, cover.start);
            grid.legend.top = grid.top();
            self.grid = Some(grid);
            self.built = Some(built);
        }
        let grid = self.grid.as_mut().expect("built above");
        (grid.end, grid.start) = (cover.end, cover.start);
        grid.legend.window = layers.window;
        Some(grid)
    }

    /// The block files the heatmap reads: each with the layer and channel it counts into.
    fn files(
        &self,
        heat: Heat,
        level: u8,
        columns: &Range<i32>,
        rows: &Range<i32>,
        cover: &Cover,
    ) -> Vec<(String, usize, usize)> {
        let measures: &[Measure] = match heat {
            Heat::Activity => &[Measure::Changes],
            Heat::Contested => &[Measure::Pixels, Measure::Overpaints],
        };
        if rows.is_empty() {
            return Vec::new();
        }
        let side = i32::from(pages_per_side(level));
        let block = i32::from(BLOCK);
        let block_columns: BTreeSet<i32> = columns
            .clone()
            .map(|c| c.rem_euclid(side) / block)
            .collect();
        let block_rows = rows.start / block..=(rows.end - 1) / block;
        let mut files = Vec::new();
        for (grain, key, share) in &cover.parts {
            for (layer, &measure) in measures.iter().enumerate() {
                for by in block_rows.clone() {
                    for &bx in &block_columns {
                        let path = block_path(measure, *grain, key, level, bx as u16, by as u16);
                        files.push((path, layer, share.channel()));
                    }
                }
            }
        }
        files
    }

    fn build(
        &self,
        built: &Built,
        files: &[(String, usize, usize)],
        legend: Legend,
        version: u64,
    ) -> HeatGrid {
        let (width, height) = (built.columns.len(), built.rows.len());
        let mut texels = [
            vec![[0.0; 4]; width * height],
            vec![[0.0; 4]; width * height],
        ];
        let side = i32::from(pages_per_side(built.level));
        for (path, layer, channel) in files {
            let Some(Block::Ready(rows)) = self.blocks.get(path) else {
                continue;
            };
            for &(area, count) in rows {
                let area = area_at(built.level, area);
                let (x, y) = (i32::from(area.x), i32::from(area.y));
                if !built.rows.contains(&y) {
                    continue;
                }
                let row = (y - built.rows.start) as usize * width;
                // Every copy of the area across the world in view.
                let first = built.columns.start + (x - built.columns.start).rem_euclid(side);
                for column in (first..built.columns.end).step_by(side as usize) {
                    texels[*layer][row + (column - built.columns.start) as usize][*channel] +=
                        count as f32;
                }
            }
        }
        HeatGrid {
            heat: built.heat,
            level: built.level,
            columns: built.columns.clone(),
            rows: built.rows.clone(),
            texels,
            end: 0.0,
            start: 0.0,
            legend,
            version,
        }
    }
}
