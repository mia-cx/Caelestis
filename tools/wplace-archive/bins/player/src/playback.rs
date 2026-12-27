//! The playback clock: where in the timelapse the player is, which way it plays, and how
//! fast. Speed is archive time per second of viewing, so time on screen stays honest.

/// The speeds offered in the speed menu and stepped through with [ and ], slowest first, in
/// archive milliseconds per second. Any speed in [`SLOWEST`]..=[`FASTEST`] plays.
pub const SPEEDS: [f64; 6] = [1_000.0, 60_000.0, 600_000.0, 3_600_000.0, 21_600_000.0, 86_400_000.0];
const DEFAULT_SPEED: f64 = 3_600_000.0;
/// Real time: the archive records no finer than a second.
pub const SLOWEST: f64 = 1_000.0;
/// A year a second.
pub const FASTEST: f64 = 365.0 * 86_400_000.0;

/// Units a speed is written in: a short name's suffix, its milliseconds, and the long name's.
const UNITS: [(&str, f64, &str); 4] = [("d", 86_400_000.0, "day/s"), ("h", 3_600_000.0, "h/s"), ("m", 60_000.0, "min/s"), ("s", 1_000.0, "× real time")];

/// The speed `text` names, as a number and a unit of archive time per second: `30s`, `45m`,
/// `2h`, `1.5 days`, `1w`, or `30×` for times real time. Within [`SLOWEST`]..=[`FASTEST`];
/// None when it names none.
pub fn parse_speed(text: &str) -> Option<f64> {
    let text = text.trim().trim_end_matches("/s").trim().to_lowercase();
    let split = text.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let unit_ms = match unit.trim() {
        "s" | "sec" | "secs" | "second" | "seconds" | "x" | "×" => 1_000.0,
        "m" | "min" | "mins" | "minute" | "minutes" => 60_000.0,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000.0,
        "d" | "day" | "days" => 86_400_000.0,
        "w" | "wk" | "week" | "weeks" => 7.0 * 86_400_000.0,
        _ => return None,
    };
    let speed = number.parse::<f64>().ok()? * unit_ms;
    (SLOWEST..=FASTEST).contains(&speed).then_some(speed)
}

/// `speed` in the largest unit it fills: the number and its unit's entry in [`UNITS`].
fn in_units(speed: f64) -> (String, &'static (&'static str, f64, &'static str)) {
    let unit = UNITS.iter().find(|(_, ms, _)| speed >= *ms).unwrap_or(&UNITS[UNITS.len() - 1]);
    let number = format!("{:.2}", speed / unit.1);
    (number.trim_end_matches('0').trim_end_matches('.').to_string(), unit)
}

/// `speed` as the speed button and links write it: `1s`, `45m`, `1.5h`, `3d`.
pub fn short_name(speed: f64) -> String {
    let (number, (suffix, ..)) = in_units(speed);
    format!("{number}{suffix}")
}

/// `speed` in words: "Real time", "30× real time", "45 min/s", "1.5 h/s", "3 day/s".
pub fn name(speed: f64) -> String {
    if speed == SLOWEST {
        return "Real time".to_string();
    }
    let (number, (.., long)) = in_units(speed);
    if long.starts_with('×') { format!("{number}{long}") } else { format!("{number} {long}") }
}
/// Seconds of viewing whose segments are fetched ahead of the playhead, on top of how long a
/// fetch takes: room for a slow read or two without the playhead catching up.
const LEAD_SECONDS: f64 = 2.0;
/// Seconds of viewing a looping span holds on its last moment before it starts over, so the
/// art it ends on can be seen.
pub const LOOP_HOLD: f64 = 1.5;
/// The span a loop covers when its start isn't named.
const DEFAULT_SPAN: f64 = 86_400_000.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Forward,
    Backward,
}

/// Which way the playhead moves and how much archive time ahead of it should be loaded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lead {
    /// Paused where it opened: the segment just after the playhead, for playing on. Many
    /// visits never move it, and the segments before it weigh as much as the view itself.
    Opened,
    /// Paused, scrubbing or seeking: the segments just before and after the playhead.
    Still,
    /// Playing: the segments the playhead enters within this many archive milliseconds.
    Ahead(Direction, u64),
}

impl Lead {
    /// Whether the playhead stands still, wherever it may go next.
    pub fn still(self) -> bool {
        !matches!(self, Lead::Ahead(..))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Playback {
    /// Unix milliseconds, within `start..=end`.
    pub t: f64,
    pub start: f64,
    pub end: f64,
    pub playing: bool,
    pub direction: Direction,
    /// Archive milliseconds per second of viewing, within [`SLOWEST`]..=[`FASTEST`].
    pub speed: f64,
    /// The stretch of the timeline playback loops, Unix milliseconds within `start..=end`;
    /// without one it plays the whole timeline and stops at its end.
    pub span: Option<[f64; 2]>,
    /// Seconds of viewing left on the loop's last moment before it starts over.
    hold: f64,
    /// Whether the playhead jumped, rather than played on, since [`Playback::take_jump`].
    jumped: bool,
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
            span: None,
            hold: 0.0,
            jumped: false,
        }
    }

