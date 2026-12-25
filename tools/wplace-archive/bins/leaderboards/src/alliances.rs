//! Records alliances beside the leaderboards: every hour where each headquarters is, and once a
//! day the profile and pictures of each alliance with a headquarters or on a recorded board.
//!
//! The leaderboards come first. This asks over addresses of its own, slowly, and nothing at all
//! during the closing sweep; its log is its own, and an error here is printed, never raised.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{Context, anyhow, ensure};
use futures::{StreamExt, stream};
use serde_json::Value;
use wpa_contracts::LanePool;
use wpa_fetch::Reply;

use crate::alliance_log::{AllianceLog, Image, Images, store_image};
use crate::clock::{DAY, HOUR, MINUTE, day_start};
use crate::{ATTEMPTS, FAILED, GAPS, MIN_HOLD, RETRY_AFTER_FAILURE, Recorder, THROTTLED};

/// Requests in flight, or waiting for an address, at once.
const CONCURRENCY: usize = 4;
/// Wplace returns at most this many headquarters for a box.
const FULL: usize = 200;
/// Boxes one sweep asks for before it gives up: 75 found all 3,849 on December 24, 2026.
const MAX_BOXES: usize = 2_000;
/// The wait after a failed sweep of the headquarters.
const SWEEP_RETRY: u64 = 5 * MINUTE;

/// What recording alliances needs of its own.
pub struct Alliances<L> {
    pub lanes: L,
    /// The directory of the records, for the images.
    pub dir: PathBuf,
    pub log: Arc<Mutex<AllianceLog>>,
    /// Profiles recorded and due in the pass under way, for the status line.
    pub(crate) progress: Mutex<(usize, usize)>,
}

impl<L> Alliances<L> {
    pub fn new(lanes: L, dir: PathBuf, log: AllianceLog) -> Self {
        Self { lanes, dir, log: Arc::new(Mutex::new(log)), progress: Mutex::default() }
    }
}

/// An area of the map in degrees: south, north, west, east.
type Box = [f64; 4];

impl<L: LanePool> Recorder<L> {
    /// Record alliances until dropped.
    pub(crate) async fn record_alliances(&self, alliances: &Alliances<L>) {
        // Alliances whose pin changed since their profile was recorded.
        let mut changed = HashSet::new();
        loop {
            let now = self.clock.now();
            let hour = now - now % HOUR;
            let mut again = hour + HOUR;
            if alliances.log.lock().expect("log poisoned").swept() < hour {
                match self.sweep_headquarters(alliances).await {
                    Ok(ids) => changed.extend(ids),
                    Err(error) => {
                        eprintln!("recording headquarters: {error:#}");
                        self.metrics.incr(GAPS);
                        let (at, error) = (self.clock.now(), format!("{error:#}"));
                        let gap = self.write_to(&alliances.log, move |log| {
                            log.gap(None, at, error)?;
                            log.flush()
                        });
                        report(gap.await);
                        again = again.min(at + SWEEP_RETRY);
                    }
                }
            }
            let due = self.due(alliances, &changed);
            *alliances.progress.lock().expect("progress poisoned") = (0, due.len());
            let recorded = stream::iter(due)
                // What the hour has no time for is still due after the next sweep.
                .take_while(|_| std::future::ready(self.clock.now() < again))
                .map(|id| async move {
                    let recorded = self.record_alliance(alliances, id).await;
                    alliances.progress.lock().expect("progress poisoned").0 += 1;
                    (id, recorded)
                })
                .buffer_unordered(CONCURRENCY);
            let mut recorded = std::pin::pin!(recorded);
            while let Some((id, recorded)) = recorded.next().await {
                match recorded {
                    Ok(()) => {
                        changed.remove(&id);
                    }
                    Err(error) => {
                        self.metrics.incr(GAPS);
                        let (at, error) = (self.clock.now(), format!("{error:#}"));
                        report(self.write_to(&alliances.log, move |log| log.gap(Some(id), at, error)).await);
                    }
                }
            }
            report(self.write_to(&alliances.log, AllianceLog::flush).await);
            self.clock.sleep_until(again).await;
        }
    }

