//! Requests from the page around the player, such as the web app's place search through the
//! wasm bindings ([`crate::web`]). The app takes them each frame.

use std::cell::RefCell;

use eframe::egui;
use wpa_pyramid::{CANVAS, PAGE};

use crate::camera::Camera;

/// A web map's tile side in CSS pixels at its zoom levels. A Wplace tile is slippy tile 11/x/y,
/// so at web-map zoom 11 one tile (one page, [`PAGE`] canvas pixels) spans this many.
const MAP_TILE: f64 = 512.0;
const TILE_ZOOM: f64 = 11.0;

/// Fly to a place: `lat`/`lng` in degrees, `zoom` a web-map zoom level as in Wplace's own
/// links; `animate` false jumps there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlyTo {
    pub lat: f64,
    pub lng: f64,
    pub zoom: f64,
    pub animate: bool,
}

impl FlyTo {
    /// The camera showing this place, with `ppp` physical pixels per CSS pixel.
    pub fn camera(&self, ppp: f64) -> Camera {
        let canvas = f64::from(CANVAS);
        let x = (self.lng + 180.0) / 360.0 * canvas;
        let y = (1.0 - self.lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0 * canvas;
        let zoom = ppp * MAP_TILE * (self.zoom - TILE_ZOOM).exp2() / f64::from(PAGE);
        Camera {
            center: [x, y.clamp(0.0, canvas)],
            zoom,
        }
        .clamped()
    }
}

thread_local! {
    static PENDING: RefCell<Option<FlyTo>> = const { RefCell::new(None) };
    static WAKE: RefCell<Option<egui::Context>> = const { RefCell::new(None) };
}

/// Ask the player to fly to `target`, replacing any request it hasn't taken yet.
pub fn fly_to(target: FlyTo) {
    PENDING.set(Some(target));
    WAKE.with_borrow(|ctx| ctx.as_ref().map(egui::Context::request_repaint));
}

/// The request waiting, if any; the app takes it once it can draw.
pub(crate) fn take() -> Option<FlyTo> {
    PENDING.take()
}

/// Wake the player's UI on `ctx` when a request arrives.
pub(crate) fn attach(ctx: &egui::Context) {
    WAKE.set(Some(ctx.clone()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_lands_on_its_wplace_tile() {
        // Paris is in slippy tile 11/1037/704, so in Wplace tile (1037, 704).
        let camera = FlyTo {
            lat: 48.8566,
            lng: 2.3522,
            zoom: 11.0,
            animate: false,
        }
        .camera(1.0);
        let tile = camera.center.map(|v| (v / f64::from(PAGE)).floor());
        assert_eq!(tile, [1037.0, 704.0]);
    }

    #[test]
    fn at_zoom_eleven_a_tile_spans_a_web_map_tile() {
        let camera = FlyTo {
            lat: 0.0,
            lng: 0.0,
            zoom: 11.0,
            animate: false,
        }
        .camera(2.0);
        assert!((camera.zoom * f64::from(PAGE) - 2.0 * MAP_TILE).abs() < 1e-9);
    }
}