    /// Loop `from`..`to` (Unix milliseconds) from its start: playing past either end holds
    /// there for [`LOOP_HOLD`] and starts over, and seeks stay inside. Without `to` it ends
    /// at the newest moment; without `from`, a day before `to`. Both are kept within the
    /// timeline; a span outside it, or empty, is the day at the timeline's nearest end.
    pub fn set_span(&mut self, from: Option<f64>, to: Option<f64>) {
        let to = to.filter(|t| t.is_finite()).unwrap_or(self.end).clamp(self.start, self.end);
        let from = from.filter(|t| t.is_finite()).unwrap_or(to - DEFAULT_SPAN).clamp(self.start, to);
        let span = if from < to {
            [from, to]
        } else if to == self.start {
            [to, (to + DEFAULT_SPAN).min(self.end)]
        } else {
            [(to - DEFAULT_SPAN).max(self.start), to]
        };
        self.span = Some(span);
        self.t = span[0];
        self.hold = 0.0;
        self.jumped = true;
    }

    /// The timeline runs `start..=end` now, as when timelapses join or leave the chain: the
    /// span and the playhead stay within it.
    pub fn set_bounds(&mut self, start: f64, end: f64) {
        (self.start, self.end) = (start, end);
        self.span = self.span.map(|span| span.map(|t| t.clamp(start, end)));
        self.seek(self.t);
    }

    /// Where playback may go: the span it loops, or the whole timeline.
    pub fn bounds(&self) -> [f64; 2] {
        self.span.unwrap_or([self.start, self.end])
    }

    /// Archive milliseconds per second of viewing, negative when playing backward.
    pub fn rate(&self) -> f64 {
        let rate = self.speed;
        if self.direction == Direction::Forward { rate } else { -rate }
    }

    /// What to load ahead of the playhead when a fetch takes `latency` seconds: while playing,
    /// the archive time it covers in [`LEAD_SECONDS`] plus `latency` of viewing at this speed.
    pub fn lead(&self, latency: f64) -> Lead {
        match self.playing {
            false => Lead::Still,
            true => Lead::Ahead(self.direction, (self.speed * (LEAD_SECONDS + latency)) as u64),
        }
    }

    /// Move the clock on by `seconds` of viewing. Playback stops at either end, or with a
    /// span, holds there and starts over.
    pub fn advance(&mut self, seconds: f64) {
        if !self.playing {
            return;
        }
        if self.hold > 0.0 {
            self.hold -= seconds;
            if self.hold <= 0.0 {
                self.start_over();
            }
            return;
        }
        self.move_to(self.t + seconds * self.rate());
        if self.t == self.end_ahead() {
            match self.span {
                Some(_) => self.hold = LOOP_HOLD,
                None => self.playing = false,
            }
        }
    }

    /// Jump to `t`, kept within the span, or else the timelapse.
    pub fn seek(&mut self, t: f64) {
        self.move_to(t);
        self.jumped = true;
    }

    /// Whether the playhead jumped since this was last asked.
    pub fn take_jump(&mut self) -> bool {
        std::mem::take(&mut self.jumped)
    }

    fn move_to(&mut self, t: f64) {
        let [from, to] = self.bounds();
        self.t = t.clamp(from, to);
        self.hold = 0.0;
    }

    /// Jump by `seconds` of viewing at the current speed: backward for negative seconds,
    /// whichever way playback runs.
    pub fn skip(&mut self, seconds: f64) {
        self.seek(self.t + seconds * self.speed);
    }

    /// Play in `direction`. Asked again while already playing that way, play at the next
    /// faster speed in [`SPEEDS`], like J and L in a video editor.
    pub fn play(&mut self, direction: Direction) {
        if self.playing && self.direction == direction {
            self.faster();
            return;
        }
        self.direction = direction;
        self.start_playing();
    }

    /// Pause if playing in `direction`, otherwise play that way at the same speed: Space
    /// forward and Shift+Space backward.
    pub fn play_or_pause(&mut self, direction: Direction) {
        if self.playing && self.direction == direction {
            self.playing = false;
        } else {
            self.direction = direction;
            self.start_playing();
        }
    }

    /// Pause, or play on in the same direction.
    pub fn toggle(&mut self) {
        if self.playing {
            self.playing = false;
        } else {
            self.start_playing();
        }
    }

