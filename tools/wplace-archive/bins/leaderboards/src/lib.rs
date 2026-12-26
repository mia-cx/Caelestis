//! **wpa-leaderboards** — records Wplace's leaderboards, which it never shows again once they
//! change.
//!
//! Two schedules run side by side, each over source addresses of its own, so trouble with the
//! many region boards never costs a worldwide one:
//!
//! - The 16 worldwide top 50s, every quarter hour and twice in the last minute before each
//!   daily reset ([`clock::worldwide_rounds`]). The 00:00 round is the new day's first, a few
//!   seconds after the reset.
//! - Today's two boards of each region that was painted since they were last recorded, every
//!   hour. Then, in time to finish before the reset, the boards of every region painted that
//!   day, and until the reset those painted again.
//!
//! With [`alliances`], a third runs beside them for alliances and their headquarters, and waits
//! whenever the region boards close a day.
//!
//! What is due follows from the records themselves (when each board was last answered), so a
//! restart carries on where the last run stopped, and a board that failed stays due.

pub mod alliance_log;
pub mod alliances;
pub mod board;
pub mod clock;
pub mod frames;
pub mod log;
pub mod painted;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use futures::{StreamExt, TryStreamExt, stream};
use tokio::sync::{RwLock, watch};
use wpa_contracts::LanePool;
use wpa_fetch::{ApiFetcher, Reply};
use wpa_metrics::Metrics;

use alliance_log::AllianceLog;
use alliances::Alliances;
use board::{Board, RegionId};
use clock::{Clock, DAY, HOUR, MINUTE, SECOND, day_start, rfc3339, worldwide_rounds};
use log::{Log, Sweep};
use painted::Painted;

/// Times a board is asked in one sweep before it counts as a gap.
const ATTEMPTS: u32 = 3;
/// The wait after a failed request before asking again.
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(1);
/// The least a 429 holds its address: as long as Cloudflare blocks one. A limit shared by all
/// the addresses then idles them one by one until the rest stay under it.
const MIN_HOLD: Duration = Duration::from_secs(60);
/// The wait before a worldwide round asks again for the boards it missed.
const WORLDWIDE_RETRY: u64 = 30 * SECOND;
/// Requests in flight, or waiting for an address, at once.
const CONCURRENCY: usize = 64;
/// The closing sweep starts at least this long before the reset, and earlier when the day's
/// regions need longer.
const CLOSING_LEAD: u64 = 15 * MINUTE;
/// Time the closing sweep leaves for retries, over what its requests take at full rate.
const CLOSING_SLACK: f64 = 1.5;
/// The closing sweep looks for regions painted again this often.
const CLOSING_PASS_EVERY: u64 = 30 * SECOND;
/// Nothing is asked this close to the reset, so no answer can be from the new day.
const BEFORE_RESET: u64 = 2 * SECOND;
/// Nor this soon after it, so none can be from the old one: on 2026-12-25 the daily boards still
/// showed the day before 0.3 s after midnight, and the new day by 0.6 s.
const AFTER_RESET: u64 = 5 * SECOND;

/// Why a board is a gap when its round or closing sweep ended without an answer from it.
const NO_ANSWER: &str = "no answer in time";
/// Why a region with a closing answer is a gap too: that answer misses its latest paint.
const PAINTED_SINCE: &str = "painted since its last answer";

/// Requests answered with a leaderboard, answered 429, and failed any other way.
pub const ANSWERED: &str = "answered";
pub const THROTTLED: &str = "throttled";
pub const FAILED: &str = "failed";
/// Boards recorded as gaps, and archiver stores that couldn't be read.
pub const GAPS: &str = "gaps";
pub const UNREAD_STORES: &str = "unread stores";

/// Where the recorder is, for the status line.
#[derive(Default)]
struct Progress {
    /// The last worldwide round answered in full.
    worldwide: Option<u64>,
    /// The last region sweep answered in full.
    regions: Option<u64>,
    /// The region sweep under way: its name, boards done and boards due.
    sweep: Option<(&'static str, usize, usize)>,
}

/// Records leaderboards over two pools of paced addresses.
pub struct Recorder<L> {
    pub fetcher: ApiFetcher,
    /// Addresses for the worldwide boards.
    pub worldwide: L,
    /// Addresses for the region boards, and the requests per second they allow together.
    pub regions: L,
    pub regions_rate: f64,
    /// Regions recorded in every sweep, painted or not.
    pub watched: HashSet<RegionId>,
    /// The archiver stores that tell which regions were painted.
    pub stores: Vec<PathBuf>,
    pub clock: Clock,
    pub metrics: Metrics,
    /// Set to record alliances too.
    pub alliances: Option<Alliances<L>>,
    /// Whether the closing sweep has all of Wplace to itself: from its start until the next
    /// day's boards are up, and until this run knows when the sweep starts.
    closing: watch::Sender<bool>,
    log: Arc<Mutex<Log>>,
    /// Held shared by each write to the log until it is done, so [`stop`](Recorder::stop) can
    /// wait for them all.
    writing: Arc<RwLock<()>>,
    progress: Mutex<Progress>,
}

impl<L: LanePool> Recorder<L> {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        fetcher: ApiFetcher,
        worldwide: L,
        regions: L,
        regions_rate: f64,
        watched: HashSet<RegionId>,
        stores: Vec<PathBuf>,
        clock: Clock,
        log: Log,
    ) -> Self {
        Self {
            fetcher,
            worldwide,
            regions,
            regions_rate,
            watched,
            stores,
            clock,
            metrics: Metrics::new(),
            alliances: None,
            closing: watch::Sender::new(true),
            log: Arc::new(Mutex::new(log)),
            writing: Arc::default(),
            progress: Mutex::default(),
        }
    }

