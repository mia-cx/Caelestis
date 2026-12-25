//! What one frame draws, from the camera: the pyramid levels it blends and the pages of
//! each in view.

use std::ops::Range;

use wpa_pyramid::{PAGE, PageId, TOP, pages_per_side};

use crate::camera::Camera;

/// Samples beyond the view each level keeps, for the filter's neighbours at the edges.
pub const MARGIN: f64 = 2.0;
/// Levels above the finest in view of the one loaded first to stand in for it: 8× coarser,
/// so a page or two covers the view and arrives before the finer pages, and panning within
/// it shows blurred art rather than the top page's flat colour.
const STAND_IN: u8 = 3;
/// Levels below the finest in view loaded ahead, around where a zoom in would land.
const LOOK_AHEAD: u8 = 3;

pub struct Frame {
    /// The drawing area, in physical pixels.
    pub size: [f64; 2],
    /// Canvas pixels per physical pixel.
    pub scale: f64,
    /// log2 of `scale`: below 0 zoomed in past one screen pixel per canvas pixel, otherwise
    /// the level to draw plus how far to blend towards the next.
    pub lod: f64,
    /// A whole canvas pixel near the view, unwrapped, which the GPU measures from so f32
    /// stays precise.
    pub reference: [f64; 2],
    /// The canvas point at the area's top left, relative to `reference`.
    pub origin: [f64; 2],
    /// The finer level, then the coarser one it blends towards, if any.
    pub grids: Vec<Grid>,
}

/// One level's pages in view. Columns are unwrapped: past either edge of the world they
/// carry on into the next copy of it, so a column names page `column mod pages per side`.
/// Rows stay within the canvas.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grid {
    pub level: u8,
    pub columns: Range<i32>,
    pub rows: Range<i32>,
}

impl Grid {
    /// The grid's pages row by row, each column wrapped onto the world.
    pub fn pages(&self) -> impl Iterator<Item = PageId> + '_ {
        let side = i32::from(pages_per_side(self.level));
        self.rows.clone().flat_map(move |row| {
            self.columns.clone().map(move |column| PageId::new(self.level, column.rem_euclid(side) as u16, row as u16))
        })
    }

    /// Cells in the grid: its entries in the page table.
    pub fn cells(&self) -> usize {
        self.columns.len() * self.rows.len()
    }
}

impl Frame {
    pub fn new(camera: &Camera, size: [f64; 2]) -> Self {
        let scale = 1.0 / camera.zoom;
        let lod = scale.log2();
        let levels = if lod <= 0.0 {
            vec![0]
        } else {
            let level = (lod.floor() as u8).min(TOP);
            if level < TOP { vec![level, level + 1] } else { vec![TOP] }
        };
        let (x, y) = camera.visible(size);
        let reference = [x.start.floor(), y.start.floor()];
        let grids = levels.into_iter().map(|level| grid(level, &x, &y)).collect();
        Self {
            size,
            scale,
            lod,
            reference,
            origin: [x.start - reference[0], y.start - reference[1]],
            grids,
        }
    }

    /// The canvas the drawing area shows, unwrapped: columns, then rows.
    fn visible(&self) -> (Range<f64>, Range<f64>) {
        let [left, top] = [0, 1].map(|axis| self.reference[axis] + self.origin[axis]);
        (left..left + self.size[0] * self.scale, top..top + self.size[1] * self.scale)
    }

    /// The pages that can contribute to the current view, without pan look-ahead.
    pub fn visible_at(&self, level: u8) -> Grid {
        let (x, y) = self.visible();
        grid(level, &x, &y)
    }

    /// The pages of the level [`STAND_IN`] above the finest in view, if that is above the
    /// levels in view and below the top page, which is always loaded anyway. They cover the
    /// view and half a view beyond each edge, so a pan of up to half a screen across one of
    /// its page edges still finds art loaded.
    pub fn stand_in(&self) -> Option<Grid> {
        let level = (self.grids.first()?.level + STAND_IN).min(TOP - 1);
        let (x, y) = self.visible();
        let widened = |r: Range<f64>| {
            let half = (r.end - r.start) / 2.0;
            r.start - half..r.end + half
        };
        (level > self.grids.last()?.level).then(|| grid(level, &widened(x), &widened(y)))
    }