    /// The next slower speed in [`SPEEDS`], from any speed; the slowest stays.
    pub fn slower(&mut self) {
        self.speed = SPEEDS.iter().rev().copied().find(|&s| s < self.speed).unwrap_or(self.speed);
    }

    /// The next faster speed in [`SPEEDS`], from any speed; the fastest stays.
    pub fn faster(&mut self) {
        self.speed = SPEEDS.iter().copied().find(|&s| s > self.speed).unwrap_or(self.speed);
    }

    /// Play at `speed` archive milliseconds per second, kept within [`SLOWEST`]..=[`FASTEST`].
    pub fn set_speed(&mut self, speed: f64) {
        if speed.is_finite() {
            self.speed = speed.clamp(SLOWEST, FASTEST);
        }
    }

    /// Start playing; from the far end when already at the end playback heads for, unless
    /// paused while holding there, which finishes the hold first.
    fn start_playing(&mut self) {
        if self.hold <= 0.0 && self.t == self.end_ahead() {
            self.start_over();
        }
        self.playing = true;
    }

    /// Back to the end playback heads away from.
    fn start_over(&mut self) {
        let [from, to] = self.bounds();
        self.t = if self.direction == Direction::Forward { from } else { to };
        self.jumped = true;
        self.hold = 0.0;
    }

