//! Where the viewer is looking: a canvas point at the centre of the drawing area and a zoom
//! in physical pixels per canvas pixel. Kept in f64, since canvas coordinates reach two
//! million and f32 would wobble at deep zoom.
//!
//! The canvas is the Web Mercator world, so it wraps east to west like a web map: canvas
//! points are *unwrapped*, `x` running on past either edge into the next copy of the world,
//! and the camera keeps its centre in the copy at `0..CANVAS`. Vertically it stays bounded.

use std::ops::Range;

use wpa_pyramid::CANVAS;

/// The deepest zoom: one canvas pixel 64 screen pixels wide. The shallowest depends on the
/// drawing area: the canvas's full height fills it ([`Camera::min_zoom`]).
const MAX_ZOOM: f64 = 64.0;
/// The share of the drawing area the fitted area takes, leaving a margin around it.
const FIT_SHARE: f64 = 0.92;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Camera {
    pub center: [f64; 2],
    pub zoom: f64,
}

impl Camera {
    /// A camera showing the canvas rectangle `min..max` whole, centred, in a drawing area
    /// `size` physical pixels.
    pub fn fit(min: [f64; 2], max: [f64; 2], size: [f64; 2]) -> Self {
        let zoom = (size[0] / (max[0] - min[0])).min(size[1] / (max[1] - min[1])) * FIT_SHARE;
        Self { center: [(min[0] + max[0]) / 2.0, (min[1] + max[1]) / 2.0], zoom }.clamped(size)
    }

    /// The shallowest zoom for a drawing area `size` physical pixels: the canvas's full height
    /// fills it, as on a web map. Sideways the world repeats, so there is no width limit.
    pub fn min_zoom(size: [f64; 2]) -> f64 {
        size[1] / f64::from(CANVAS)
    }

    /// This camera with its centre in the first copy of the world, `0..CANVAS` across.
    pub fn wrapped(self) -> Self {
        Self { center: [self.center[0].rem_euclid(f64::from(CANVAS)), self.center[1]], ..self }
    }

    /// This camera within the player's limits in a drawing area `size`: zoomed between
    /// [`Camera::min_zoom`] and the deepest zoom, centred in the first copy of the world, and
    /// far enough from the top and bottom edges that nothing past them shows.
    pub fn clamped(self, size: [f64; 2]) -> Self {
        let canvas = f64::from(CANVAS);
        let zoom = self.zoom.clamp(Self::min_zoom(size), MAX_ZOOM);
        let half = size[1] / 2.0 / zoom;
        // max then min, not clamp: rounding can put `half` a hair past the middle.
        let y = self.center[1].max(half).min(canvas - half);
        Self { center: [self.center[0].rem_euclid(canvas), y], zoom }
    }

    /// The physical pixel (from the area's top left) where canvas point `p` lands.
    pub fn screen(&self, p: [f64; 2], size: [f64; 2]) -> [f64; 2] {
        [0, 1].map(|i| (p[i] - self.center[i]) * self.zoom + size[i] / 2.0)
    }

    /// The canvas point under physical pixel `s`.
    pub fn canvas(&self, s: [f64; 2], size: [f64; 2]) -> [f64; 2] {
        [0, 1].map(|i| (s[i] - size[i] / 2.0) / self.zoom + self.center[i])
    }

    /// Move the view with a drag of `delta` physical pixels in a drawing area `size`: past
    /// the antimeridian into the other side of the world, and vertically no further than the
    /// canvas's edge.
    pub fn pan(&mut self, delta: [f64; 2], size: [f64; 2]) {
        let center = [0, 1].map(|i| self.center[i] - delta[i] / self.zoom);
        *self = Self { center, ..*self }.clamped(size);
    }

    /// Zoom by `factor`, keeping the canvas point under physical pixel `at` where it is,
    /// unless that would show past the canvas's top or bottom edge.
    pub fn zoom_at(&mut self, factor: f64, at: [f64; 2], size: [f64; 2]) {
        let before = self.canvas(at, size);
        self.zoom = (self.zoom * factor).clamp(Self::min_zoom(size), MAX_ZOOM);
        let after = self.canvas(at, size);
        let center = [0, 1].map(|i| self.center[i] + before[i] - after[i]);
        *self = Self { center, ..*self }.clamped(size);
    }

    /// The canvas rectangle in view, unwrapped, as column and row ranges.
    pub fn visible(&self, size: [f64; 2]) -> (Range<f64>, Range<f64>) {
        let [x0, y0] = self.canvas([0.0, 0.0], size);
        let [x1, y1] = self.canvas(size, size);
        (x0..x1, y0..y1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zooming_keeps_the_point_under_the_cursor() {
        let size = [1600.0, 900.0];
        let mut camera = Camera::fit([1_032_000.0, 700_000.0], [1_042_000.0, 710_000.0], size);
        let cursor = [1210.0, 133.0];
        let under = camera.canvas(cursor, size);
        camera.zoom_at(37.5, cursor, size);
        let still = camera.canvas(cursor, size);
        assert!((under[0] - still[0]).abs() < 1e-6 && (under[1] - still[1]).abs() < 1e-6);
    }

    #[test]
    fn zooming_out_stops_where_the_canvas_fills_the_height() {
        let size = [1600.0, 900.0];
        let mut camera = Camera::fit([0.0, 0.0], [f64::from(CANVAS); 2], size);
        camera.zoom_at(0.001, [800.0, 100.0], size);
        let (_, y) = camera.visible(size);
        assert!((y.start - 0.0).abs() < 1e-6 && (y.end - f64::from(CANVAS)).abs() < 1e-6, "{y:?}");
    }

    #[test]
    fn panning_never_shows_past_the_top_or_bottom() {
        let size = [1600.0, 900.0];
        let mut camera = Camera { center: [1_000_000.0, 100_000.0], zoom: 0.01 };
        camera.pan([0.0, 1e9], size);
        assert!(camera.visible(size).1.start >= 0.0);
        camera.pan([0.0, -1e9], size);
        assert!(camera.visible(size).1.end <= f64::from(CANVAS) + 1e-6);
    }

    #[test]
    fn fit_shows_the_whole_area() {
        let size = [1600.0, 900.0];
        let (min, max) = ([1_032_000.0, 700_000.0], [1_042_000.0, 710_000.0]);
        let (x, y) = Camera::fit(min, max, size).visible(size);
        assert!(x.start < min[0] && x.end > max[0] && y.start < min[1] && y.end > max[1]);
    }
}