    /// Record until the records can't be written. To end it, drop the future, then
    /// [`stop`](Self::stop).
    pub async fn run(&self) -> anyhow::Result<()> {
        let alliances = async {
            if let Some(alliances) = &self.alliances {
                self.record_alliances(alliances).await;
            }
            Ok(())
        };
        tokio::try_join!(self.record_worldwide(), self.record_regions(), alliances)?;
        Ok(())
    }

    /// Finish the writes a dropped [`run`](Self::run) left under way, and make everything
    /// recorded durable.
    pub async fn stop(&self) -> anyhow::Result<()> {
        drop(self.writing.write().await);
        self.write(Log::flush).await?;
        if let Some(alliances) = &self.alliances {
            self.write_to(&alliances.log, AllianceLog::flush).await?;
        }
        Ok(())
    }

    async fn record_worldwide(&self) -> anyhow::Result<()> {
        loop {
            self.wait_out_reset().await;
            let (round, next) = worldwide_rounds(self.clock.now());
            let due = self.not_answered_since(Board::worldwide().map(|board| (board, round)));
            let deadline = next.min(day_start(round) + DAY - BEFORE_RESET);
            if self.sweep("worldwide", &self.worldwide, due, deadline, 0).await? {
                self.progress.lock().expect("progress poisoned").worldwide = Some(round);
                self.clock.sleep_until(next).await;
            } else {
                if self.clock.now() >= deadline {
                    let missed = self.not_answered_since(Board::worldwide().map(|board| (board, round)));
                    self.gaps(missed, deadline, NO_ANSWER).await?;
                }
                self.clock.sleep_until(next.min(self.clock.now() + WORLDWIDE_RETRY)).await;
            }
        }
    }

    async fn record_regions(&self) -> anyhow::Result<()> {
        let mut painted = Painted::new(self.stores.clone());
        loop {
            self.wait_out_reset().await;
            let unread;
            (painted, unread) = self.refresh(painted).await;
            let now = self.clock.now();
            let reset = day_start(now) + DAY;
            let closing = reset - self.closing_lead(painted.today().len());
            self.closing.send_replace(now >= closing);
            if now >= closing {
                painted = self.close_day(painted, unread, closing, reset).await?;
                self.clock.sleep_until(reset).await;
                continue;
            }
            let hour = now - now % HOUR;
            let learned = painted.today().iter().map(|(&region, &learned)| (region, learned));
            let watched = self.watched.iter().map(|&region| (region, hour));
            let due = self.not_answered_since(boards(watched.chain(learned)));
            // What the closing sweep's start leaves unasked is due in it.
            self.sweep_regions("hourly", due, closing, unread).await?;
            self.clock.sleep_until(closing.min(hour + HOUR)).await;
        }
    }

    /// Wait until the boards show the current day.
    async fn wait_out_reset(&self) {
        self.clock.sleep_until(day_start(self.clock.now()) + AFTER_RESET).await;
    }

    /// How long before the reset the closing sweep starts, to ask for `regions` regions.
    fn closing_lead(&self, regions: usize) -> u64 {
        let requests = 2 * (regions + self.watched.len());
        let secs = requests as f64 / self.regions_rate * CLOSING_SLACK;
        CLOSING_LEAD.max(secs as u64 * SECOND).min(DAY)
    }

