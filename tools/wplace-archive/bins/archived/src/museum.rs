//! Watches and checks asked for on Wplace Museum's admin page.
//!
//! A watch polls an area at least every so often between two times. A check looks at an area's
//! tiles now and again [`LOOK_GAP`] later. The recording loop's own learning turns those two
//! looks into each tile's new pace: `Last-Modified` dates the last change, so the first look
//! sets a pace from the paint's age, and the second tells paint still going on (due again within
//! seconds) from paint that has stopped (backing off). A check only makes the tiles due and
//! counts what the loop sees.
//!
//! The archiver asks the Museum, never the other way round: [`poll`] posts a [`Report`] every
//! [`POLL_EVERY`] and gets the [`Orders`] back. It runs beside the recording loop and shares only
//! a [`Link`] with it, so a slow, missing or broken Museum can't hold a poll up: the loop goes on
//! with the last orders it got, which are also kept on disk for a restart.
//!
//! [`Steering`] is the loop's side. Through [`Guided`], the scheduler the loop runs on, it hands
//! the Museum's watches and the config file's to the [`AdaptiveScheduler`], which begins and ends
//! them all alike, and follows the check under way.
//! Every order is held to [`Limits`] here, whatever the Museum sent.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};
use wpa_contracts::{CANVAS_TILES, ETag, Fetcher, Lane, Outcome, Scheduler, TileId};
use wpa_fetch::changed_pixels;
use wpa_schedule::{ActivityModel, AdaptiveScheduler, Watch};

use crate::write_atomically;

/// How often the archiver reports to the Museum and asks for orders.
pub const POLL_EVERY: Duration = Duration::from_secs(10);
/// The whole exchange's deadline.
const POLL_TIMEOUT: Duration = Duration::from_secs(10);
/// The longest answer read: far more than [`MAX_WATCHES`] take.
const MAX_ANSWER_BYTES: usize = 256 * 1024;
/// Watches taken from one answer. The Museum keeps to it too.
const MAX_WATCHES: usize = 32;
/// The longest a watch may run.
const LONGEST: Duration = Duration::from_secs(31 * 24 * 60 * 60);
/// The slowest pace that means anything: the archiver polls every painted tile more often.
const SLOWEST: Duration = Duration::from_secs(24 * 60 * 60);
/// How long after a tile's first look a check looks at it again.
pub const LOOK_GAP: Duration = Duration::from_secs(60);
/// A check ends by then, with the tiles it reached.
const CHECK_LIMIT: Duration = Duration::from_secs(15 * 60);
/// The bodies a check keeps to compare pixels with. Past it, tiles still count as changed, but
/// not their pixels, so a check of any area fits beside recording in memory.
const KEPT_BYTES: usize = 256 << 20;
/// The orders last received, inside `storage.path`.
pub const ORDERS_FILE: &str = "museum-watches.json";

/// What the Museum asks for. Times are Unix seconds, and areas inclusive tile bounds.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Orders {
    pub watches: Vec<WatchOrder>,
    pub checks: Vec<CheckOrder>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct WatchOrder {
    pub id: String,
    /// Counts the watch's edits, so the Museum can tell which one a report is about.
    pub revision: u64,
    pub x: [u16; 2],
    pub y: [u16; 2],
    /// The longest a tile goes unpolled, in seconds.
    pub every: u64,
    pub from: u64,
    pub until: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct CheckOrder {
    pub id: String,
    pub x: [u16; 2],
    pub y: [u16; 2],
}

/// What the archiver tells the Museum.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Report {
    pub shard: u32,
    /// How many shards the recorder runs as, each reporting on every order.
    pub shards: u32,
    pub limits: Limits,
    pub watches: Vec<WatchReport>,
    pub checks: Vec<CheckReport>,
}

/// The most an order may ask for.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Limits {
    /// The fastest pace, in seconds.
    pub every: u64,
    /// Requests per second all watches together may add.
    pub rate: u32,
    /// Tiles in one area.
    pub tiles: u32,
    /// The longest a watch may run, in seconds.
    pub lasts: u64,
}

impl Limits {
    pub fn new(fastest: Duration, rate: u32, tiles: u32) -> Self {
        // A pace is whole seconds, so a fraction rounds to the slower one.
        let every = (fastest.as_millis().div_ceil(1_000) as u64).max(1);
        Self { every, rate, tiles, lasts: LONGEST.as_secs() }
    }
}

