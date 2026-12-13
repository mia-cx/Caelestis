//! Flying the camera to a place: the zooming-and-panning path of van Wijk and Nuij,
//! "Smooth and efficient zooming and panning" (2003), with the constants and easing
//! MapLibre's `flyTo` uses, so a flight here looks like one on a web map: it zooms out
//! enough to see both ends, pans, and zooms back in, at a speed that feels constant.

use wpa_pyramid::CANVAS;

use crate::camera::Camera;

/// The path's curvature: how far it zooms out. MapLibre's default.
const RHO: f64 = 1.42;
/// Path length per second. MapLibre's default `speed`.
const SPEED: f64 = 1.2;
/// The longest flight, in seconds, however far apart the ends are.
const MAX_SECONDS: f64 = 4.0;

/// A camera flight from one view to another over `seconds`.
#[derive(Clone, Debug)]
pub struct Flight {
    from: Camera,
    to: Camera,
    /// The view's longer side in physical pixels, which sets how far "zoomed out" is.
    side: f64,
    /// The path's length in van Wijk–Nuij units and the flight's duration.
    length: f64,
    pub seconds: f64,
}

impl Flight {
    /// A flight from `from` to `to` in a drawing area `size` physical pixels, the short way
    /// round the world: across the antimeridian when that is nearer.
    pub fn new(from: Camera, to: Camera, size: [f64; 2]) -> Self {
        let canvas = f64::from(CANVAS);
        let laps = ((to.center[0] - from.center[0]) / canvas).round();
        let to = Camera { center: [to.center[0] - laps * canvas, to.center[1]], ..to };
        let side = size[0].max(size[1]);
        let length = Path::new(&from, &to, side).length;
        Self { from, to, side, length, seconds: (length / SPEED).min(MAX_SECONDS) }
    }

    /// The camera `elapsed` seconds into the flight, centred in the first copy of the world;
    /// `to` once it is over.
    pub fn at(&self, elapsed: f64) -> Camera {
        if elapsed >= self.seconds || self.length == 0.0 {
            return self.to.wrapped();
        }
        let s = ease(elapsed / self.seconds) * self.length;
        let path = Path::new(&self.from, &self.to, self.side);
        let (along, width) = path.at(s);
        let center = [0, 1].map(|i| self.from.center[i] + (self.to.center[i] - self.from.center[i]) * along);
        Camera { center, zoom: self.side / width }.wrapped()
    }
}

/// The path in canvas units: `w0`/`w1` are the canvas widths in view at each end, `u1` the
/// distance between the centres.
struct Path {
    w0: f64,
    w1: f64,
    u1: f64,
    r0: f64,
    length: f64,
}

impl Path {
    fn new(from: &Camera, to: &Camera, side: f64) -> Self {
        let (w0, w1) = (side / from.zoom, side / to.zoom);
        let u1 = (to.center[0] - from.center[0]).hypot(to.center[1] - from.center[1]);
        let rho2 = RHO * RHO;
        // r(i): the path's parameter at each end (MapLibre's `r`).
        let r = |end: bool| {
            let (w, sign) = if end { (w1, -1.0) } else { (w0, 1.0) };
            let b = (w1 * w1 - w0 * w0 + sign * rho2 * rho2 * u1 * u1) / (2.0 * w * rho2 * u1);
            ((b * b + 1.0).sqrt() - b).ln()
        };
        if u1 < 1e-6 || !r(false).is_finite() || !r(true).is_finite() {
            // Only zooming: a straight exponential zoom.
            return Self { w0, w1, u1: 0.0, r0: 0.0, length: (w1 / w0).ln().abs() / RHO };
        }
        let r0 = r(false);
        Self { w0, w1, u1, r0, length: (r(true) - r0) / RHO }
    }

    /// At `s` along the path: the share of the way between the centres, and the canvas width
    /// in view.
    fn at(&self, s: f64) -> (f64, f64) {
        if self.u1 == 0.0 {
            let k = if self.w1 < self.w0 { -1.0 } else { 1.0 };
            return (1.0, self.w0 * (k * RHO * s).exp());
        }
        let (r0, rho2) = (self.r0, RHO * RHO);
        let u = self.w0 * (r0.cosh() * (RHO * s + r0).tanh() - r0.sinh()) / rho2;
        let w = self.w0 * r0.cosh() / (RHO * s + r0).cosh();
        (u / self.u1, w)
    }
}

