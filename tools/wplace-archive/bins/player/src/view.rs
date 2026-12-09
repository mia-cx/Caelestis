//! What one frame draws, from the camera: the pyramid levels it blends and the pages of
//! each in view.

use std::ops::Range;

use wpa_pyramid::{PAGE, TOP, pages_per_side};

use crate::camera::Camera;

/// Samples beyond the view each level keeps, for the filter's neighbours at the edges.
const MARGIN: f64 = 2.0;

pub struct Frame {
    /// The drawing area, in physical pixels.
    pub size: [f64; 2],
    /// Canvas pixels per physical pixel.
    pub scale: f64,
    /// log2 of `scale`: below 0 zoomed in past one screen pixel per canvas pixel, otherwise
    /// the level to draw plus how far to blend towards the next.
    pub lod: f64,
    /// A whole canvas pixel near the view, which the GPU measures from so f32 stays precise.
    pub reference: [f64; 2],
    /// The canvas point at the area's top left, relative to `reference`.
    pub origin: [f64; 2],
    /// The finer level, then the coarser one it blends towards, if any.
    pub grids: Vec<Grid>,
}

/// One level's pages in view.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grid {
    pub level: u8,
    pub columns: Range<u16>,
    pub rows: Range<u16>,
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
                let pages = |r: &Range<f64>| {
                    let span = f64::from(PAGE << level);
                    let last = f64::from(pages_per_side(level));
                    let first = ((r.start - margin) / span).floor().clamp(0.0, last) as u16;
                    let end = ((r.end + margin) / span).ceil().clamp(0.0, last) as u16;
                    first..end
                };
                Grid { level, columns: pages(&x), rows: pages(&y) }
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
}
