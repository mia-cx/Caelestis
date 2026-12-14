//! The playback clock: where in the timelapse the player is, which way it plays, and how
//! fast. Speed is archive time per second of viewing, so time on screen stays honest.

/// Playback speeds, slowest first: archive milliseconds per second, their names, and the
/// short names the speed button shows.
pub const SPEEDS: [(f64, &str, &str); 6] = [
    (1_000.0, "Real time", "1×"),
    (60_000.0, "1 min/s", "1m"),
    (600_000.0, "10 min/s", "10m"),
    (3_600_000.0, "1 h/s", "1h"),
    (21_600_000.0, "6 h/s", "6h"),
    (86_400_000.0, "1 day/s", "1d"),
];
const DEFAULT_SPEED: usize = 3;
/// Seconds of viewing whose segments are fetched ahead of the playhead, on top of how long a
/// fetch takes: room for a slow read or two without the playhead catching up.
const LEAD_SECONDS: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Forward,
    Backward,
}

/// Which way the playhead moves and how much archive time ahead of it should be loaded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lead {
    /// Paused, scrubbing or seeking: the segments just before and after the playhead.
    Still,
    /// Playing: the segments the playhead enters within this many archive milliseconds.
    Ahead(Direction, u64),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Playback {
    /// Unix milliseconds, within `start..=end`.
    pub t: f64,
    pub start: f64,
    pub end: f64,
    pub playing: bool,
    pub direction: Direction,
    /// An index into [`SPEEDS`].
    pub speed: usize,
}

impl Playback {
    /// Paused at `end`, the newest moment published; playing forward starts over from `start`.
    pub fn new(start: u64, end: u64) -> Self {
        Self {
            t: end as f64,
            start: start as f64,
            end: end as f64,
            playing: false,
            direction: Direction::Forward,
            speed: DEFAULT_SPEED,
        }
    }

    /// Archive milliseconds per second of viewing, negative when playing backward.
    pub fn rate(&self) -> f64 {
        let rate = SPEEDS[self.speed].0;
        if self.direction == Direction::Forward { rate } else { -rate }
    }

    /// What to load ahead of the playhead when a fetch takes `latency` seconds: while playing,
    /// the archive time it covers in [`LEAD_SECONDS`] plus `latency` of viewing at this speed.
    pub fn lead(&self, latency: f64) -> Lead {
        match self.playing {
            false => Lead::Still,
            true => Lead::Ahead(self.direction, (SPEEDS[self.speed].0 * (LEAD_SECONDS + latency)) as u64),
        }
    }

    /// Move the clock on by `seconds` of viewing. Playback stops at either end.
    pub fn advance(&mut self, seconds: f64) {
        if !self.playing {
            return;
        }
        self.seek(self.t + seconds * self.rate());
        if self.t == self.end_ahead() {
            self.playing = false;
        }
    }

    /// Jump to `t`, kept within the timelapse.
    pub fn seek(&mut self, t: f64) {
        self.t = t.clamp(self.start, self.end);
    }

    /// Jump by `seconds` of viewing at the current speed: backward for negative seconds,
    /// whichever way playback runs.
    pub fn skip(&mut self, seconds: f64) {
        self.seek(self.t + seconds * SPEEDS[self.speed].0);
    }

    /// Play in `direction`. Asked again while already playing that way, play one speed
    /// faster, like J and L in a video editor.
    pub fn play(&mut self, direction: Direction) {
        if self.playing && self.direction == direction {
            self.speed = (self.speed + 1).min(SPEEDS.len() - 1);
            return;
        }
        self.direction = direction;
        self.start_playing();
    }

    /// Pause, or play on in the same direction.
    pub fn toggle(&mut self) {
        if self.playing {
            self.playing = false;
        } else {
            self.start_playing();
        }
    }

    pub fn slower(&mut self) {
        self.speed = self.speed.saturating_sub(1);
    }

    pub fn faster(&mut self) {
        self.speed = (self.speed + 1).min(SPEEDS.len() - 1);
    }

    /// Start playing; from the far end when already at the end playback heads for.
    fn start_playing(&mut self) {
        if self.t == self.end_ahead() {
            self.t = if self.direction == Direction::Forward { self.start } else { self.end };
        }
        self.playing = true;
    }

    /// The end playback is heading for.
    fn end_ahead(&self) -> f64 {
        if self.direction == Direction::Forward { self.end } else { self.start }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: f64 = 3_600_000.0;

    fn day() -> Playback {
        Playback::new(0, 24 * HOUR as u64)
    }

    #[test]
    fn it_opens_paused_on_the_newest_moment() {
        let mut p = day();
        p.advance(10.0);
        assert_eq!((p.t, p.playing), (24.0 * HOUR, false));
    }

    #[test]
    fn playing_backward_runs_the_clock_back_and_stops_at_the_start() {
        let mut p = day();
        p.seek(2.0 * HOUR);
        p.play(Direction::Backward);
        p.advance(1.0);
        assert_eq!(p.t, HOUR);
        p.advance(5.0);
        assert_eq!((p.t, p.playing), (0.0, false));
    }

    #[test]
    fn playing_again_at_an_end_starts_over_from_the_other_end() {
        let mut p = day();
        p.advance(100.0);
        assert_eq!((p.t, p.playing), (24.0 * HOUR, false));
        p.toggle();
        assert_eq!((p.t, p.playing), (0.0, true));

        p.play(Direction::Backward);
        assert_eq!((p.t, p.playing), (24.0 * HOUR, true));
    }

    #[test]
    fn asking_for_the_same_direction_again_speeds_up_and_switching_keeps_the_speed() {
        let mut p = day();
        p.seek(12.0 * HOUR);
        p.play(Direction::Forward);
        assert_eq!(p.rate(), SPEEDS[DEFAULT_SPEED].0);
        p.play(Direction::Forward);
        assert_eq!(p.rate(), SPEEDS[DEFAULT_SPEED + 1].0);
        p.play(Direction::Backward);
        assert_eq!(p.rate(), -SPEEDS[DEFAULT_SPEED + 1].0);
        for _ in 0..10 {
            p.play(Direction::Backward);
        }
        assert_eq!(p.speed, SPEEDS.len() - 1);
    }

    /// The loader keeps ahead of the playhead by a fixed stretch of viewing plus a fetch, so a
    /// faster speed or a slower network loads further ahead, in the direction of play.
    #[test]
    fn the_lead_covers_a_few_seconds_of_viewing_plus_a_fetch_at_the_current_speed() {
        let mut p = day();
        assert_eq!(p.lead(0.5), Lead::Still, "it opens paused");
        p.toggle();
        p.speed = 3; // 1 h/s
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Forward, (2.5 * HOUR) as u64));
        assert_eq!(p.lead(2.0), Lead::Ahead(Direction::Forward, (4.0 * HOUR) as u64));
        p.speed = SPEEDS.len() - 1; // 1 day/s
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Forward, (60.0 * HOUR) as u64));
        p.play(Direction::Backward);
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Backward, (60.0 * HOUR) as u64));
        p.toggle();
        assert_eq!(p.lead(0.5), Lead::Still);
    }

    #[test]
    fn skipping_moves_by_viewing_seconds_and_stays_inside() {
        let mut p = day();
        p.seek(5.0 * HOUR);
        p.skip(-2.0);
        assert_eq!(p.t, 3.0 * HOUR);
        p.skip(-10.0);
        assert_eq!(p.t, 0.0);
    }
}
