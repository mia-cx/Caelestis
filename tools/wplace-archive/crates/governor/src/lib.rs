//! **wpa-governor** — how many fetches per second the archiver can spend.
//!
//! The available rate is the lowest of three limits, and [`Governor::binding`] says which:
//!
//! - the configured ceiling (`global_max_rate`, and per-lane rate × lanes with `[egress]`);
//! - what the CDN tolerates, found by additive increase and multiplicative decrease: the
//!   estimate halves on a throttled response and grows by a fiftieth of the ceiling for every
//!   minute without one;
//! - what the publish pipeline sustains, set from outside in changes per second and turned
//!   into fetches per second by the share of answers that bring a change.

use std::fmt;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use wpa_contracts::Outcome;

/// Share of the ceiling the throttling estimate regains per clean minute: from half to full
/// in 25 minutes.
const INCREASE_PER_MINUTE: f64 = 0.02;
const MINUTE: Duration = Duration::from_secs(60);
/// After a cut, further 429s this soon answer requests sent before it, so they don't cut again.
const CUT_COOLDOWN: Duration = Duration::from_secs(10);
/// The throttling estimate never falls below this share of the ceiling, so it can recover.
const MIN_SHARE: f64 = 0.01;
/// Weight of one answer in the running share of answers that bring a change.
const CHANGE_SHARE_ALPHA: f64 = 0.01;
/// The change share never counts as lower than this, so a run of unchanged answers can't
/// lift the pipeline limit without bound.
const MIN_CHANGE_SHARE: f64 = 0.001;

/// Which limit sets the available rate.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Limit {
    /// The configured request ceiling.
    Ceiling,
    /// The CDN's throttling, as estimated from 429s.
    Throttling,
    /// What encoding and uploading can keep up with.
    Pipeline,
}

impl fmt::Display for Limit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Ceiling => "ceiling",
            Self::Throttling => "throttling",
            Self::Pipeline => "pipeline",
        })
    }
}

/// Owns the archiver's available fetch rate. Shared between the archive loop, which reports
/// each outcome, the publisher, which reports what it sustains, and whatever displays it.
pub struct Governor(Mutex<State>);

struct State {
    ceiling: f64,
    /// The throttling estimate, in fetches per second.
    tolerated: f64,
    /// Since when no 429 has been seen, less whole minutes already credited.
    clean_since: Instant,
    last_cut: Option<Instant>,
    /// Changes per second the publish pipeline sustains.
    pipeline: Option<f64>,
    /// Running share of answers that bring a change; starts at one, the cautious guess.
    change_share: f64,
}

impl Governor {
    /// A governor that may spend up to `ceiling` fetches per second, starting at the ceiling.
    pub fn new(ceiling: f64, now: Instant) -> Self {
        Self(Mutex::new(State {
            ceiling,
            tolerated: ceiling,
            clean_since: now,
            last_cut: None,
            pipeline: None,
            change_share: 1.0,
        }))
    }

    /// Learns from one request's outcome at `at`: a 429 halves the throttling estimate (once
    /// per burst), any other answer counts towards a clean minute.
    pub fn observe(&self, outcome: &Outcome, at: Instant) {
        let mut state = self.lock();
        let changed = match outcome {
            Outcome::Throttled { .. } => {
                state.clean_since = at;
                if state.last_cut.is_none_or(|cut| at.saturating_duration_since(cut) >= CUT_COOLDOWN) {
                    state.tolerated = (state.tolerated / 2.0).max(state.ceiling * MIN_SHARE);
                    state.last_cut = Some(at);
                }
                return;
            }
            Outcome::Err(_) => None,
            Outcome::Painted { .. } => Some(1.0),
            Outcome::Unchanged | Outcome::Empty => Some(0.0),
        };
        if let Some(changed) = changed {
            state.change_share += CHANGE_SHARE_ALPHA * (changed - state.change_share);
        }
        let clean_minutes = at.saturating_duration_since(state.clean_since).as_secs() / MINUTE.as_secs();
        if clean_minutes > 0 {
            state.clean_since += MINUTE * clean_minutes as u32;
            let regained = state.ceiling * INCREASE_PER_MINUTE * clean_minutes as f64;
            state.tolerated = (state.tolerated + regained).min(state.ceiling);
        }
    }

