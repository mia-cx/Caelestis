//! Panning that carries on after the pointer lets go of a moving map and slows under
//! friction, as web maps (and Wplace) do: the drag's speed over its last moments keeps
//! moving the view, decaying exponentially, until it is too slow to see.

use std::collections::VecDeque;

/// The stretch at the end of a drag its speed is measured over, in seconds.
const SAMPLE_S: f64 = 0.1;
/// A drag whose pointer rested this long before letting go doesn't throw the map.
const STILL_S: f64 = 0.05;
/// How fast a throw slows: its speed falls by e every 1 / FRICTION seconds.
const FRICTION: f64 = 4.0;
/// Below this speed, in physical pixels a second, a throw stops.
const MIN_SPEED: f64 = 30.0;
/// The fastest throw, in physical pixels a second, so a flick can't fling the map away.
const MAX_SPEED: f64 = 6000.0;

#[derive(Default)]
pub struct Inertia {
    /// The drag's recent moves: when (seconds), over how long, and by how much (pixels).
    moves: VecDeque<(f64, f64, [f64; 2])>,
    /// The throw under way, in pixels a second.
    velocity: Option<[f64; 2]>,
}

impl Inertia {
    /// The pointer dragged the map by `delta` over the last `dt` seconds, at `now`.
    pub fn drag(&mut self, now: f64, dt: f64, delta: [f64; 2]) {
        self.velocity = None;
        self.moves.push_back((now, dt, delta));
        while self.moves.front().is_some_and(|&(t, _, _)| now - t > SAMPLE_S) {
            self.moves.pop_front();
        }
    }

    /// The pointer let go at `now`: throw the map on at the drag's speed, unless it had come
    /// to rest.
    pub fn release(&mut self, now: f64) {
        let moves = std::mem::take(&mut self.moves);
        let Some(&(last, _, _)) = moves.back() else { return };
        if now - last > STILL_S {
            return;
        }
        let span: f64 = moves.iter().map(|&(_, dt, _)| dt).sum();
        if span <= 0.0 {
            return;
        }
        let moved = moves.iter().fold([0.0, 0.0], |sum, &(_, _, d)| [sum[0] + d[0], sum[1] + d[1]]);
        let mut velocity = moved.map(|d| d / span);
        let speed = velocity[0].hypot(velocity[1]);
        if speed < MIN_SPEED {
            return;
        }
        if speed > MAX_SPEED {
            velocity = velocity.map(|v| v * MAX_SPEED / speed);
        }
        self.velocity = Some(velocity);
    }

    /// How far the throw moves the map over the next `dt` seconds, slowing it; `None` once it
    /// has stopped.
    pub fn step(&mut self, dt: f64) -> Option<[f64; 2]> {
        let velocity = self.velocity?;
        // The exact distance under exponential decay, so it doesn't depend on the frame rate.
        let decay = (-FRICTION * dt).exp();
        let moved = velocity.map(|v| v * (1.0 - decay) / FRICTION);
        let slowed = velocity.map(|v| v * decay);
        self.velocity = (slowed[0].hypot(slowed[1]) >= MIN_SPEED).then_some(slowed);
        Some(moved)
    }

    /// Stop any throw: a new drag, a zoom or a flight takes the camera.
    pub fn stop(&mut self) {
        self.velocity = None;
        self.moves.clear();
    }

    /// Whether a throw is moving the map.
    pub fn moving(&self) -> bool {
        self.velocity.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A drag of `per_frame` pixels a frame at 60 fps, ending at `end`.
    fn dragged(per_frame: [f64; 2], end: f64) -> Inertia {
        let mut inertia = Inertia::default();
        for i in (0..10).rev() {
            inertia.drag(end - f64::from(i) / 60.0, 1.0 / 60.0, per_frame);
        }
        inertia
    }

    fn distance(inertia: &mut Inertia, fps: f64) -> f64 {
        let mut total = 0.0;
        while let Some([x, y]) = inertia.step(1.0 / fps) {
            total += x.hypot(y);
        }
        total
    }

    #[test]
    fn a_thrown_map_carries_on_and_slows_to_a_stop() {
        let mut inertia = dragged([20.0, 0.0], 1.0);
        inertia.release(1.0);
        let first = inertia.step(1.0 / 60.0).unwrap();
        let second = inertia.step(1.0 / 60.0).unwrap();
        assert!(first[0] > second[0] && second[0] > 0.0, "slows: {first:?} {second:?}");
        // 1200 px/s decaying at FRICTION 4 travels about 1200 / 4 = 300 px in all.
        let rest = distance(&mut inertia, 60.0);
        assert!((first[0] + second[0] + rest - 300.0).abs() < 15.0);
        assert!(!inertia.moving());
    }

    #[test]
    fn a_throw_travels_as_far_whatever_the_frame_rate() {
        let (mut slow, mut fast) = (dragged([20.0, 0.0], 1.0), dragged([20.0, 0.0], 1.0));
        slow.release(1.0);
        fast.release(1.0);
        assert!((distance(&mut slow, 30.0) - distance(&mut fast, 144.0)).abs() < 5.0);
    }

    #[test]
    fn letting_go_of_a_resting_pointer_doesnt_throw() {
        let mut inertia = dragged([20.0, 0.0], 1.0);
        inertia.release(1.2);
        assert!(inertia.step(1.0 / 60.0).is_none());
    }

    #[test]
    fn a_slow_drag_doesnt_throw_and_a_flick_is_capped() {
        let mut slow = dragged([0.2, 0.0], 1.0);
        slow.release(1.0);
        assert!(!slow.moving());
        let mut flick = dragged([500.0, 0.0], 1.0);
        flick.release(1.0);
        let [x, _] = flick.step(1e-6).unwrap();
        assert!(x / 1e-6 <= MAX_SPEED + 1.0);
    }
}