/// CSS `ease`, `cubic-bezier(0.25, 0.1, 0.25, 1)`, MapLibre's default easing.
fn ease(t: f64) -> f64 {
    const X1: f64 = 0.25;
    const Y1: f64 = 0.1;
    const X2: f64 = 0.25;
    const Y2: f64 = 1.0;
    let bezier = |p1: f64, p2: f64, u: f64| 3.0 * p1 * u * (1.0 - u).powi(2) + 3.0 * p2 * u * u * (1.0 - u) + u.powi(3);
    // Find the curve parameter whose x is `t` by bisection: x rises monotonically.
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..40 {
        let mid = (lo + hi) / 2.0;
        if bezier(X1, X2, mid) < t { lo = mid } else { hi = mid }
    }
    bezier(Y1, Y2, (lo + hi) / 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: [f64; 2] = [1600.0, 900.0];

    fn close(a: Camera, b: Camera) -> bool {
        (a.center[0] - b.center[0]).abs() < 1e-3
            && (a.center[1] - b.center[1]).abs() < 1e-3
            && (a.zoom / b.zoom - 1.0).abs() < 1e-9
    }

    #[test]
    fn a_flight_starts_and_ends_at_its_cameras() {
        let from = Camera { center: [1_040_000.0, 700_000.0], zoom: 0.01 };
        let to = Camera { center: [1_800_000.0, 800_000.0], zoom: 2.0 };
        let flight = Flight::new(from, to, SIZE);
        assert!(close(flight.at(0.0), from));
        assert!(close(flight.at(flight.seconds), to));
        assert!(close(flight.at(flight.seconds + 1.0), to));
    }

    #[test]
    fn a_long_flight_zooms_out_to_see_both_ends_on_the_way() {
        let from = Camera { center: [1_000_000.0, 700_000.0], zoom: 2.0 };
        let to = Camera { center: [1_900_000.0, 900_000.0], zoom: 2.0 };
        let flight = Flight::new(from, to, SIZE);
        let widest = (0..=100).map(|i| flight.at(flight.seconds * f64::from(i) / 100.0).zoom).fold(f64::MAX, f64::min);
        // Both ends, 900,000 canvas pixels apart, fit the 1600 px view at about 0.0018.
        assert!(widest < 0.005, "zoomed out to {widest}");
        let progress: Vec<f64> = (0..=10).map(|i| flight.at(flight.seconds * f64::from(i) / 10.0).center[0]).collect();
        assert!(progress.windows(2).all(|w| w[1] >= w[0]), "pans one way: {progress:?}");
    }

    #[test]
    fn zooming_in_place_only_zooms() {
        let from = Camera { center: [1_000_000.0, 700_000.0], zoom: 0.01 };
        let to = Camera { zoom: 4.0, ..from };
        let flight = Flight::new(from, to, SIZE);
        let zooms: Vec<f64> = (0..=10).map(|i| flight.at(flight.seconds * f64::from(i) / 10.0).zoom).collect();
        assert!(zooms.windows(2).all(|w| w[1] >= w[0]), "zooms in steadily: {zooms:?}");
        assert!(flight.at(flight.seconds / 2.0).center == from.center);
    }

    #[test]
    fn flights_take_longer_the_further_they_go_up_to_a_limit() {
        let from = Camera { center: [1_000_000.0, 700_000.0], zoom: 2.0 };
        let near = Flight::new(from, Camera { center: [1_002_000.0, 700_000.0], ..from }, SIZE);
        let far = Flight::new(from, Camera { center: [1_900_000.0, 700_000.0], ..from }, SIZE);
        assert!(near.seconds < far.seconds);
        assert!(far.seconds <= MAX_SECONDS);
    }

    /// From Alaska to Kamchatka a flight crosses the antimeridian, not the whole world, and
    /// lands on the place as named.
    #[test]
    fn a_flight_takes_the_short_way_across_the_antimeridian() {
        let canvas = f64::from(CANVAS);
        let from = Camera { center: [canvas - 50_000.0, 500_000.0], zoom: 0.01 };
        let to = Camera { center: [40_000.0, 520_000.0], zoom: 0.01 };
        let flight = Flight::new(from, to, SIZE);
        let near_the_edge = |camera: Camera| camera.center[0] < 60_000.0 || camera.center[0] > canvas - 60_000.0;
        assert!((0..=20).all(|i| near_the_edge(flight.at(flight.seconds * f64::from(i) / 20.0))));
        assert!(close(flight.at(flight.seconds), to));
    }

    #[test]
    fn ease_runs_from_zero_to_one() {
        assert!(ease(0.0).abs() < 1e-9 && (ease(1.0) - 1.0).abs() < 1e-9);
        assert!(ease(0.5) > 0.5, "eases out: {}", ease(0.5));
    }
}