    /// Record every region painted today once from `opened` on, then those painted again, and
    /// the watched ones, until the reset.
    async fn close_day(
        &self,
        mut painted: Painted,
        mut unread: usize,
        opened: u64,
        reset: u64,
    ) -> anyhow::Result<Painted> {
        let deadline = reset - BEFORE_RESET;
        loop {
            let pass = self.clock.now();
            let watched = self.watched.iter().map(|&region| (region, pass));
            // Those painted last first: a quiet region's last hourly record is still right.
            let mut learned: Vec<_> = painted.today().iter().map(|(&region, &learned)| (region, learned)).collect();
            learned.sort_unstable_by_key(|&(region, learned)| (std::cmp::Reverse(learned), region));
            let learned = learned.into_iter().map(|(region, learned)| (region, learned.max(opened)));
            let due = self.not_answered_since(boards(watched.chain(learned)));
            self.sweep_regions("closing", due, deadline, unread).await?;
            self.clock.sleep_until(deadline.min(pass + CLOSING_PASS_EVERY)).await;
            // Past the reset, as when a request hung until then, `painted` would move on to the new
            // day, and what this one still misses would go unrecorded.
            if self.clock.now() < reset {
                (painted, unread) = self.refresh(painted).await;
            }
            if self.clock.now() >= deadline {
                break;
            }
        }
        let regions = || painted.today().keys().chain(&self.watched);
        let missed = self.not_answered_since(boards(regions().map(|&region| (region, opened))));
        self.gaps(missed.clone(), deadline, NO_ANSWER).await?;
        let mut outdated = self.not_answered_since(boards(painted.today().iter().map(|(&region, &learned)| (region, learned))));
        let missed: HashSet<_> = missed.into_iter().collect();
        outdated.retain(|board| !missed.contains(board));
        self.gaps(outdated, deadline, PAINTED_SINCE).await?;
        Ok(painted)
    }

    /// The boards last answered before the time beside them, each once.
    fn not_answered_since(&self, boards: impl Iterator<Item = (Board, u64)>) -> Vec<Board> {
        let log = self.log.lock().expect("log poisoned");
        let mut seen = HashSet::new();
        boards.filter(|&(board, since)| log.answered(board) < since && seen.insert(board)).map(|(board, _)| board).collect()
    }

    /// Bring `painted` up to date; returns it with how many stores couldn't be read.
    async fn refresh(&self, mut painted: Painted) -> (Painted, usize) {
        let now = self.clock.now();
        let refresh = tokio::task::spawn_blocking(move || {
            let errors = painted.refresh(now);
            (painted, errors)
        });
        let (painted, errors) = refresh.await.expect("reading the stores panicked");
        for error in &errors {
            self.metrics.incr(UNREAD_STORES);
            eprintln!("reading which regions were painted: {error:#}");
        }
        (painted, errors.len())
    }

    async fn sweep_regions(&self, name: &'static str, due: Vec<Board>, deadline: u64, unread: usize) -> anyhow::Result<()> {
        self.progress.lock().expect("progress poisoned").sweep = Some((name, 0, due.len()));
        let complete = self.sweep(name, &self.regions, due, deadline, unread).await?;
        let mut progress = self.progress.lock().expect("progress poisoned");
        progress.sweep = None;
        if complete && unread == 0 {
            progress.regions = Some(self.clock.now());
        }
        Ok(())
    }

    /// Ask for every board in `due`, in order, until `deadline`, and record the sweep. Returns
    /// whether all were answered.
    async fn sweep(&self, name: &'static str, lanes: &L, due: Vec<Board>, deadline: u64, unread: usize) -> anyhow::Result<bool> {
        if due.is_empty() && unread == 0 {
            return Ok(true);
        }
        let (at, boards) = (self.clock.now(), due.len());
        let answered = stream::iter(due)
            .map(|board| async move {
                let answered = self.record(lanes, board, deadline).await?;
                if let Some((sweep, done, _)) = &mut self.progress.lock().expect("progress poisoned").sweep
                    && *sweep == name
                {
                    *done += 1;
                }
                anyhow::Ok(usize::from(answered))
            })
            .buffer_unordered(CONCURRENCY)
            .try_fold(0, |total, answered| async move { Ok(total + answered) })
            .await?;
        let sweep = Sweep { sweep: name, at, ms: self.clock.now() - at, boards, answered, unread_stores: unread };
        println!("{name}: {answered} of {boards} boards in {:.1}s", sweep.ms as f64 / 1e3);
        self.write(move |log| log.sweep(&sweep)).await?;
        Ok(answered == boards)
    }

