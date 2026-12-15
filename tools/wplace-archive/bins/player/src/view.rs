//! What one frame draws, from the camera: the pyramid levels it blends and the pages of
//! each in view.

use std::ops::Range;

use wpa_pyramid::{PAGE, PageId, TOP, pages_per_side};

use crate::camera::Camera;

/// Samples beyond the view each level keeps, for the filter's neighbours at the edges.
pub(crate) const MARGIN: f64 = 2.0;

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
        let grids = levels
            .into_iter()
            .map(|level| {
                let margin = MARGIN * f64::from(1u32 << level);
                let span = f64::from(PAGE << level);
                let pages = |r: &Range<f64>| {
                    (((r.start - margin) / span).floor() as i32)..(((r.end + margin) / span).ceil() as i32)
                };
                let last = i32::from(pages_per_side(level));
                let rows = pages(&y);
                Grid { level, columns: pages(&x), rows: rows.start.clamp(0, last)..rows.end.clamp(0, last) }
            })
            .collect();
        Self {
            size,
            scale,
            lod,
            reference,
            origin: [x.start - reference[0], y.start - reference[1]],
            grids,
        }
    }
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