    /// The alliances to ask for now: those whose pin changed, those with a newer picture on a
    /// board, and those not recorded today, of all with a headquarters or on a board since
    /// yesterday.
    fn due(&self, alliances: &Alliances<L>, changed: &HashSet<u32>) -> Vec<u32> {
        let today = day_start(self.clock.now());
        let sightings = self.log.lock().expect("log poisoned").sightings();
        let log = alliances.log.lock().expect("log poisoned");
        let at = |id: &u32| log.known().get(id).map_or(0, |known| known.at);
        let version = |id: &u32| log.known().get(id).and_then(|known| known.images.picture.as_ref()).map_or(0, |image| image.v);
        let seen = sightings.iter().filter(|(_, seen)| seen.at >= today - DAY);
        let repainted = seen.clone().filter(|(id, seen)| seen.picture > version(id) && seen.at > at(id));
        // What was on a board yesterday isn't known after a restart, but was recorded yesterday.
        let restored = log.restored().iter().filter(|(_, at)| **at >= today - DAY).map(|(id, _)| id);
        let daily = restored.chain(log.pinned()).chain(seen.map(|(id, _)| id)).filter(|id| at(id) < today);
        let first: BTreeMap<u32, ()> = changed.iter().chain(repainted.map(|(id, _)| id)).map(|id| (*id, ())).collect();
        let daily: BTreeMap<u32, ()> = daily.filter(|id| !first.contains_key(id)).map(|id| (*id, ())).collect();
        first.into_keys().chain(daily.into_keys()).collect()
    }

    /// Find every headquarters by splitting the map until no box is full, and record them.
    /// Returns the alliances whose pin changed.
    async fn sweep_headquarters(&self, alliances: &Alliances<L>) -> anyhow::Result<HashSet<u32>> {
        let mut pins = BTreeMap::new();
        let mut boxes: VecDeque<Box> = VecDeque::from([[-90.0, 90.0, -180.0, 180.0]]);
        let (mut started, mut requests) = (None, 0);
        while !boxes.is_empty() {
            requests += boxes.len();
            ensure!(requests <= MAX_BOXES, "still full boxes after {MAX_BOXES}");
            let answers = stream::iter(std::mem::take(&mut boxes)).map(|area| async move {
                let [south, north, west, east] = area;
                let path = format!("/alliances/headquarters/pins?minLat={south}&maxLat={north}&minLng={west}&maxLng={east}");
                let (at, body) = self.ask(alliances, &path).await?;
                let body = body.context("HTTP 404")?;
                let found: Vec<Value> = serde_json::from_slice(&body).ok().context("not a list of headquarters")?;
                anyhow::Ok((area, at, found))
            });
            let mut answers = std::pin::pin!(answers.buffer_unordered(CONCURRENCY));
            while let Some(answer) = answers.next().await {
                let (area, at, found) = answer?;
                started = Some(started.unwrap_or(at).min(at));
                if found.len() >= FULL {
                    boxes.extend(split(area));
                }
                for pin in found {
                    pins.insert(id(&pin, "allianceId").context("a headquarters without an alliance")?, pin);
                }
            }
        }
        let at = started.context("no box was asked for")?;
        let ms = self.clock.now() - at;
        println!("headquarters: {} in {requests} requests, {:.1}s", pins.len(), ms as f64 / 1e3);
        self.write_to(&alliances.log, move |log| log.sweep(at, ms, requests, pins)).await
    }