/// Why an order isn't followed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Refusal {
    /// Over [`Limits::tiles`].
    TooLarge,
    /// Over [`Limits::lasts`].
    TooLong,
    /// Off the canvas, or ending before it begins.
    Invalid,
}

/// How a watch is followed.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WatchReport {
    pub id: String,
    pub revision: u64,
    /// Its tiles that this archiver records.
    pub tiles: u32,
    /// The pace they are held to, in seconds: slower than asked where the limits say so.
    pub every: u64,
    pub refused: Option<Refusal>,
}

/// What a check has found so far.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct CheckReport {
    pub id: String,
    /// Its tiles that this archiver records.
    pub tiles: u32,
    /// How many of them answered the first look, and the second.
    pub looked: [u32; 2],
    /// Tiles the first look found changed since they were last recorded.
    pub before: u32,
    /// Tiles that changed between the looks, and how many pixels did.
    pub changed: u32,
    pub pixels: u64,
    /// Changed tiles whose pixels weren't compared.
    pub uncounted: u32,
    /// Once done: tiles now polled at least every minute, every hour, and less often.
    pub paces: [u32; 3],
    pub done: bool,
    pub refused: Option<Refusal>,
}

/// What the recording loop and [`poll`] share.
pub struct Link {
    /// Orders the loop hasn't taken yet.
    fresh: Mutex<Option<Orders>>,
    report: Mutex<Report>,
}

impl Link {
    /// The report the next poll sends.
    pub fn report(&self) -> Report {
        self.report.lock().expect("museum report poisoned").clone()
    }

    /// Hands `orders` to the loop, in place of the ones before.
    pub fn send(&self, orders: Orders) {
        *self.fresh.lock().expect("museum orders poisoned") = Some(orders);
    }
}

/// The orders saved at `path` by an earlier run; none if there are none it can read.
pub fn saved_orders(path: &Path) -> Orders {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            eprintln!("museum: ignoring {}: {error}", path.display());
            Orders::default()
        }),
        Err(_) => Orders::default(),
    }
}

/// Every `every`, for good, reports to the Museum at `url` as the archiver knowing
/// `token`, hands the orders it answers with to the loop, and saves the watches among them at
/// `saved`. Anything but a whole, valid answer changes nothing.
pub async fn poll(link: Arc<Link>, url: String, token: String, saved: PathBuf, every: Duration) {
    let client = reqwest::Client::builder()
        .timeout(POLL_TIMEOUT)
        // The token goes to the Museum and nowhere it might redirect to.
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build();
    let client = match client {
        Ok(client) => client,
        Err(error) => return eprintln!("museum: off: {error}"),
    };
    let url = format!("{}/recorder", url.trim_end_matches('/'));
    let mut last = None;
    let mut answering = true;
    loop {
        match exchange(&client, &url, &token, &link.report()).await {
            Ok(orders) => {
                if !answering {
                    println!("museum: answering again");
                }
                answering = true;
                if last.as_ref() != Some(&orders) {
                    save(&orders, saved.clone()).await;
                    link.send(orders.clone());
                    last = Some(orders);
                }
            }
            // Said once, not every poll of an outage.
            Err(error) if answering => {
                eprintln!("museum: keeping the last watches: {error:#}");
                answering = false;
            }
            Err(_) => {}
        }
        tokio::time::sleep(every).await;
    }
}

/// Keeps the watches for a restart. A check isn't kept: one that finished would run again.
async fn save(orders: &Orders, path: PathBuf) {
    let kept = Orders { watches: orders.watches.clone(), checks: Vec::new() };
    let write = tokio::task::spawn_blocking(move || {
        write_atomically(&path, &serde_json::to_vec(&kept).context("writing the watches")?)
    });
    match write.await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("museum: watches not saved for a restart: {error:#}"),
        Err(error) => eprintln!("museum: watches not saved for a restart: {error}"),
    }
}

async fn exchange(client: &reqwest::Client, url: &str, token: &str, report: &Report) -> anyhow::Result<Orders> {
    let mut response = client
        .post(url)
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(report)?)
        .send()
        .await?;
    // The Museum hides behind a 404 from anyone without its token.
    ensure!(response.status().is_success(), "{url} answered {}: is its token the same?", response.status());
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        body.extend_from_slice(&chunk);
        ensure!(body.len() <= MAX_ANSWER_BYTES, "{url} answered over {MAX_ANSWER_BYTES} bytes");
    }
    let mut orders: Orders = serde_json::from_slice(&body).with_context(|| format!("reading what {url} answered"))?;
    orders.watches.truncate(MAX_WATCHES);
    Ok(orders)
}