    /// Ask for `board` until it answers, [`ATTEMPTS`] requests fail or `deadline` passes, and
    /// record the answer or why the requests failed. Returns whether it answered. An answer
    /// that isn't here by the reset may show the new day, so it counts as none; what is still
    /// unanswered at `deadline` is for the caller to record.
    async fn record(&self, lanes: &L, board: Board, deadline: u64) -> anyhow::Result<bool> {
        let path = format!("/leaderboard/{board}");
        let mut failure = None;
        for _ in 0..ATTEMPTS {
            let lane = tokio::select! {
                lane = lanes.acquire() => lane,
                () = self.clock.sleep_until(deadline) => break,
            };
            let (at, sent) = (self.clock.now(), Instant::now());
            // A permit can come through together with the deadline.
            if at >= deadline {
                break;
            }
            let reset = day_start(at) + DAY;
            let reply = tokio::select! {
                reply = self.fetcher.get(&path, &lane) => reply,
                () = self.clock.sleep_until(reset) => break,
            };
            // A reply can come through together with the reset.
            if self.clock.now() >= reset {
                break;
            }
            self.metrics.observe_latency(sent.elapsed());
            match reply {
                Reply::Answered(body) => {
                    self.metrics.add_bytes(body.len() as u64);
                    let ms = u64::try_from(sent.elapsed().as_millis())?;
                    if self.write(move |log| log.answer(board, at, ms, &body)).await? {
                        self.metrics.incr(ANSWERED);
                        return Ok(true);
                    }
                    self.metrics.incr(FAILED);
                    failure = Some((at, "not a leaderboard".to_owned()));
                }
                Reply::Throttled { retry_after } => {
                    self.metrics.incr(THROTTLED);
                    lanes.penalize(&lane, retry_after.max(MIN_HOLD));
                    failure = Some((at, "HTTP 429".to_owned()));
                }
                reply @ (Reply::Missing | Reply::Failed(_)) => {
                    self.metrics.incr(FAILED);
                    let error = if let Reply::Failed(error) = reply { error } else { "HTTP 404".to_owned() };
                    failure = Some((at, error));
                    tokio::time::sleep(RETRY_AFTER_FAILURE).await;
                }
            }
        }
        if let Some((at, error)) = failure {
            self.metrics.incr(GAPS);
            self.write(move |log| log.gap(board, at, &error)).await?;
        }
        Ok(false)
    }

    /// Record each of `boards` as a gap as of `at`, durably.
    async fn gaps(&self, boards: Vec<Board>, at: u64, why: &'static str) -> anyhow::Result<()> {
        boards.iter().for_each(|_| self.metrics.incr(GAPS));
        self.write(move |log| {
            boards.into_iter().try_for_each(|board| log.gap(board, at, why))?;
            log.flush()
        }).await
    }

    /// Run `write` on the log, off the async threads: it compresses and syncs.
    async fn write<T: Send + 'static>(
        &self,
        write: impl FnOnce(&mut Log) -> anyhow::Result<T> + Send + 'static,
    ) -> anyhow::Result<T> {
        self.write_to(&self.log, write).await
    }

    /// [`write`](Self::write), on any log.
    async fn write_to<W: Send + 'static, T: Send + 'static>(
        &self,
        log: &Arc<Mutex<W>>,
        write: impl FnOnce(&mut W) -> anyhow::Result<T> + Send + 'static,
    ) -> anyhow::Result<T> {
        let log = log.clone();
        let writing = self.writing.clone().read_owned().await;
        let write = tokio::task::spawn_blocking(move || {
            let _writing = writing;
            write(&mut log.lock().expect("log poisoned"))
        });
        write.await.expect("writing the log panicked").context("recording")
    }

    /// One line on how the recorder is doing: throughput, the last complete rounds, the region
    /// sweep under way and totals since start.
    pub fn status(&self) -> String {
        let snapshot = self.metrics.snapshot();
        let count = |name| snapshot.counters.get(name).copied().unwrap_or(0);
        let progress = self.progress.lock().expect("progress poisoned");
        let last = |at: Option<u64>| at.map_or("none yet".to_owned(), rfc3339);
        let sweep = progress.sweep.map_or(String::new(), |(name, done, due)| format!(", {name} {done}/{due} boards"));
        let alliances = self.alliances.as_ref().map_or(String::new(), |alliances| {
            let (done, due) = *alliances.progress.lock().expect("progress poisoned");
            let swept = Some(alliances.log.lock().expect("log poisoned").swept()).filter(|at| *at > 0);
            format!(", headquarters {}, profiles {done}/{due}", last(swept))
        });
        format!(
            "{:.1} req/s, p50 {:.0} ms, p99 {:.0} ms | last complete: worldwide {}, regions {}{sweep}{alliances} | \
             answered {}, throttled {}, failed {}, gaps {}, unread stores {}",
            snapshot.rps,
            snapshot.p50_ms,
            snapshot.p99_ms,
            last(progress.worldwide),
            last(progress.regions),
            count(ANSWERED),
            count(THROTTLED),
            count(FAILED),
            count(GAPS),
            count(UNREAD_STORES),
        )
    }
}

/// Both boards of each region, with the time beside it.
fn boards(regions: impl Iterator<Item = (RegionId, u64)>) -> impl Iterator<Item = (Board, u64)> {
    regions.flat_map(|(region, since)| region.boards().map(|board| (board, since)))
}