    /// Record an alliance's profile, its headquarters' state, and each picture that has a new
    /// version. A picture that can't be had keeps its last version, so it is asked for again
    /// with the next profile.
    async fn record_alliance(&self, alliances: &Alliances<L>, alliance: u32) -> anyhow::Result<()> {
        let (at, body) = self.ask(alliances, &format!("/alliances/{alliance}")).await?;
        let Some(body) = body else {
            return self.write_to(&alliances.log, move |log| log.gone(alliance, at)).await;
        };
        let profile: Value = serde_json::from_slice(&body).ok().context("not a profile")?;
        ensure!(id(&profile, "id") == Some(alliance), "not this alliance's profile");
        let mut canvas: Option<Value> = None;
        if profile.get("headquarters").is_some_and(Value::is_object) {
            let (_, body) = self.ask(alliances, &format!("/alliances/{alliance}/headquarters")).await?;
            canvas = body.map(|body| serde_json::from_slice(&body)).transpose().ok().context("not a headquarters")?;
        }
        let version = |of: &Value, field| of.get(field).and_then(Value::as_u64);
        let known = alliances.log.lock().expect("log poisoned").known().get(&alliance).cloned().unwrap_or_default().images;
        let picture = version(&profile, "pictureVersionId");
        let banner = version(&profile, "bannerVersionId");
        let painted = canvas.as_ref().and_then(|canvas| version(canvas, "eventHwm"));
        let asset = |name, v: Option<u64>| format!("/alliances/{alliance}/assets/{name}?v={}", v.unwrap_or(0));
        let images = Images {
            picture: self.image(alliances, known.picture, picture, asset("picture", picture)).await,
            banner: self.image(alliances, known.banner, banner, asset("banner", banner)).await,
            // Where `/headquarters/image?v=` redirects to.
            canvas: self.image(alliances, known.canvas, painted, format!("/alliances/{alliance}/headquarters/images/{}.png", painted.unwrap_or(0))).await,
        };
        self.write_to(&alliances.log, move |log| log.profile(alliance, at, profile, canvas, images)).await
    }

    /// The image at `path`, of version `v`: `known` when that is the version already stored, or
    /// when the new one can't be had.
    async fn image(&self, alliances: &Alliances<L>, known: Option<Image>, v: Option<u64>, path: String) -> Option<Image> {
        let v = v?;
        if known.as_ref().is_some_and(|known| known.v == v) {
            return known;
        }
        let stored = async {
            let (_, body) = self.ask(alliances, &path).await?;
            let body = body.context("HTTP 404")?;
            let dir = alliances.dir.clone();
            let store = tokio::task::spawn_blocking(move || store_image(&dir, &body));
            store.await.context("storing an image panicked")??.context("not a PNG")
        };
        match stored.await {
            Ok(hash) => Some(Image { v, hash }),
            Err(error) => {
                eprintln!("{path}: {error:#}");
                known
            }
        }
    }

    /// GET `path`, trying again after a failure, and return when the request left with the
    /// answer: `None` when there is no such thing.
    async fn ask(&self, alliances: &Alliances<L>, path: &str) -> anyhow::Result<(u64, Option<Vec<u8>>)> {
        let mut failure = anyhow!("never asked");
        for _ in 0..ATTEMPTS {
            let mut closing = self.closing.subscribe();
            let lane = loop {
                closing.wait_for(|closing| !closing).await.context("the recorder ended")?;
                let lane = alliances.lanes.acquire().await;
                // The closing sweep can start during the wait for an address.
                if !*closing.borrow() {
                    break lane;
                }
            };
            let (at, sent) = (self.clock.now(), Instant::now());
            let reply = self.fetcher.get(path, &lane).await;
            self.metrics.observe_latency(sent.elapsed());
            match reply {
                Reply::Answered(body) => return Ok((at, Some(body))),
                Reply::Missing => return Ok((at, None)),
                Reply::Throttled { retry_after } => {
                    self.metrics.incr(THROTTLED);
                    alliances.lanes.penalize(&lane, retry_after.max(MIN_HOLD));
                    failure = anyhow!("HTTP 429");
                }
                Reply::Failed(error) => {
                    self.metrics.incr(FAILED);
                    failure = anyhow!(error);
                    tokio::time::sleep(RETRY_AFTER_FAILURE).await;
                }
            }
        }
        Err(failure)
    }
}

/// Alliance records that can't be written are lost, and the leaderboards go on.
fn report(written: anyhow::Result<()>) {
    if let Err(error) = written {
        eprintln!("recording alliances: {error:#}");
    }
}

fn id(of: &Value, field: &str) -> Option<u32> {
    u32::try_from(of.get(field)?.as_u64()?).ok()
}

/// Both halves of `area`, cut across its longer side.
fn split([south, north, west, east]: Box) -> [Box; 2] {
    if east - west >= north - south {
        let middle = (west + east) / 2.0;
        [[south, north, west, middle], [south, north, middle, east]]
    } else {
        let middle = (south + north) / 2.0;
        [[south, middle, west, east], [middle, north, west, east]]
    }
}