/// The recording loop's side: which watches count now, and the check under way.
pub struct Steering {
    link: Arc<Link>,
    limits: Limits,
    /// The config file's watches, which none of the limits hold back.
    own: Vec<Watch>,
    orders: Orders,
    /// Set when the orders, or what follows from them, need working out again.
    stale: bool,
    /// When that is so by the clock alone, in Unix seconds: a watch begins or ends, or a check
    /// has taken long enough.
    next_turn: u64,
    check: Option<Check>,
    /// Finished checks the Museum still lists.
    done: Vec<CheckReport>,
    compared: Arc<Compared>,
}

impl Steering {
    /// Starts from `orders`, the ones an earlier run saved, beside the config file's `own`, as
    /// shard `index` of `count`.
    pub fn new((index, count): (u32, u32), limits: Limits, own: Vec<Watch>, orders: Orders) -> Self {
        let report = Report { shard: index, shards: count, limits, watches: Vec::new(), checks: Vec::new() };
        Self {
            link: Arc::new(Link { fresh: Mutex::new(None), report: Mutex::new(report) }),
            limits,
            own,
            orders,
            stale: true,
            next_turn: 0,
            check: None,
            done: Vec::new(),
            compared: Arc::default(),
        }
    }

    pub fn link(&self) -> Arc<Link> {
        self.link.clone()
    }

    /// `fetcher`, comparing the pixels of the tiles a check looks at.
    pub fn comparing<F: Fetcher>(&self, fetcher: F) -> Comparing<F> {
        Comparing { fetcher, compared: self.compared.clone() }
    }

    /// Brings `scheduler` up to date with the orders and the clock. Costs next to nothing when
    /// neither moved on.
    fn steer<A: ActivityModel>(&mut self, scheduler: &mut AdaptiveScheduler<A>, now: Instant) {
        if let Some(orders) = self.link.fresh.lock().expect("museum orders poisoned").take() {
            self.orders = orders;
            self.stale = true;
        }
        let now_unix = scheduler.unix(now);
        if !self.stale && now_unix < self.next_turn {
            return;
        }
        self.stale = false;
        let watching = self.watch(scheduler, now, now_unix);
        if self.check.as_ref().is_some_and(|check| check.ends_unix <= now_unix) {
            self.finish_check(scheduler);
        }
        // A watch that ended or changed put its tiles off, a check's looks included.
        for (&tile, look) in self.check.iter().flat_map(|check| &check.looks) {
            if let Look::First { due } | Look::Second { due, .. } = *look {
                scheduler.hasten(tile, due);
            }
        }
        self.done.retain(|done| self.orders.checks.iter().any(|order| order.id == done.id));
        while self.check.is_none() {
            let next = self.orders.checks.iter().find(|order| self.done.iter().all(|done| done.id != order.id));
            let Some(order) = next.cloned() else { break };
            self.begin_check(order, scheduler, now, now_unix);
        }
        let checked_by = self.check.as_ref().map_or(u64::MAX, |check| check.ends_unix);
        self.next_turn = watching.min(checked_by);
        self.report_checks();
    }

