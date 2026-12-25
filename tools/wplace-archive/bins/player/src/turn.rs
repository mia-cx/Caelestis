//! When work that can wait may run: taking in a decoded segment, or writing a whole page to the
//! graphics chip. Several landing together would make one long frame, so each asks first.

use std::cell::Cell;
use std::time::Duration;

use web_time::Instant;

/// How long into a frame another job may still start, a little over half of a 144 Hz refresh:
/// the rest is for drawing.
const START_WITHIN: Duration = Duration::from_millis(4);

thread_local! {
    /// When this frame began; none outside the player's own frames, where nothing waits.
    static BEGAN: Cell<Option<Instant>> = const { Cell::new(None) };
    /// Whether a job has started in this frame.
    static TAKEN: Cell<bool> = const { Cell::new(false) };
    static SLOW: Cell<bool> = const { Cell::new(false) };
    /// Loaders run before the map. A queue of worker replies must not
    /// take every turn before the first page reaches the screen.
    static UPLOAD_WAITING: Cell<bool> = const { Cell::new(false) };
    static UPLOAD_FIRST: Cell<bool> = const { Cell::new(false) };
}

/// A frame begins.
pub(crate) fn begin_frame() {
    BEGAN.set(Some(Instant::now()));
    TAKEN.set(false);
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
/// (`apps/museum/src/lib/pace.ts`): each then has room for one job.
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
    let may = fits(TAKEN.get(), SLOW.get(), began.elapsed());
    if may {
        TAKEN.set(true);
    }
    may
}

/// Whether a frame `into` its time has room for a job, others `taken` in it before.
fn fits(taken: bool, slow: bool, into: Duration) -> bool {
    !taken || !slow && into < START_WITHIN
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each frame starts one job however slow the machine, and more only while it is young and
    /// the machine keeps up.
    #[test]
    fn a_frame_always_starts_one_job_and_more_only_with_time_to_spare() {
        let [early, late] = [Duration::from_millis(1), Duration::from_millis(50)];
        assert!(fits(false, true, late), "the first, however late on a slow machine");
        assert!(fits(true, false, early));
        assert!(!fits(true, false, late));
        assert!(!fits(true, true, early), "one a frame on a slow machine");
    }
}