    /// The pages a zoom in centred on `at` lands on first, a point of the drawing area in
    /// physical pixels: the 2×2 pages nearest `at` for each of the [`LOOK_AHEAD`] levels
    /// below the finest in view, coarsest first. Without a pointer, prepare one zoom
    /// around the centre. The next two would decode another 32 MB on opening the map
    /// before we have any indication where the viewer will zoom.
    pub fn finer(&self, at: Option<[f64; 2]>) -> Vec<Grid> {
        let Some(finest) = self.grids.first().map(|grid| grid.level) else { return Vec::new() };
        let (x, y) = self.visible();
        let levels = if at.is_some() { LOOK_AHEAD } else { 1 };
        let at = at.unwrap_or([self.size[0] / 2.0, self.size[1] / 2.0]);
        let focus = [x.start + at[0] * self.scale, y.start + at[1] * self.scale];
        (1..=levels.min(finest))
            .map(|down| {
                let level = finest - down;
                let span = f64::from(PAGE << level);
                // The page edge nearest the focus, and the page either side of it.
                let nearest = |f: f64| {
                    let edge = (f / span).round() as i32;
                    edge - 1..edge + 1
                };
                let last = i32::from(pages_per_side(level));
                let rows = nearest(focus[1]);
                Grid { level, columns: nearest(focus[0]), rows: rows.start.clamp(0, last)..rows.end.clamp(0, last) }
            })
            .collect()
    }
}

