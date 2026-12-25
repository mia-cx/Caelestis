//! When work that can wait may run: taking in a decoded segment, or writing a whole page to the
//! graphics chip. Several landing together would make one long frame, so each asks first.

use std::cell::Cell;
use std::time::Duration;

use web_time::Instant;

/// How long into a frame another job may still start, a little over half of a 144 Hz refresh:
/// the rest is for drawing.
const START_WITHIN: Duration = Duration::from_millis(4);
/// On a slow machine a frame has room for one job, and one more for each this long since the
/// frame before it, up to [`MOST_JOBS`]. Counted by frames alone, the slower they came the
/// longer loading would take: a view of some forty jobs over a minute at a frame a second.
const JOB_EVERY: Duration = Duration::from_millis(100);
const MOST_JOBS: u32 = 4;
const MOST_STRIPS: u32 = 2;

thread_local! {
    /// When this frame began; none outside the player's own frames, where nothing waits.
    static BEGAN: Cell<Option<Instant>> = const { Cell::new(None) };
    /// The jobs started in this frame, and how many it has room for on a slow machine.
    static TAKEN: Cell<u32> = const { Cell::new(0) };
    static ROOM: Cell<u32> = const { Cell::new(1) };
    static SLOW: Cell<bool> = const { Cell::new(false) };
    /// Loaders run before the map. A queue of worker replies must not
    /// take every turn before the first page reaches the screen.
    static UPLOAD_WAITING: Cell<bool> = const { Cell::new(false) };
    static UPLOAD_FIRST: Cell<bool> = const { Cell::new(false) };
}

/// A frame begins.
pub(crate) fn begin_frame() {
    let now = Instant::now();
    let since = BEGAN.replace(Some(now)).map_or(Duration::ZERO, |last| now - last);
    ROOM.set(room_after(since));
    TAKEN.set(0);
    UPLOAD_FIRST.set(UPLOAD_WAITING.take() && slow());
}

/// Whether a worker's reply may use this turn.
#[cfg(target_arch = "wasm32")]
pub fn may_land() -> bool {
    !UPLOAD_FIRST.get() && may_start()
}

/// Whether a page may upload now. A frame that had no time for even
/// one upload gives it first choice on the next slow frame.
pub fn may_upload(first: bool) -> bool {
    let may = may_start();
    if first && !may {
        UPLOAD_WAITING.set(true);
    }
    may
}

/// Whether frames take the machine longer than a screen shows them, as the page's pacing finds
/// (`apps/museum/src/lib/pace.ts`): each then has room for few jobs ([`JOB_EVERY`]).
pub fn set_slow(slow: bool) {
    SLOW.set(slow);
}

/// Whether the page has had to pace its frames.
pub fn slow() -> bool {
    SLOW.get()
}

/// Whether a job may start now, counting it as started if so. A frame's first always may, so
/// work never stands still; when it may not, ask again next frame.
pub fn may_start() -> bool {
    let Some(began) = BEGAN.get() else { return true };
    let may = fits(TAKEN.get(), ROOM.get(), SLOW.get(), began.elapsed());
    if may {
        TAKEN.set(TAKEN.get() + 1);
    }
    may
}

/// How many strips of a redraw spread over frames this one draws. They don't count as jobs:
/// what has loaded must reach the screen however much more is still coming in.
pub fn strips() -> u32 {
    ROOM.get().min(MOST_STRIPS)
}

/// The room for jobs in a slow machine's frame `since` the one before it.
fn room_after(since: Duration) -> u32 {
    (1 + (since.as_millis() / JOB_EVERY.as_millis()) as u32).min(MOST_JOBS)
}

/// Whether a frame `into` its time may start a job, others `taken` in it before.
fn fits(taken: u32, room: u32, slow: bool, into: Duration) -> bool {
    taken == 0 || if slow { taken < room } else { into < START_WITHIN }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EARLY: Duration = Duration::from_millis(1);
    const LATE: Duration = Duration::from_millis(50);

    /// Each frame starts one job however slow the machine, and more only while it is young and
    /// the machine keeps up.
    #[test]
    fn a_frame_always_starts_one_job_and_more_only_with_time_to_spare() {
        assert!(fits(0, 1, true, LATE), "the first, however late on a slow machine");
        assert!(fits(1, 1, false, EARLY));
        assert!(!fits(1, 1, false, LATE));
        assert!(!fits(1, 1, true, EARLY), "one a frame on a slow machine");
    }

    /// Loading goes on at a pace in seconds, not in frames, yet never bunches into one frame.
    #[test]
    fn slower_frames_have_room_for_more_jobs_each() {
        let jobs = |gap_ms: u64| (0..100).take_while(|&taken| fits(taken, room_after(Duration::from_millis(gap_ms)), true, EARLY)).count();
        assert_eq!([50, 250, 1_000, 60_000].map(jobs), [1, 3, 4, 4]);
    }
}