    /// Holds the rate to what the publish pipeline sustains, in changes per second, or lifts
    /// that limit with `None`.
    pub fn set_pipeline_limit(&self, changes_per_sec: Option<f64>) {
        self.lock().pipeline = changes_per_sec;
    }

    /// Fetches per second available now.
    pub fn rate(&self) -> f64 {
        self.lock().limits().0
    }

    /// The limit that sets [`rate`](Self::rate); the ceiling when several tie.
    pub fn binding(&self) -> Limit {
        self.lock().limits().1
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().expect("governor poisoned")
    }
}

impl State {
    /// The available rate and the limit that sets it.
    fn limits(&self) -> (f64, Limit) {
        let pipeline = self
            .pipeline
            .map(|changes| changes / self.change_share.max(MIN_CHANGE_SHARE));
        [
            Some((self.ceiling, Limit::Ceiling)),
            Some((self.tolerated, Limit::Throttling)),
            pipeline.map(|rate| (rate, Limit::Pipeline)),
        ]
        .into_iter()
        .flatten()
        .reduce(|lowest, next| if next.0 < lowest.0 { next } else { lowest })
        .expect("the ceiling is always a limit")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_contracts::ETag;

    const CEILING: f64 = 100.0;
    const SECOND: Duration = Duration::from_secs(1);

    fn throttled() -> Outcome {
        Outcome::Throttled { retry_after: SECOND }
    }

    fn painted() -> Outcome {
        Outcome::Painted { bytes: vec![1], etag: ETag("v".into()), modified_ms: None }
    }

    /// Feeds `outcome` once a second for `secs` seconds from `from`, returning the end.
    fn feed(governor: &Governor, outcome: &Outcome, from: Instant, secs: u32) -> Instant {
        for s in 0..secs {
            governor.observe(outcome, from + SECOND * s);
        }
        from + SECOND * secs
    }

    #[test]
    fn starts_at_the_ceiling() {
        let governor = Governor::new(CEILING, Instant::now());
        assert_eq!((governor.rate(), governor.binding()), (CEILING, Limit::Ceiling));
    }

    /// A burst of 429s halves the rate once; throttling again after the burst halves it again,
    /// and clean minutes win it back until the ceiling binds again.
    #[test]
    fn backs_off_on_throttling_and_recovers() {
        let t0 = Instant::now();
        let governor = Governor::new(CEILING, t0);
        let burst = feed(&governor, &throttled(), t0, 5);
        assert_eq!((governor.rate(), governor.binding()), (CEILING / 2.0, Limit::Throttling));

        let later = feed(&governor, &throttled(), burst + CUT_COOLDOWN, 1);
        assert_eq!(governor.rate(), CEILING / 4.0);

        let after_ten = feed(&governor, &Outcome::Unchanged, later, 10 * 60 + 1);
        assert_eq!(governor.rate(), CEILING / 4.0 + 10.0 * CEILING * INCREASE_PER_MINUTE);
        feed(&governor, &Outcome::Unchanged, after_ten, 60 * 60);
        assert_eq!((governor.rate(), governor.binding()), (CEILING, Limit::Ceiling));
    }

    /// Steady throttling holds the rate near the floor instead of driving it to zero.
    #[test]
    fn sustained_throttling_keeps_a_floor() {
        let t0 = Instant::now();
        let governor = Governor::new(CEILING, t0);
        feed(&governor, &throttled(), t0, 30 * 60);
        assert_eq!(governor.rate(), CEILING * MIN_SHARE);
    }

    /// A pipeline that sustains 1 change per second holds the archiver to 1 fetch per second
    /// while every answer is a change, and to 10 once a tenth of them are.
    #[test]
    fn a_slow_pipeline_holds_the_rate_down() {
        let t0 = Instant::now();
        let governor = Governor::new(CEILING, t0);
        governor.set_pipeline_limit(Some(1.0));
        assert_eq!((governor.rate(), governor.binding()), (1.0, Limit::Pipeline));

        let mut at = t0;
        for _ in 0..200 {
            at = feed(&governor, &painted(), at, 1);
            at = feed(&governor, &Outcome::Unchanged, at, 9);
        }
        assert!((governor.rate() - 10.0).abs() < 1.0, "{}", governor.rate());
        assert_eq!(governor.binding(), Limit::Pipeline);

        governor.set_pipeline_limit(None);
        assert_eq!((governor.rate(), governor.binding()), (CEILING, Limit::Ceiling));
    }
}
