//! Wall-clock time in Unix milliseconds, and the recording schedule within a UTC day.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const SECOND: u64 = 1_000;
pub const MINUTE: u64 = 60 * SECOND;
pub const HOUR: u64 = 60 * MINUTE;
/// Wplace's daily boards reset at 00:00 UTC (seen on 2026-12-25), so a leaderboard day is a UTC
/// day.
pub const DAY: u64 = 24 * HOUR;

/// The worldwide boards are recorded this often, on the quarter hour.
const WORLDWIDE_EVERY: u64 = 15 * MINUTE;
/// And again this long before each reset: once with time to retry, once as late as is safe.
const WORLDWIDE_BEFORE_RESET: [u64; 2] = [MINUTE, 10 * SECOND];

/// Reads the time, optionally shifted either way, so a test can run across a reset.
#[derive(Clone, Copy, Debug, Default)]
pub struct Clock {
    ahead_ms: i64,
}

impl Clock {
    /// A clock that reads `at` now.
    pub fn starting_at(at: u64) -> Self {
        Self { ahead_ms: at.cast_signed() - Self::default().now().cast_signed() }
    }

    pub fn now(self) -> u64 {
        let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock before 1970");
        u64::try_from(since_epoch.as_millis()).expect("Unix milliseconds fit in u64").strict_add_signed(self.ahead_ms)
    }

    /// Sleep until this clock reads `at`; not at all when that is past.
    pub async fn sleep_until(self, at: u64) {
        // The timer runs on another clock, which may be ahead of this one when it fires.
        while let Some(left) = at.checked_sub(self.now()).filter(|left| *left > 0) {
            tokio::time::sleep(Duration::from_millis(left)).await;
        }
    }
}

/// The start of the UTC day `at` falls in.
pub fn day_start(at: u64) -> u64 {
    at - at % DAY
}

/// `2026-12-25T13:15:00Z`, or its first ten characters for the day alone.
pub fn rfc3339(at: u64) -> String {
    humantime::format_rfc3339_seconds(UNIX_EPOCH + Duration::from_millis(at)).to_string()
}

/// The worldwide round in force at `now` and the one after it: every quarter hour, 00:00
/// included, plus [`WORLDWIDE_BEFORE_RESET`].
pub fn worldwide_rounds(now: u64) -> (u64, u64) {
    let quarter = now - now % WORLDWIDE_EVERY;
    let reset = day_start(now) + DAY;
    let before_reset = WORLDWIDE_BEFORE_RESET.map(|before| reset - before);
    let rounds = before_reset.into_iter().chain([quarter, quarter + WORLDWIDE_EVERY]);
    let current = rounds.clone().filter(|round| *round <= now).max();
    let next = rounds.filter(|round| *round > now).min();
    (current.expect("a quarter hour has begun"), next.expect("a quarter hour follows"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-26T00:00:00Z.
    const MIDNIGHT: u64 = 1_798_243_200_000;

    /// Proves which worldwide round is due when, across a reset.
    #[test]
    fn worldwide_rounds_fall_on_the_quarter_hour_and_just_before_the_reset() {
        let at = |h: u64, m: u64, s: u64| MIDNIGHT + h * HOUR + m * MINUTE + s * SECOND;
        for (now, current, next) in [
            (at(0, 0, 0), at(0, 0, 0), at(0, 15, 0)),
            (at(13, 29, 59), at(13, 15, 0), at(13, 30, 0)),
            (at(23, 45, 0), at(23, 45, 0), at(23, 59, 0)),
            (at(23, 59, 0), at(23, 59, 0), at(23, 59, 50)),
            (at(23, 59, 55), at(23, 59, 50), at(24, 0, 0)),
        ] {
            assert_eq!(worldwide_rounds(now), (current, next), "at {}", rfc3339(now));
        }
    }
}