    /// Hands the scheduler every watch, planned ones too, and reports on the Museum's. Returns
    /// when the next watch begins or ends, as how many run at once decides how far they slow.
    fn watch<A: ActivityModel>(&mut self, scheduler: &mut AdaptiveScheduler<A>, now: Instant, now_unix: u64) -> u64 {
        let own = self.own.iter().flat_map(|watch| [watch.from_unix, watch.until_unix]);
        let turns = own.chain(self.orders.watches.iter().flat_map(|order| [order.from, order.until]));
        let next_turn = turns.filter(|&turn| turn > now_unix).min().unwrap_or(u64::MAX);

        let mut reports = Vec::new();
        let mut counting = Vec::new();
        for order in &self.orders.watches {
            let refused = self.refusal(order);
            let every = order.every.clamp(self.limits.every, SLOWEST.as_secs());
            let mine = |tile: &TileId| scheduler.due_at(*tile).is_some();
            let tiles = if refused.is_none() { area(order.x, order.y).filter(mine).count() } else { 0 };
            if refused.is_none() && order.from <= now_unix && now_unix < order.until {
                counting.push((reports.len(), order));
            }
            reports.push(WatchReport {
                id: order.id.clone(),
                revision: order.revision,
                tiles: tiles as u32,
                every,
                refused,
            });
        }
        let limit = f64::from(self.limits.rate);
        let rate = requests_per_sec(counting.iter().map(|&(at, order)| (order, reports[at].every)));
        let slower = (rate / limit).max(1.0);
        for &(at, _) in &counting {
            let every = (reports[at].every as f64 * slower).ceil() as u64;
            reports[at].every = every.min(SLOWEST.as_secs());
        }
        // A watch that ends before its first `every` is up would hurry to reach all its tiles.
        // Those together get what the others leave, and leave out the tiles that don't fit.
        let left = |order: &WatchOrder| order.until - now_unix;
        let (short, long): (Vec<_>, Vec<_>) =
            counting.iter().map(|&(at, order)| (order, reports[at].every)).partition(|&(order, every)| left(order) < every);
        let hurry = requests_per_sec(short.iter().map(|&(order, _)| (order, left(order))));
        let spare = limit - requests_per_sec(long);
        let sweep = |order: &WatchOrder| {
            let hurried = hurry > spare && short.iter().any(|(short, _)| short.id == order.id);
            // `spare` can be nothing, when the others already poll the same tiles.
            let secs = left(order) as f64 * hurry / spare.max(f64::MIN_POSITIVE);
            hurried.then(|| Duration::from_secs_f64(secs.min(SLOWEST.as_secs_f64())))
        };

        let followed = self.orders.watches.iter().zip(&reports).filter(|(_, report)| report.refused.is_none());
        let watches = followed.map(|(order, report)| Watch {
            tiles: area(order.x, order.y).filter(|tile| scheduler.due_at(*tile).is_some()).collect(),
            every: Duration::from_secs(report.every),
            from_unix: order.from,
            until_unix: order.until,
            sweep: if order.from <= now_unix && now_unix < order.until { sweep(order) } else { None },
        });
        let watches: Vec<Watch> = watches.chain(self.own.iter().cloned()).collect();
        let mut report = self.link.report.lock().expect("museum report poisoned");
        if report.watches != reports {
            println!(
                "museum: {} of {} watches running, up to {:.1} req/s in all",
                counting.len(),
                reports.len(),
                rate / slower,
            );
        }
        report.watches = reports;
        drop(report);
        scheduler.watch(watches, now);
        next_turn
    }

    fn refusal(&self, order: &WatchOrder) -> Option<Refusal> {
        if order.until <= order.from {
            return Some(Refusal::Invalid);
        }
        if order.until - order.from > self.limits.lasts {
            return Some(Refusal::TooLong);
        }
        self.area_refusal(order.x, order.y)
    }

    fn area_refusal(&self, x: [u16; 2], y: [u16; 2]) -> Option<Refusal> {
        if [x, y].iter().any(|[first, last]| first > last || *last >= CANVAS_TILES) {
            return Some(Refusal::Invalid);
        }
        let side = |[first, last]: [u16; 2]| u32::from(last - first) + 1;
        (side(x) * side(y) > self.limits.tiles).then_some(Refusal::TooLarge)
    }

    /// Makes the check's tiles due, spread so they take no more than the watches may.
    fn begin_check<A: ActivityModel>(
        &mut self,
        order: CheckOrder,
        scheduler: &mut AdaptiveScheduler<A>,
        now: Instant,
        now_unix: u64,
    ) {
        let mut report = CheckReport { id: order.id, ..CheckReport::default() };
        report.refused = self.area_refusal(order.x, order.y);
        let tiles: Vec<TileId> = match report.refused {
            None => area(order.x, order.y).filter(|&tile| scheduler.due_at(tile).is_some()).collect(),
            Some(_) => Vec::new(),
        };
        report.tiles = tiles.len() as u32;
        if tiles.is_empty() {
            report.done = true;
            self.done.push(report);
            return;
        }
        println!("museum: checking {} tiles", tiles.len());
        self.compared.begin(&tiles);
        let mut looks = HashMap::new();
        for (rank, tile) in tiles.into_iter().enumerate() {
            let due = now + Duration::from_secs_f64(rank as f64 / f64::from(self.limits.rate));
            scheduler.hasten(tile, due);
            looks.insert(tile, Look::First { due });
        }
        self.check = Some(Check { looks, ends_unix: now_unix + CHECK_LIMIT.as_secs(), report });
    }