    /// The end playback is heading for.
    fn end_ahead(&self) -> f64 {
        let [from, to] = self.bounds();
        if self.direction == Direction::Forward { to } else { from }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: f64 = 3_600_000.0;

    fn day() -> Playback {
        Playback::new(0, 24 * HOUR as u64)
    }

    /// Playing on isn't a jump; a seek and a loop starting over are, each told once.
    #[test]
    fn only_jumps_are_told_as_jumps() {
        let mut p = day();
        p.set_span(Some(2.0 * HOUR), Some(4.0 * HOUR));
        assert!(p.take_jump());
        p.toggle();
        p.advance(1.0);
        assert!(!p.take_jump());
        p.advance(1.0);
        assert_eq!((p.t, p.take_jump()), (4.0 * HOUR, false), "holding on the last moment");
        p.advance(LOOP_HOLD);
        assert_eq!((p.t, p.take_jump(), p.take_jump()), (2.0 * HOUR, true, false));
        p.seek(3.0 * HOUR);
        assert!(p.take_jump());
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
        assert_eq!(p.rate(), HOUR);
        p.play(Direction::Forward);
        assert_eq!(p.rate(), 6.0 * HOUR);
        p.play(Direction::Backward);
        assert_eq!(p.rate(), -6.0 * HOUR);
        for _ in 0..10 {
            p.play(Direction::Backward);
        }
        assert_eq!(p.speed, 24.0 * HOUR);
    }

    /// Criterion: Space and Shift+Space each play their way, pause when pressed again while
    /// playing that way, and turn playback round without changing the speed.
    #[test]
    fn space_plays_forward_and_shift_space_backward_and_again_pauses() {
        let mut p = day();
        p.seek(12.0 * HOUR);
        p.play_or_pause(Direction::Forward);
        assert_eq!((p.playing, p.rate()), (true, HOUR));
        p.play_or_pause(Direction::Forward);
        assert!(!p.playing, "pressed again: paused");
        p.play_or_pause(Direction::Backward);
        assert_eq!((p.playing, p.rate()), (true, -HOUR));
        p.play_or_pause(Direction::Forward);
        assert_eq!((p.playing, p.rate()), (true, HOUR), "turned round, same speed");
        p.play_or_pause(Direction::Forward);
        assert!(!p.playing);
    }

    /// A speed of the viewer's own steps to the nearest offered one either way.
    #[test]
    fn any_speed_plays_and_steps_to_the_offered_ones() {
        let mut p = day();
        p.set_speed(2.0 * HOUR);
        p.toggle();
        p.seek(0.0);
        p.advance(1.5);
        assert_eq!(p.t, 3.0 * HOUR);
        p.faster();
        assert_eq!(p.speed, 6.0 * HOUR);
        p.set_speed(2.0 * HOUR);
        p.slower();
        assert_eq!(p.speed, HOUR);
        p.set_speed(f64::INFINITY);
        assert_eq!(p.speed, HOUR, "a speed that isn't one is ignored");
        p.set_speed(1.0);
        assert_eq!(p.speed, SLOWEST);
    }

    #[test]
    fn speeds_read_and_write_as_a_number_and_a_unit() {
        for (text, speed) in [("2h", 2.0 * HOUR), ("45m", 45.0 * 60_000.0), (" 1.5 days ", 36.0 * HOUR), ("30×", 30_000.0), ("30x", 30_000.0), ("1w", 168.0 * HOUR), ("3 h/s", 3.0 * HOUR)] {
            assert_eq!(parse_speed(text), Some(speed), "{text}");
        }
        for text in ["", "2", "h", "2 parsecs", "0h", "-1h", "0.5s", "2y"] {
            assert_eq!(parse_speed(text), None, "{text}");
        }
        assert_eq!(short_name(SLOWEST), "1s");
        assert_eq!(short_name(90.0 * 60_000.0), "1.5h");
        assert_eq!(short_name(24.0 * HOUR), "1d");
        assert_eq!(parse_speed(&short_name(10.0 * 60_000.0)), Some(10.0 * 60_000.0));
        assert_eq!(name(SLOWEST), "Real time");
        assert_eq!(name(30_000.0), "30× real time");
        assert_eq!(name(HOUR), "1 h/s");
        assert_eq!(name(24.0 * HOUR), "1 day/s");
    }

    /// The loader keeps ahead of the playhead by a fixed stretch of viewing plus a fetch, so a
    /// faster speed or a slower network loads further ahead, in the direction of play.
    #[test]
    fn the_lead_covers_a_few_seconds_of_viewing_plus_a_fetch_at_the_current_speed() {
        let mut p = day();
        assert_eq!(p.lead(0.5), Lead::Still, "it opens paused");
        p.toggle();
        p.speed = HOUR;
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Forward, (2.5 * HOUR) as u64));
        assert_eq!(p.lead(2.0), Lead::Ahead(Direction::Forward, (4.0 * HOUR) as u64));
        p.speed = 24.0 * HOUR;
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Forward, (60.0 * HOUR) as u64));
        p.play(Direction::Backward);
        assert_eq!(p.lead(0.5), Lead::Ahead(Direction::Backward, (60.0 * HOUR) as u64));
        p.toggle();
        assert_eq!(p.lead(0.5), Lead::Still);
    }

    /// Criterion: an embed loops its span, holding on the last moment before starting over,
    /// and never plays or seeks outside it.
    #[test]
    fn a_span_loops_holding_on_its_last_moment_and_keeps_the_playhead_inside() {
        let mut p = day();
        p.set_span(Some(6.0 * HOUR), Some(12.0 * HOUR));
        assert_eq!((p.t, p.playing), (6.0 * HOUR, false), "it opens paused on the span's start");
        p.toggle();
        p.advance(7.0);
        assert_eq!((p.t, p.playing), (12.0 * HOUR, true), "the end holds, still playing");
        p.advance(LOOP_HOLD - 0.5);
        assert_eq!(p.t, 12.0 * HOUR);
        p.advance(0.5);
        assert_eq!(p.t, 6.0 * HOUR, "then it starts over");
        p.advance(1.0);
        assert_eq!(p.t, 7.0 * HOUR);
        p.seek(20.0 * HOUR);
        assert_eq!(p.t, 12.0 * HOUR);
        p.skip(-100.0);
        assert_eq!(p.t, 6.0 * HOUR);
    }

    /// Criterion: an embed scrolled away during the hold on its last moment holds there for the
    /// rest of it when it comes back, rather than starting over at once.
    #[test]
    fn a_hold_paused_part_way_finishes_when_playback_resumes() {
        let mut p = day();
        p.set_span(Some(6.0 * HOUR), Some(12.0 * HOUR));
        p.toggle();
        p.advance(7.0);
        p.advance(LOOP_HOLD - 0.5);
        p.toggle();
        p.toggle();
        assert_eq!(p.t, 12.0 * HOUR, "it resumes holding the last moment");
        p.advance(0.5);
        assert_eq!(p.t, 6.0 * HOUR, "then starts over");
    }

    #[test]
    fn a_span_without_ends_is_the_last_day_and_one_outside_the_timeline_its_nearest_day() {
        let mut p = Playback::new(0, 72 * HOUR as u64);
        for (from, to, span) in [
            (None, None, [48.0 * HOUR, 72.0 * HOUR]),
            (None, Some(30.0 * HOUR), [6.0 * HOUR, 30.0 * HOUR]),
            (Some(-5.0 * HOUR), Some(2.0 * HOUR), [0.0, 2.0 * HOUR]),
            (Some(60.0 * HOUR), Some(100.0 * HOUR), [60.0 * HOUR, 72.0 * HOUR]),
            (Some(80.0 * HOUR), Some(90.0 * HOUR), [48.0 * HOUR, 72.0 * HOUR]),
            (Some(-9.0 * HOUR), Some(-HOUR), [0.0, 24.0 * HOUR]),
            (Some(10.0 * HOUR), Some(5.0 * HOUR), [0.0, 5.0 * HOUR]),
        ] {
            p.set_span(from, to);
            assert_eq!(p.span, Some(span), "{from:?}..{to:?}");
        }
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