/// The pages of `level` covering canvas columns `x` and rows `y`, with a [`MARGIN`] of
/// samples around them; rows stay within the canvas.
fn grid(level: u8, x: &Range<f64>, y: &Range<f64>) -> Grid {
    let margin = MARGIN * f64::from(1u32 << level);
    let span = f64::from(PAGE << level);
    let pages = |r: &Range<f64>| (((r.start - margin) / span).floor() as i32)..(((r.end + margin) / span).ceil() as i32);
    let last = i32::from(pages_per_side(level));
    let rows = pages(y);
    Grid { level, columns: pages(x), rows: rows.start.clamp(0, last)..rows.end.clamp(0, last) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_pyramid::CANVAS;

    #[test]
    fn zoomed_out_blends_the_two_levels_around_the_zoom() {
        let camera = Camera { center: [1_036_000.0, 704_000.0], zoom: 1.0 / 6.0 };
        let frame = Frame::new(&camera, [1600.0, 900.0]);
        let levels: Vec<u8> = frame.grids.iter().map(|g| g.level).collect();
        assert_eq!(levels, [2, 3]);
        assert!((frame.lod - 6f64.log2()).abs() < 1e-12);
    }

    #[test]
    fn zoomed_in_draws_level_zero_alone() {
        let camera = Camera { center: [1_036_000.5, 704_000.5], zoom: 8.0 };
        let frame = Frame::new(&camera, [1600.0, 900.0]);
        assert_eq!(frame.grids, [Grid { level: 0, columns: 1035..1037, rows: 703..705 }]);
        assert!(frame.origin.iter().all(|&o| (0.0..1.0).contains(&o)));
    }

    /// Looking at the antimeridian, the east edge of the world lies left of the west edge,
    /// as on a web map.
    #[test]
    fn across_the_antimeridian_the_east_edge_sits_left_of_the_west_edge() {
        let camera = Camera { center: [0.5, 704_000.5], zoom: 1.0 };
        let frame = Frame::new(&camera, [1600.0, 900.0]);
        let columns: Vec<u16> = frame.grids[0].pages().take(2).map(|page| page.x).collect();
        assert_eq!(columns, [2047, 0]);
    }

    /// The stand-in is three levels above the finest in view, short of the top page, and
    /// only when that is above the levels in view.
    #[test]
    fn the_stand_in_is_three_levels_up_short_of_the_top() {
        let stand_in = |lod: f64| {
            let camera = Camera { center: [1_036_000.0, 704_000.0], zoom: 1.0 / lod.exp2() };
            Frame::new(&camera, [1600.0, 900.0]).stand_in().map(|grid| grid.level)
        };
        assert_eq!(stand_in(-1.0), Some(3), "zoomed in past level 0");
        assert_eq!(stand_in(2.5), Some(5));
        assert_eq!(stand_in(8.5), Some(TOP - 1), "short of the top page");
        assert_eq!(stand_in(f64::from(TOP) - 1.5), None, "the levels in view reach it already");
        assert_eq!(stand_in(f64::from(TOP)), None);
    }

    /// Criterion: the stand-in reaches half a view past each edge, so a short pan across one
    /// of its page edges finds the page beyond already loaded rather than the top page.
    #[test]
    fn the_stand_in_reaches_past_the_view_for_a_pan() {
        // 800 px of level 0 from x 7,100 to 7,900, short of level 3's page edge at 8,000.
        let camera = Camera { center: [7_500.0, 5_500.0], zoom: 1.0 };
        let stand_in = Frame::new(&camera, [800.0, 800.0]).stand_in().unwrap();
        assert_eq!(stand_in.level, 3);
        assert_eq!(stand_in.columns, 0..2, "the page past the edge at 8,000 too");
        assert_eq!(stand_in.rows, 0..1);
    }

    /// Criterion: the look-ahead is the three levels below the finest in view, coarsest
    /// first, each the 2×2 pages nearest the pointer, where a zoom in centred on it lands.
    #[test]
    fn the_look_ahead_closes_in_on_the_pointer_level_by_level() {
        let camera = Camera { center: [1_036_000.0, 704_000.0], zoom: 1.0 / 16.0 };
        let frame = Frame::new(&camera, [1600.0, 900.0]);
        assert_eq!(frame.grids[0].level, 4);
        // Near the left edge, 700 physical pixels left of the centre: 11,200 canvas pixels.
        let pointer = [1_036_000.0 - 11_200.0, 704_000.0];
        let finer = frame.finer(Some([100.0, 450.0]));
        assert_eq!(finer.iter().map(|grid| grid.level).collect::<Vec<_>>(), [3, 2, 1]);
        for grid in &finer {
            let span = f64::from(PAGE << grid.level);
            let [x, y] = pointer.map(|p| (p / span).floor() as i32);
            assert!(grid.columns.contains(&x) && grid.rows.contains(&y), "{grid:?} misses the pointer");
            assert_eq!(grid.cells(), 4, "{grid:?}");
        }
        // Without a pointer, only the first zoom around the centre.
        let centred = frame.finer(None);
        assert_eq!(centred, [Grid { level: 3, columns: 129..131, rows: 87..89 }]);
        // At level 0 there is nothing finer.
        let camera = Camera { center: [1_036_000.0, 704_000.0], zoom: 2.0 };
        assert!(Frame::new(&camera, [1600.0, 900.0]).finer(None).is_empty());
    }

    /// Zoomed fully out, the world repeats side by side and every copy names the same pages.
    #[test]
    fn zoomed_out_the_world_repeats_side_by_side() {
        let camera = Camera { center: [f64::from(CANVAS) / 2.0, f64::from(CANVAS) / 2.0], zoom: 256.0 / f64::from(CANVAS) };
        let frame = Frame::new(&camera, [1600.0, 900.0]);
        let top = frame.grids.last().unwrap();
        assert_eq!(top.level, TOP);
        assert!(top.columns.len() >= 6, "{:?}", top.columns);
        assert!(top.pages().all(|page| page == PageId::new(TOP, 0, 0)));
    }
}