    /// Counts what the loop saw of `tile`, if a check is waiting for it. `erased` says that a
    /// tile now empty had paint before.
    fn answered<A: ActivityModel>(
        &mut self,
        scheduler: &mut AdaptiveScheduler<A>,
        tile: TileId,
        outcome: &Outcome,
        erased: bool,
        at: Instant,
    ) {
        let Some(check) = &mut self.check else { return };
        let Some(look) = check.looks.get_mut(&tile) else { return };
        let new = match outcome {
            Outcome::Painted { .. } => true,
            Outcome::Empty => erased,
            Outcome::Unchanged => false,
            Outcome::Throttled { .. } | Outcome::Err(_) => return,
        };
        let report = &mut check.report;
        match *look {
            // Asked before the check began, so there is nothing to compare the next look with.
            Look::First { .. } if self.compared.awaits(tile) => {
                *look = Look::First { due: at };
                scheduler.hasten(tile, at);
                return;
            }
            Look::First { .. } => {
                report.looked[0] += 1;
                report.before += u32::from(new);
                let due = at + LOOK_GAP;
                *look = Look::Second { due, changed: false };
                scheduler.hasten(tile, due);
            }
            // Asked in between, as a busy tile is.
            Look::Second { due, changed } if at < due => {
                *look = Look::Second { due, changed: changed || new };
                scheduler.hasten(tile, due);
            }
            Look::Second { changed, .. } => {
                let pixels = self.compared.pixels(tile);
                report.looked[1] += 1;
                if changed || new || pixels.is_some_and(|pixels| pixels > 0) {
                    report.changed += 1;
                    report.pixels += pixels.unwrap_or(0);
                    report.uncounted += u32::from(pixels.is_none());
                }
                *look = Look::Done;
            }
            Look::Done => return,
        }
        if report.looked[1] == report.tiles {
            self.finish_check(scheduler);
            // The next one, if any, begins at the next turn.
            self.stale = true;
        }
        self.report_checks();
    }

    fn finish_check<A: ActivityModel>(&mut self, scheduler: &AdaptiveScheduler<A>) {
        let Some(Check { looks, mut report, .. }) = self.check.take() else { return };
        self.compared.end();
        for pace in looks.keys().filter_map(|&tile| scheduler.pace(tile)) {
            let slower_than = |secs| pace > Duration::from_secs(secs);
            report.paces[usize::from(slower_than(60)) + usize::from(slower_than(3600))] += 1;
        }
        report.done = true;
        println!(
            "museum: checked {} of {} tiles: {} changed in {LOOK_GAP:?}, {} pixels",
            report.looked[1], report.tiles, report.changed, report.pixels,
        );
        self.done.push(report);
    }

    fn report_checks(&self) {
        let checks = self.done.iter().chain(self.check.as_ref().map(|check| &check.report)).cloned();
        self.link.report.lock().expect("museum report poisoned").checks = checks.collect();
    }
}

/// Every tile in the area.
fn area(x: [u16; 2], y: [u16; 2]) -> impl Iterator<Item = TileId> {
    (y[0]..=y[1]).flat_map(move |y| (x[0]..=x[1]).map(move |x| TileId::new(x, y)))
}

/// The requests a second that polling each order's area once per its pace in seconds takes.
/// Every shard counts every tile, its own or not, so all of them slow by the same factor.
fn requests_per_sec<'a>(orders: impl IntoIterator<Item = (&'a WatchOrder, u64)>) -> f64 {
    let mut paces: HashMap<TileId, u64> = HashMap::new();
    for (order, every) in orders {
        for tile in area(order.x, order.y) {
            let pace = paces.entry(tile).or_insert(every);
            *pace = (*pace).min(every);
        }
    }
    paces.values().fold(0.0, |sum, &every| sum + 1.0 / every as f64)
}

struct Check {
    looks: HashMap<TileId, Look>,
    ends_unix: u64,
    report: CheckReport,
}

/// Which look a check waits for on a tile.
#[derive(Clone, Copy)]
enum Look {
    /// The first answer asked for by the check, due at `due`.
    First { due: Instant },
    /// The first answer from `due` on, and whether the tile changed since its first look.
    Second { due: Instant, changed: bool },
    Done,
}

/// The scheduler the recording loop runs on: the adaptive one, steered between its picks.
pub struct Guided<'a, A: ActivityModel> {
    pub scheduler: &'a mut AdaptiveScheduler<A>,
    pub steering: &'a mut Steering,
}

