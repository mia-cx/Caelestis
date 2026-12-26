//! When a decoded segment that came in may be taken in: several in one frame would make it a
//! long one, so each asks first.

use std::cell::Cell;
use std::time::Duration;

use web_time::Instant;

/// How long into a frame another may still start, a little over half of a 144 Hz refresh: the
/// rest is for drawing.
const START_WITHIN: Duration = Duration::from_millis(4);
/// On a slow machine a frame has room for one, and one more for each this long since the frame
/// before it, up to [`MOST`]. Counted by frames alone, the slower they came the longer loading
/// would take: a view of some forty segments over a minute at a frame a second.
const ONE_EVERY: Duration = Duration::from_millis(100);
const MOST: u32 = 4;

thread_local! {
    /// When this frame began; none outside the player's own frames, where nothing waits.
    static BEGAN: Cell<Option<Instant>> = const { Cell::new(None) };
    /// How many were taken in this frame, and how many it has room for on a slow machine.
    static TAKEN: Cell<u32> = const { Cell::new(0) };
    static ROOM: Cell<u32> = const { Cell::new(1) };
    static SLOW: Cell<bool> = const { Cell::new(false) };
}

/// A frame begins.
pub(crate) fn begin_frame() {
    let now = Instant::now();
    let since = BEGAN.replace(Some(now)).map_or(Duration::ZERO, |last| now - last);
    ROOM.set(room_after(since));
    TAKEN.set(0);
}

/// Whether frames take the machine longer than a screen shows them, as the page's pacing finds
/// (`apps/museum/src/lib/pace.ts`).
pub fn set_slow(slow: bool) {
    SLOW.set(slow);
}

/// Whether the page has had to pace its frames.
pub fn slow() -> bool {
    SLOW.get()
}

/// Whether to take one in now, counting it if so. A frame's first always may, so loading never
/// stands still; when it may not, ask again next frame.
pub fn may_land() -> bool {
    let Some(began) = BEGAN.get() else { return true };
    let may = fits(TAKEN.get(), ROOM.get(), SLOW.get(), began.elapsed());
    if may {
        TAKEN.set(TAKEN.get() + 1);
    }
    may
}

/// The room in a slow machine's frame `since` the one before it.
fn room_after(since: Duration) -> u32 {
    (1 + (since.as_millis() / ONE_EVERY.as_millis()) as u32).min(MOST)
}

/// Whether a frame `into` its time may take in another, `taken` before it.
fn fits(taken: u32, room: u32, slow: bool, into: Duration) -> bool {
    taken == 0 || if slow { taken < room } else { into < START_WITHIN }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EARLY: Duration = Duration::from_millis(1);
    const LATE: Duration = Duration::from_millis(50);

    /// Each frame takes one in however slow the machine, and more only while it is young and
    /// the machine keeps up.
    #[test]
    fn a_frame_always_takes_one_in_and_more_only_with_time_to_spare() {
        assert!(fits(0, 1, true, LATE), "the first, however late on a slow machine");
        assert!(fits(1, 1, false, EARLY));
        assert!(!fits(1, 1, false, LATE));
        assert!(!fits(1, 1, true, EARLY), "one a frame on a slow machine");
    }

    /// Loading goes on at a pace in seconds, not in frames, yet never bunches into one frame.
    #[test]
    fn slower_frames_have_room_for_more_each() {
        let taken = |gap_ms: u64| (0..100).take_while(|&taken| fits(taken, room_after(Duration::from_millis(gap_ms)), true, EARLY)).count();
        assert_eq!([50, 250, 1_000, 60_000].map(taken), [1, 3, 4, 4]);
    }
}
