//! Where a web map's link points on the canvas: a place as Wplace's links name it, and the
//! camera that shows it.

use wpa_pyramid::{CANVAS, PAGE};

use crate::camera::Camera;

/// A web map's tile side in CSS pixels at its zoom levels. A Wplace tile is slippy tile 11/x/y,
/// so at web-map zoom 11 one tile (one page, [`PAGE`] canvas pixels) spans this many.
const MAP_TILE: f64 = 512.0;
const TILE_ZOOM: f64 = 11.0;

/// A view of the map as a web map names it, as in Wplace's own links: `lat`/`lng` in degrees
/// at the centre, and a web-map `zoom` level.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub lat: f64,
    pub lng: f64,
    pub zoom: f64,
}

impl Place {
    /// The camera showing this place, with `ppp` physical pixels per CSS pixel; the app keeps
    /// it within its limits.
    pub fn camera(&self, ppp: f64) -> Camera {
        let canvas = f64::from(CANVAS);
        let x = (self.lng + 180.0) / 360.0 * canvas;
        let y = (1.0 - self.lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0 * canvas;
        let zoom = ppp * MAP_TILE * (self.zoom - TILE_ZOOM).exp2() / f64::from(PAGE);
        Camera { center: [x, y.clamp(0.0, canvas)], zoom }
    }

    /// The place `camera` shows, with `ppp` physical pixels per CSS pixel: the inverse of
    /// [`Place::camera`], with `lng` in `-180..180`.
    pub fn of(camera: &Camera, ppp: f64) -> Self {
        let canvas = f64::from(CANVAS);
        let [x, y] = camera.wrapped().center;
        let lat = (std::f64::consts::PI * (1.0 - 2.0 * y / canvas)).sinh().atan().to_degrees();
        let zoom = TILE_ZOOM + (camera.zoom * f64::from(PAGE) / (ppp * MAP_TILE)).log2();
        Self { lat, lng: x / canvas * 360.0 - 180.0, zoom }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_lands_on_its_wplace_tile() {
        // Paris is in slippy tile 11/1037/704, so in Wplace tile (1037, 704).
        let camera = Place { lat: 48.8566, lng: 2.3522, zoom: 11.0 }.camera(1.0);
        let tile = camera.center.map(|v| (v / f64::from(PAGE)).floor());
        assert_eq!(tile, [1037.0, 704.0]);
    }

    #[test]
    fn at_zoom_eleven_a_tile_spans_a_web_map_tile() {
        let camera = Place { lat: 0.0, lng: 0.0, zoom: 11.0 }.camera(2.0);
        assert!((camera.zoom * f64::from(PAGE) - 2.0 * MAP_TILE).abs() < 1e-9);
    }

    /// The page reads back the place it set, so a link's view survives a reload, and the
    /// basemap lands where the player looks.
    #[test]
    fn a_camera_names_the_place_that_made_it() {
        for (place, ppp) in [
            (Place { lat: 52.53627, lng: 13.44727, zoom: 12.0 }, 1.0),
            (Place { lat: -33.8568, lng: 151.2153, zoom: 16.5 }, 2.0),
            (Place { lat: 64.1, lng: -21.9, zoom: 3.25 }, 1.5),
        ] {
            let back = Place::of(&place.camera(ppp), ppp);
            assert!((back.lat - place.lat).abs() < 1e-9, "{back:?} for {place:?}");
            assert!((back.lng - place.lng).abs() < 1e-9, "{back:?} for {place:?}");
            assert!((back.zoom - place.zoom).abs() < 1e-9, "{back:?} for {place:?}");
        }
    }

    /// A camera panned past the antimeridian still names a longitude a web map takes.
    #[test]
    fn past_the_antimeridian_the_longitude_wraps() {
        let canvas = f64::from(CANVAS);
        let camera = Camera { center: [canvas + canvas / 4.0, canvas / 2.0], zoom: 0.01 };
        let place = Place::of(&camera, 1.0);
        assert!((place.lng - -90.0).abs() < 1e-9 && place.lat.abs() < 1e-9, "{place:?}");
    }
}