impl<A: ActivityModel> Scheduler for Guided<'_, A> {
    fn next_due(&mut self, now: Instant, budget: usize) -> Vec<TileId> {
        self.steering.steer(self.scheduler, now);
        self.scheduler.next_due(now, budget)
    }

    fn record(&mut self, tile: TileId, outcome: &Outcome, at: Instant) {
        let erased = matches!(outcome, Outcome::Empty) && self.scheduler.painted(tile);
        self.scheduler.record(tile, outcome, at);
        self.steering.answered(self.scheduler, tile, outcome, erased, at);
    }
}

/// The bodies a check compares: each of its tiles' first look, and how many pixels differ since.
#[derive(Default)]
struct Compared(Mutex<Bodies>);

#[derive(Default)]
struct Bodies {
    tiles: HashMap<TileId, Body>,
    /// Bytes kept in `tiles`.
    kept: usize,
}

#[derive(Clone)]
enum Body {
    /// Not looked at yet.
    Wanted,
    /// The first look, `None` for an unpainted tile, and the pixels that differ from it now.
    Kept { first: Option<Arc<[u8]>>, pixels: Option<u64> },
    /// Past [`KEPT_BYTES`].
    Skipped,
}

impl Compared {
    fn bodies(&self) -> std::sync::MutexGuard<'_, Bodies> {
        self.0.lock().expect("compared tiles poisoned")
    }

    fn begin(&self, tiles: &[TileId]) {
        *self.bodies() = Bodies { tiles: tiles.iter().map(|&tile| (tile, Body::Wanted)).collect(), kept: 0 };
    }

    fn end(&self) {
        *self.bodies() = Bodies::default();
    }

    fn body(&self, tile: TileId) -> Option<Body> {
        self.bodies().tiles.get(&tile).cloned()
    }

    /// Whether the first look at `tile` is still to come.
    fn awaits(&self, tile: TileId) -> bool {
        matches!(self.bodies().tiles.get(&tile), Some(Body::Wanted))
    }

    fn keep(&self, tile: TileId, outcome: &Outcome) {
        let first = match outcome {
            Outcome::Painted { bytes, .. } => Some(bytes.as_slice()),
            Outcome::Empty => None,
            _ => return,
        };
        let mut bodies = self.bodies();
        let kept = bodies.kept + first.map_or(0, <[u8]>::len);
        let Some(body) = bodies.tiles.get_mut(&tile) else { return };
        if kept > KEPT_BYTES {
            *body = Body::Skipped;
            return;
        }
        *body = Body::Kept { first: first.map(Arc::from), pixels: Some(0) };
        bodies.kept = kept;
    }

    fn changed(&self, tile: TileId, now: Option<u64>) {
        if let Some(Body::Kept { pixels, .. }) = self.bodies().tiles.get_mut(&tile) {
            *pixels = now;
        }
    }

    /// The pixels of `tile` that differ from its first look, where they were compared.
    fn pixels(&self, tile: TileId) -> Option<u64> {
        match self.bodies().tiles.get(&tile) {
            Some(Body::Kept { pixels, .. }) => *pixels,
            _ => None,
        }
    }
}

/// A fetcher that keeps the first look at each tile of the check under way and compares later
/// ones with it. Every other tile goes straight to the fetcher it wraps.
pub struct Comparing<F> {
    fetcher: F,
    compared: Arc<Compared>,
}

impl<F: Fetcher> Fetcher for Comparing<F> {
    async fn fetch(&self, tile: TileId, known: Option<ETag>, lane: &Lane) -> Outcome {
        match self.compared.body(tile) {
            None | Some(Body::Skipped) => self.fetcher.fetch(tile, known, lane).await,
            Some(Body::Wanted) => {
                // Without a validator, so an unchanged tile comes with its body too. The store
                // knows the body and reports it unchanged.
                let outcome = self.fetcher.fetch(tile, None, lane).await;
                self.compared.keep(tile, &outcome);
                outcome
            }
            Some(Body::Kept { first, .. }) => {
                let outcome = self.fetcher.fetch(tile, known, lane).await;
                let now = match &outcome {
                    Outcome::Painted { bytes, .. } => Some(bytes.clone()),
                    Outcome::Empty => None,
                    _ => return outcome,
                };
                let compare = tokio::task::spawn_blocking(move || changed_pixels(first.as_deref(), now.as_deref()));
                self.compared.changed(tile, compare.await.ok().and_then(Result::ok));
                outcome
            }
        }
    }

    async fn head(&self, tile: TileId, lane: &Lane) -> Outcome {
        self.fetcher.head(tile, lane).await
    }
}
