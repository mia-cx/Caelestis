//! Fetches a timelapse's files off the render path: from a local directory on a worker
//! thread, or over HTTP (always, on the web). Results queue up until [`Loader::drain`].
//!
//! A timelapse is either of two layouts, which its `manifest.json` tells apart:
//!
//! - **Format 4**, as published to a bucket (`wpa_codec::pack`): a page's segments are byte
//!   ranges of packs, which its index chunk names, a range per part of a segment published in
//!   parts. The loader fetches the destination's manifest, then each chunk the pages asked
//!   for, then their segments. Parts asked for in the same frame and lying in the same pack
//!   less than [`GAP`] apart come in one Range request, so a viewport of neighbouring pages,
//!   which pack order keeps together, costs a request per run of each pack it reads. A
//!   segment decodes once all its parts are in.
//! - **Format 3**, a directory as the encoder writes it (`wpa_codec::manifest`): a file per
//!   page index and segment, fetched one by one. Local development plays these.
//!
//! A pack missing on the server means the manifest was replaced and its packs since deleted:
//! the loader fetches that destination's manifest again and retries, as does every request
//! started under the old manifest that finds its pack gone. A pack that the manifest, fetched
//! again unchanged, still names is gone for good: for [`RETRY`] after, what needs a pack
//! missing fails, and only then may a missing pack have the manifest fetched again.
//!
//! The trend dataset (`wpa_codec::trends`) comes the same way: in a directory, a file each;
//! packed, the root manifest names the trend index and each period's trend chunk, which names
//! its block files, each fetched by a Range request.
//!
//! Each frame the player names what it wants, most urgent first ([`Loader::focus`]): what
//! the view draws now, then what can wait (the level it blends towards, segments that play
//! next). Queued fetches start in that order, and one that can wait starts only once every
//! fetch for what is drawn has, and only into half the slots, so it never delays one. Those
//! no longer named are dropped and handed back as [`Fetched::Dropped`], so panning, zooming
//! past a level or changing speed never leaves requests for what is gone ahead of what is on
//! screen. The manifest and trend files are asked for once, small, and always urgent: the
//! focus never drops them.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ops::Range;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use web_time::Instant;
use wpa_codec::Decoder;
use wpa_codec::manifest::{self, Manifest, PageIndex};
use wpa_codec::pack::{self, ChunkId, ChunkPage, Location, PackedManifest, TrendChunk, decode_chunk, pack_key};
use wpa_codec::trends::{self, TrendIndex};
use wpa_pyramid::PageId;

/// Requests in flight at once. A 1600×1000 view blends two levels: up to about 5×4 pages of
/// the finer and 3×3 of the coarser, a request per run of them in pack order, plus chunks and
/// the segments fetched ahead. 32 lets a whole view's requests run together, so a few slow
/// reads (a cold read into a pack Cloudflare hasn't cached) never hold up the rest. Browsers
/// multiplex them over one HTTP/2 or HTTP/3 connection, which takes 100 streams or more.
const MAX_IN_FLIGHT: usize = 32;
/// Requests in flight at once for what can wait, so what the view draws always finds room.
const LATER_IN_FLIGHT: usize = MAX_IN_FLIGHT / 2;
/// The fetch time assumed before any request has finished, in seconds.
const FIRST_LATENCY: f64 = 1.0;
/// How much each finished request moves the latency estimate.
const LATENCY_WEIGHT: f64 = 0.25;
/// Segments in one pack this close or closer come in one request: fetching the bytes between
/// them costs less than a request's round trip.
pub const GAP: u64 = 64 << 10;
/// How long what failed to load waits to be fetched again, and a manifest fetched again
/// unchanged vouches that the packs it names that are missing are gone for good.
pub const RETRY: Duration = Duration::from_secs(5);

/// Whether what failed to load at `failed` is due to be fetched again.
pub fn due(failed: Instant) -> bool {
    failed.elapsed() >= RETRY
}

/// A finished fetch. `Ok(None)` means the file doesn't exist: the page has no history, or
/// there is no timelapse at the loader's base.
pub enum Fetched {
    Manifest(anyhow::Result<Option<Manifest>>),
    Index(PageId, anyhow::Result<Option<PageIndex>>),
    Segment(PageId, usize, anyhow::Result<Option<Decoder>>),
    TrendIndex(anyhow::Result<Option<TrendIndex>>),
    /// A trend block file's bytes, by its path in a timelapse directory.
    Trend(String, anyhow::Result<Option<Vec<u8>>>),
    /// A queued fetch the last [`Loader::focus`] no longer named, dropped unstarted: ask
    /// again if it is wanted again.
    Dropped(Job),
}

/// What the player asked for.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Job {
    Manifest,
    Index(PageId),
    Segment(PageId, usize),
    TrendIndex,
    Trend(String),
}

/// One request and what it is for.
enum Want {
    Manifest,
    /// A destination's manifest, by its folder.
    Destination(String),
    /// An index chunk, under the destination's manifest of that [`Destination::generation`].
    Chunk(String, u64, ChunkId, Location),
    /// A format-3 page index or segment.
    File(Job),
    /// Segments in the destination: a Range request per run, and every part of each segment
    /// in one of them.
    Segments { prefix: String, generation: u64, runs: Vec<Run> },
    /// A period's trend chunk, by `<grain>/<period>`.
    TrendChunk(String, u64, Location),
    /// The trend index (`trends::INDEX`) or a block file, by path, in a pack.
    Trend(String, u64, Location),
}

/// A request's outcome, read on whichever thread fetched it.
enum Done {
    Root(anyhow::Result<Option<Root>>),
    Destination(String, anyhow::Result<Option<PackedManifest>>),
    Chunk(
        String,
        u64,
        ChunkId,
        anyhow::Result<HashMap<(u16, u16), ChunkPage>>,
    ),
    Fetched(Vec<Fetched>),
    TrendChunk(String, u64, anyhow::Result<BTreeMap<String, Location>>),
    /// A pack the destination's manifest of that generation named is gone.
    Stale(String, u64, Held),
    /// One request's outcomes, taken in order: segments decoded and segments whose pack is gone.
    Many(Vec<Done>),
}

/// What a pack gone missing held.
enum Held {
    Chunk(ChunkId),
    /// A period's trend chunk, by `<grain>/<period>`.
    TrendChunk(String),
    Jobs(Vec<Job>),
}

enum Root {
    Directory(Manifest),
    Packed(PackedManifest),
}

type Bytes = anyhow::Result<Option<Vec<u8>>>;

/// The timelapse's layout, once its manifest is in.
enum Layout {
    Unknown,
    Directory,
    Packed,
}

#[derive(Default)]
struct Destination {
    state: DestinationState,
    chunks: HashMap<ChunkId, ChunkState>,
    /// Each period's trend chunk, by `<grain>/<period>`.
    trend_chunks: HashMap<String, TrendChunkState>,
    /// How many times its manifest was fetched again after a pack went missing. A request
    /// started under an earlier one may name packs since retired; its answer is stale.
    generation: u64,
    /// The manifest a missing pack had it fetch again, until the new one lands.
    replaced: Option<Box<PackedManifest>>,
    /// When the manifest fetched again came back as the one it replaced: for [`RETRY`] after,
    /// a pack it names that is missing is gone for good, and everything that needs one fails.
    unchanged: Option<Instant>,
}

#[derive(Default)]
enum DestinationState {
    #[default]
    Unrequested,
    Loading,
    Missing,
    Failed(String),
    Ready(Box<PackedManifest>),
}

enum ChunkState {
    Loading,
    Ready(HashMap<(u16, u16), ChunkPage>),
    Failed(String),
}

/// Where a page's chunk stands.
/// A period's trend chunk: its block files' locations, by path within the period.
enum TrendChunkState {
    Loading,
    Ready(BTreeMap<String, Location>),
    Failed(String),
}

enum TrendLookup {
    At(Location),
    Wait,
    Absent,
    Fail(String),
}

enum Lookup {
    /// Its entry, `None` with no history, and its destination's folder.
    Page(Option<ChunkPage>, String),
    Wait,
    Fail(String),
}

pub struct Loader {
    base: String,
    queue: VecDeque<Job>,
    shared: Arc<Mutex<Shared>>,
    /// Called when a result lands, to wake the UI.
    wake: Arc<dyn Fn() + Send + Sync>,
    layout: Layout,
    destinations: HashMap<String, Destination>,
    requests: usize,
    /// Each job the last [`Loader::focus`] named, by urgency (0 first); `None` until the
    /// player names any, when everything queued is wanted, first come first served.
    focus: Option<HashMap<Job, usize>>,
    /// The last rank of what the view draws; ranks after it can wait.
    drawn: usize,
}

struct Shared {
    done: Vec<Done>,
    in_flight: usize,
    /// The manifest's palette, which segments are decoded with; set when it loads.
    palette: Arc<[[u8; 4]]>,
    /// How long a request takes, in seconds: a moving average.
    latency: f64,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            done: Vec::new(),
            in_flight: 0,
            palette: Arc::default(),
            latency: FIRST_LATENCY,
        }
    }
}

impl Loader {
    /// A loader for the timelapse at `base`: a directory path, or an `http(s)` URL (or a
    /// relative URL, on the web).
    pub fn new(base: &str, wake: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            base: base.trim_end_matches('/').to_owned(),
            queue: VecDeque::new(),
            shared: Arc::default(),
            wake: Arc::new(wake),
            layout: Layout::Unknown,
            destinations: HashMap::new(),
            requests: 0,
            focus: None,
            drawn: 0,
        }
    }

    /// Name what is wanted now, each list most urgent first: what the view draws, then what
    /// can wait. The next [`drain`](Self::drain) starts queued fetches in this order, starts
    /// one that can wait only once everything drawn has started and into at most half the
    /// slots, and drops those not named, handing each back as [`Fetched::Dropped`]. The
    /// manifest is always wanted, first.
    pub fn focus(
        &mut self,
        drawn: impl IntoIterator<Item = Job>,
        later: impl IntoIterator<Item = Job>,
    ) {
        let mut focus = HashMap::from([(Job::Manifest, 0)]);
        for job in drawn {
            let rank = focus.len();
            focus.entry(job).or_insert(rank);
        }
        self.drawn = focus.len() - 1;
        for job in later {
            let rank = focus.len();
            focus.entry(job).or_insert(rank);
        }
        self.focus = Some(focus);
    }

    /// Whether `job` is for what the view draws now, the manifest or a trend file; everything
    /// is until the player names a focus.
    fn urgent(&self, job: &Job) -> bool {
        self.rank(job) <= self.drawn
    }

    /// How long a request takes, in seconds: a moving average of those finished, or a
    /// cautious guess before any has.
    pub fn latency(&self) -> f64 {
        self.shared.lock().expect("loader poisoned").latency
    }

    /// Where `job` stands in the focus: lower is sooner. Trend files, asked for once and never
    /// named in a focus, come first with the manifest.
    fn rank(&self, job: &Job) -> usize {
        if matches!(job, Job::TrendIndex | Job::Trend(_)) {
            return 0;
        }
        self.focus
            .as_ref()
            .map_or(0, |focus| focus.get(job).copied().unwrap_or(usize::MAX))
    }

    pub fn manifest(&mut self) {
        self.queue.push_back(Job::Manifest);
    }

    pub fn index(&mut self, page: PageId) {
        self.queue.push_back(Job::Index(page));
    }

    pub fn segment(&mut self, page: PageId, n: usize) {
        self.queue.push_back(Job::Segment(page, n));
    }

    /// Fetch the trend index, which comes back as [`Fetched::TrendIndex`].
    pub fn trend_index(&mut self) {
        self.queue.push_back(Job::TrendIndex);
    }

    /// Fetch the trend file at `path` (as in a timelapse directory, `trends/…`), which comes
    /// back as [`Fetched::Trend`].
    pub fn trend(&mut self, path: String) {
        self.queue.push_back(Job::Trend(path));
    }

    /// Requests made so far.
    pub fn requests(&self) -> usize {
        self.requests
    }

    /// Whether anything is queued or in flight.
    pub fn busy(&self) -> bool {
        !self.queue.is_empty() || self.shared.lock().expect("loader poisoned").in_flight > 0
    }

    /// Take in finished requests, start queued ones up to the in-flight limit, and return
    /// every finished fetch.
    pub fn drain(&mut self) -> Vec<Fetched> {
        #[cfg(target_arch = "wasm32")]
        crate::decode::settle();
        let done = std::mem::take(&mut self.shared.lock().expect("loader poisoned").done);
        let mut out = Vec::new();
        for done in done {
            self.settle(done, &mut out);
        }
        let mut queue: Vec<Job> = std::mem::take(&mut self.queue).into();
        queue.retain(|job| {
            let wanted = self.rank(job) != usize::MAX;
            if !wanted {
                out.push(Fetched::Dropped(job.clone()));
            }
            wanted
        });
        queue.sort_by_key(|job| self.rank(job));
        self.queue = queue.into();
        let mut waiting = VecDeque::new();
        let mut batch = Vec::new();
        // Whether something the view draws couldn't start yet: what can wait waits too.
        let mut held = false;
        while let Some(job) = self.queue.pop_front() {
            let urgent = self.urgent(&job);
            if held && !urgent {
                waiting.push_back(job);
                continue;
            }
            let (room, before) = (self.room(urgent, 1), waiting.len());
            match (&self.layout, job.clone()) {
                (_, Job::Manifest) if room => self.issue(Want::Manifest),
                (Layout::Directory, Job::Index(_) | Job::Segment(..) | Job::TrendIndex | Job::Trend(_))
                    if room =>
                {
                    self.issue(Want::File(job))
                }
                (Layout::Packed, Job::TrendIndex) => match self.trend_lookup(trends::INDEX) {
                    TrendLookup::At(at) if room => {
                        self.issue(Want::Trend(trends::INDEX.to_owned(), self.generation(""), at))
                    }
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::TrendIndex(Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::TrendIndex(Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed, Job::Trend(path)) => match self.trend_lookup(&path) {
                    TrendLookup::At(at) if room => self.issue(Want::Trend(path, self.generation(""), at)),
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::Trend(path, Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::Trend(path, Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed, Job::Index(page)) => match self.lookup(page, urgent) {
                    Lookup::Page(entry, _) => {
                        out.push(Fetched::Index(page, Ok(entry.map(|entry| entry.index()))))
                    }
                    Lookup::Wait => waiting.push_back(job),
                    Lookup::Fail(error) => {
                        out.push(Fetched::Index(page, Err(anyhow::anyhow!(error))))
                    }
                },
                (Layout::Packed, Job::Segment(page, n)) => match self.lookup(page, urgent) {
                    Lookup::Page(Some(entry), prefix) if n < entry.segments.len() => {
                        batch.push((prefix, page, n, entry.segments[n].parts().collect()));
                    }
                    Lookup::Page(..) => out.push(Fetched::Segment(page, n, Ok(None))),
                    Lookup::Wait => waiting.push_back(job),
                    Lookup::Fail(error) => {
                        out.push(Fetched::Segment(page, n, Err(anyhow::anyhow!(error))))
                    }
                },
                _ => waiting.push_back(job),
            }
            held |= urgent && waiting.len() > before;
        }
        let mut groups = coalesce(batch);
        groups.sort_by_key(|(_, runs)| {
            let ranks = segments_of(runs).map(|(page, n)| self.rank(&Job::Segment(page, n)));
            ranks.min()
        });
        for (prefix, runs) in groups {
            let urgent = segments_of(&runs).any(|(page, n)| self.urgent(&Job::Segment(page, n)));
            if (urgent || !held) && self.room(urgent, runs.len()) {
                let generation = self.generation(&prefix);
                self.issue(Want::Segments { prefix, generation, runs });
            } else {
                held |= urgent;
                waiting.extend(segments_of(&runs).map(|(page, n)| Job::Segment(page, n)));
            }
        }
        self.queue = waiting;
        // A failure reaches what asked for it this time; asked again, it is fetched again.
        for destination in self.destinations.values_mut() {
            destination.chunks.retain(|_, chunk| !matches!(chunk, ChunkState::Failed(_)));
            destination.trend_chunks.retain(|_, chunk| !matches!(chunk, TrendChunkState::Failed(_)));
            if let DestinationState::Failed(_) = destination.state {
                destination.state = DestinationState::Unrequested;
            }
        }
        out
    }

    /// Whether `requests` more for what the view draws (`urgent`), or for what can wait, may
    /// start: within the limit, or alone when they are more than it.
    fn room(&self, urgent: bool, requests: usize) -> bool {
        let limit = if urgent {
            MAX_IN_FLIGHT
        } else {
            LATER_IN_FLIGHT
        };
        let in_flight = self.shared.lock().expect("loader poisoned").in_flight;
        in_flight == 0 || in_flight + requests <= limit
    }

    /// Take in one finished request.
    fn settle(&mut self, done: Done, out: &mut Vec<Fetched>) {
        match done {
            Done::Root(Ok(Some(Root::Packed(manifest)))) => {
                self.layout = Layout::Packed;
                out.push(Fetched::Manifest(Ok(Some(manifest.timelapse.clone()))));
                self.destinations.entry(String::new()).or_default().state =
                    DestinationState::Ready(Box::new(manifest));
            }
            Done::Root(Ok(Some(Root::Directory(manifest)))) => {
                self.layout = Layout::Directory;
                out.push(Fetched::Manifest(Ok(Some(manifest))));
            }
            Done::Root(Ok(None)) => out.push(Fetched::Manifest(Ok(None))),
            Done::Root(Err(error)) => out.push(Fetched::Manifest(Err(error))),
            Done::Destination(prefix, result) => {
                let destination = self.destinations.entry(prefix).or_default();
                destination.state = match result {
                    Ok(Some(manifest)) => DestinationState::Ready(Box::new(manifest)),
                    Ok(None) => DestinationState::Missing,
                    Err(error) => DestinationState::Failed(format!("{error:#}")),
                };
                let replaced = destination.replaced.take();
                let unchanged = matches!(
                    (&replaced, &destination.state),
                    (Some(old), DestinationState::Ready(new)) if old == new
                );
                destination.unchanged = unchanged.then(Instant::now);
            }
            Done::Chunk(prefix, generation, id, result) => {
                let destination = self.destinations.entry(prefix).or_default();
                // Its manifest was replaced since: the chunk is asked for again under the new one.
                if generation != destination.generation {
                    return;
                }
                let state = match result {
                    Ok(pages) => ChunkState::Ready(pages),
                    Err(error) => ChunkState::Failed(format!("{error:#}")),
                };
                destination.chunks.insert(id, state);
            }
            Done::Fetched(fetched) => out.extend(fetched),
            Done::Many(dones) => dones.into_iter().for_each(|done| self.settle(done, out)),
            Done::TrendChunk(period, generation, files) => {
                let destination = self.destinations.entry(String::new()).or_default();
                if generation != destination.generation {
                    return;
                }
                let state = match files {
                    Ok(files) => TrendChunkState::Ready(files),
                    Err(error) => TrendChunkState::Failed(format!("{error:#}")),
                };
                destination.trend_chunks.insert(period, state);
            }
            Done::Stale(prefix, generation, held) => {
                let destination = self.destinations.entry(prefix.clone()).or_default();
                if generation == destination.generation {
                    if destination.unchanged.is_some_and(|at| !due(at)) {
                        let error = format!("a pack of {}/{prefix} is missing", self.base);
                        match held {
                            Held::Chunk(id) => {
                                destination.chunks.insert(id, ChunkState::Failed(error));
                            }
                            Held::TrendChunk(period) => {
                                destination.trend_chunks.insert(period, TrendChunkState::Failed(error));
                            }
                            Held::Jobs(jobs) => out.extend(jobs.into_iter().map(|job| failed(job, &error))),
                        }
                        return;
                    }
                    // Fetch the manifest again; whatever the old one started finds its pack
                    // gone too, and waits for the new one.
                    if let DestinationState::Ready(manifest) = std::mem::take(&mut destination.state) {
                        destination.replaced = Some(manifest);
                    }
                    destination.generation += 1;
                    destination.chunks.clear();
                    destination.trend_chunks.clear();
                }
                // A chunk is asked for again by the jobs waiting on it; these wait again.
                if let Held::Jobs(jobs) = held {
                    for job in jobs.into_iter().rev() {
                        self.queue.push_front(job);
                    }
                }
            }
        }
    }

    /// The generation of the manifest of the destination at `prefix`.
    fn generation(&self, prefix: &str) -> u64 {
        self.destinations.get(prefix).map_or(0, |destination| destination.generation)
    }

    /// Where `page`'s chunk stands, requesting what it needs if there is room for a request
    /// as `urgent` as the job asking.
    fn lookup(&mut self, page: PageId, urgent: bool) -> Lookup {
        let Layout::Packed = self.layout else {
            return Lookup::Wait;
        };
        let prefix = String::new();
        let room = self.room(urgent, 1);
        let destination = self.destinations.entry(prefix.clone()).or_default();
        let want = match &destination.state {
            DestinationState::Unrequested if room => {
                destination.state = DestinationState::Loading;
                Want::Destination(prefix)
            }
            DestinationState::Unrequested | DestinationState::Loading => return Lookup::Wait,
            DestinationState::Missing => return Lookup::Page(None, prefix),
            DestinationState::Failed(error) => return Lookup::Fail(error.clone()),
            DestinationState::Ready(manifest) => {
                let id = ChunkId::of(page);
                let Some(at) = manifest.chunk(page) else {
                    return Lookup::Page(None, prefix);
                };
                match destination.chunks.get(&id) {
                    None if room => {
                        destination.chunks.insert(id, ChunkState::Loading);
                        Want::Chunk(prefix, destination.generation, id, at)
                    }
                    None | Some(ChunkState::Loading) => return Lookup::Wait,
                    Some(ChunkState::Failed(error)) => return Lookup::Fail(error.clone()),
                    Some(ChunkState::Ready(pages)) => {
                        return Lookup::Page(pages.get(&(page.x, page.y)).cloned(), prefix);
                    }
                }
            }
        };
        self.issue(want);
        Lookup::Wait
    }

    /// Where the trend file at `path` is in the root destination's packs, requesting its
    /// period's trend chunk if there is room.
    fn trend_lookup(&mut self, path: &str) -> TrendLookup {
        let room = self.room(true, 1);
        let destination = self.destinations.entry(String::new()).or_default();
        // A missing pack retired its manifest: fetch it again.
        if room && matches!(destination.state, DestinationState::Unrequested) {
            destination.state = DestinationState::Loading;
            self.issue(Want::Destination(String::new()));
            return TrendLookup::Wait;
        }
        let manifest = match &destination.state {
            DestinationState::Ready(manifest) => manifest,
            DestinationState::Failed(error) => return TrendLookup::Fail(error.clone()),
            DestinationState::Missing => return TrendLookup::Absent,
            DestinationState::Unrequested | DestinationState::Loading => return TrendLookup::Wait,
        };
        if path == trends::INDEX {
            return manifest.trend_index.map_or(TrendLookup::Absent, TrendLookup::At);
        }
        let Some((period, file)) = trend_period(path) else {
            return TrendLookup::Fail(format!("{path} isn't a trend file"));
        };
        let Some(&chunk) = manifest.trends.get(&period) else {
            return TrendLookup::Absent;
        };
        match destination.trend_chunks.get(&period) {
            Some(TrendChunkState::Ready(files)) => files.get(file).copied().map_or(TrendLookup::Absent, TrendLookup::At),
            Some(TrendChunkState::Failed(error)) => TrendLookup::Fail(error.clone()),
            Some(TrendChunkState::Loading) => TrendLookup::Wait,
            None if room => {
                destination.trend_chunks.insert(period.clone(), TrendChunkState::Loading);
                let generation = destination.generation;
                self.issue(Want::TrendChunk(period, generation, chunk));
                TrendLookup::Wait
            }
            None => TrendLookup::Wait,
        }
    }

    /// Start `want`'s requests: one, or one per run of segment parts.
    fn issue(&mut self, want: Want) {
        let one = |path: String, range: Option<Range<u64>>| vec![(path, range)];
        let fetches = match &want {
            Want::Manifest => one(manifest::MANIFEST.to_owned(), None),
            Want::Destination(prefix) => one(format!("{prefix}{}", manifest::MANIFEST), None),
            Want::Chunk(prefix, _, _, at) => {
                one(format!("{prefix}{}", pack_key(at.pack)), Some(at.range()))
            }
            Want::File(Job::Index(page)) => one(manifest::index_path(*page), None),
            Want::File(Job::Segment(page, n)) => one(manifest::segment_path(*page, *n), None),
            Want::File(Job::TrendIndex) => one(trends::INDEX.to_owned(), None),
            Want::File(Job::Trend(path)) => one(path.clone(), None),
            Want::File(Job::Manifest) => unreachable!("the manifest is its own want"),
            Want::TrendChunk(_, _, at) | Want::Trend(_, _, at) => {
                one(pack_key(at.pack), Some(at.range()))
            }
            Want::Segments { prefix, runs, .. } => runs
                .iter()
                .map(|(range, members)| {
                    let pack = members[0].3.pack;
                    (format!("{prefix}{}", pack_key(pack)), Some(range.clone()))
                })
                .collect(),
        };
        let count = fetches.len();
        self.requests += count;
        self.shared.lock().expect("loader poisoned").in_flight += count;
        let (shared, wake) = (self.shared.clone(), self.wake.clone());
        let started = Instant::now();
        // A want is done once all its bytes are fetched and decoded.
        let finish = {
            let shared = shared.clone();
            move |done: Done| {
                let seconds = started.elapsed().as_secs_f64();
                let mut shared = shared.lock().expect("loader poisoned");
                shared.latency += LATENCY_WEIGHT * (seconds - shared.latency);
                shared.in_flight -= count;
                shared.done.push(done);
                drop(shared);
                wake();
            }
        };
        let gather = Arc::new(Mutex::new(Fetches {
            bytes: (0..count).map(|_| None).collect(),
            left: count,
            then: Some(Box::new(move |bytes| outcome(want, bytes, &shared, finish))),
        }));
        for (i, (path, range)) in fetches.into_iter().enumerate() {
            let gather = gather.clone();
            self.get(path, range, move |bytes| {
                let mut gather = gather.lock().expect("loader poisoned");
                gather.bytes[i] = Some(bytes);
                gather.left -= 1;
                if gather.left > 0 {
                    return;
                }
                let then = gather.then.take().expect("a want finishes once");
                let bytes = std::mem::take(&mut gather.bytes);
                drop(gather);
                then(bytes.into_iter().map(|b| b.expect("every fetch landed")).collect());
            });
        }
    }

    /// Fetch `path` under the base, or `range` of it, and hand its bytes to `done`, off the
    /// calling thread where the platform allows.
    fn get(
        &self,
        path: String,
        range: Option<Range<u64>>,
        done: impl FnOnce(Bytes) + Send + 'static,
    ) {
        let location = format!("{}/{path}", self.base);
        #[cfg(not(target_arch = "wasm32"))]
        if !location.starts_with("http://") && !location.starts_with("https://") {
            std::thread::spawn(move || done(read_file(&location, range)));
            return;
        }
        let mut request = ehttp::Request::get(&location);
        if let Some(range) = &range {
            request
                .headers
                .insert("Range", format!("bytes={}-{}", range.start, range.end - 1));
        }
        ehttp::fetch(request, move |response| {
            done(match response {
                Ok(r) if r.status == 404 => Ok(None),
                // A server that ignores Range sends the whole file.
                Ok(r) if r.status == 200 && range.is_some() => {
                    let range = range.expect("checked");
                    let slice = r.bytes.get(range.start as usize..range.end as usize);
                    slice
                        .map(|bytes| Some(bytes.to_vec()))
                        .with_context(|| format!("{location} ends early"))
                }
                Ok(r) if r.ok => Ok(Some(r.bytes)),
                Ok(r) => Err(anyhow::anyhow!(
                    "GET {location}: {} {}",
                    r.status,
                    r.status_text
                )),
                Err(error) => Err(anyhow::anyhow!("GET {location}: {error}")),
            })
        });
    }
}

/// A local file, or `range` of it; `None` if it doesn't exist.
#[cfg(not(target_arch = "wasm32"))]
fn read_file(location: &str, range: Option<Range<u64>>) -> Bytes {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(location) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(anyhow::Error::new(error).context(location.to_owned())),
    };
    let mut bytes = Vec::new();
    match range {
        None => file.read_to_end(&mut bytes),
        Some(range) => {
            bytes.resize((range.end - range.start) as usize, 0);
            file.seek(SeekFrom::Start(range.start))
                .and_then(|_| file.read_exact(&mut bytes))
                .map(|()| bytes.len())
        }
    }
    .with_context(|| location.to_owned())?;
    Ok(Some(bytes))
}

/// One want's fetches, until the last lands.
struct Fetches {
    bytes: Vec<Option<Bytes>>,
    left: usize,
    then: Option<Box<dyn FnOnce(Vec<Bytes>) + Send>>,
}

/// What a want's fetched bytes mean (one entry per fetch), handed to `finish` once any
/// segments in them are decoded.
fn outcome(
    want: Want,
    mut fetched: Vec<Bytes>,
    shared: &Mutex<Shared>,
    finish: impl FnOnce(Done) + Send + 'static,
) {
    let palette = || shared.lock().expect("loader poisoned").palette.clone();
    if let Want::Segments { prefix, generation, runs } = want {
        return segments(prefix, generation, runs, fetched, &palette(), finish);
    }
    let bytes = fetched.pop().expect("one fetch");
    let done = match want {
        Want::Manifest => {
            let root = bytes.and_then(|bytes| bytes.map(|bytes| root(&bytes)).transpose());
            if let Ok(Some(root)) = &root {
                let palette = match root {
                    Root::Directory(manifest) => &manifest.palette,
                    Root::Packed(manifest) => &manifest.timelapse.palette,
                };
                shared.lock().expect("loader poisoned").palette = palette.as_slice().into();
            }
            Done::Root(root)
        }
        Want::Destination(prefix) => {
            let manifest =
                bytes.and_then(|bytes| bytes.map(|bytes| packed(&bytes, &prefix)).transpose());
            Done::Destination(prefix, manifest)
        }
        Want::Chunk(prefix, generation, id, _) => match bytes {
            Ok(None) => Done::Stale(prefix, generation, Held::Chunk(id)),
            bytes => {
                let chunk = bytes.and_then(|bytes| {
                    let chunk: pack::Chunk = decode_chunk(&bytes.unwrap_or_default())?;
                    Ok(chunk
                        .pages
                        .into_iter()
                        .map(|page| ((page.x, page.y), page))
                        .collect())
                });
                Done::Chunk(prefix, generation, id, chunk)
            }
        },
        Want::File(Job::Index(page)) => {
            let index = bytes.and_then(|b| {
                b.map(|b| serde_json::from_slice(&b))
                    .transpose()
                    .map_err(Into::into)
            });
            Done::Fetched(vec![Fetched::Index(page, index)])
        }
        Want::File(Job::Segment(page, n)) => match bytes {
            Ok(Some(bytes)) => {
                return decode_all(vec![(page, n, Ok(bytes.into()))], &palette(), finish);
            }
            missing => Done::Fetched(vec![Fetched::Segment(page, n, missing.map(|_| None))]),
        },
        Want::File(Job::Manifest) => unreachable!("the manifest is its own want"),
        Want::File(Job::TrendIndex) => Done::Fetched(vec![trend(trends::INDEX.to_owned(), bytes)]),
        Want::File(Job::Trend(path)) => Done::Fetched(vec![trend(path, bytes)]),
        Want::Trend(path, generation, _) => match bytes {
            Ok(None) => {
                let job = if path == trends::INDEX { Job::TrendIndex } else { Job::Trend(path) };
                Done::Stale(String::new(), generation, Held::Jobs(vec![job]))
            }
            bytes => Done::Fetched(vec![trend(path, bytes)]),
        },
        Want::TrendChunk(period, generation, _) => match bytes {
            Ok(None) => Done::Stale(String::new(), generation, Held::TrendChunk(period)),
            bytes => {
                let files = bytes.and_then(|bytes| Ok(decode_chunk::<TrendChunk>(&bytes.unwrap_or_default())?.files));
                Done::TrendChunk(period, generation, files)
            }
        },
        Want::Segments { .. } => unreachable!("segments are handled above"),
    };
    finish(done);
}

/// The segments whose parts `runs` fetched (`fetched`, one per run in order), each joined
/// from its parts and decoded, handed to `finish`. A pack gone means a replaced manifest: the
/// segments with parts in it wait for it again. A failed fetch fails the segments with parts
/// in it.
fn segments(
    prefix: String,
    generation: u64,
    runs: Vec<Run>,
    fetched: Vec<Bytes>,
    palette: &[[u8; 4]],
    finish: impl FnOnce(Done) + Send + 'static,
) {
    let packs: Vec<_> = fetched.into_iter().map(|bytes| bytes.map_err(|error| format!("{error:#}"))).collect();
    // Each segment's parts, by part number, and the segments with a part in a pack gone.
    let mut parts: BTreeMap<_, BTreeMap<usize, Part>> = BTreeMap::new();
    let mut stale = BTreeSet::new();
    for ((range, members), bytes) in runs.iter().zip(&packs) {
        for &(page, n, part, at) in members {
            let start = (at.offset - range.start) as usize;
            let bytes = match bytes {
                Ok(Some(bytes)) => Ok(bytes.get(start..start + at.len as usize)),
                Ok(None) => {
                    stale.insert((page, n));
                    continue;
                }
                Err(error) => Err(error.as_str()),
            };
            parts.entry((page, n)).or_default().insert(part, bytes);
        }
    }
    parts.retain(|segment, _| !stale.contains(segment));
    let joined: Vec<_> = parts.into_iter().map(|((page, n), parts)| {
        let parts = parts.into_values().collect::<Result<Option<Vec<&[u8]>>, &str>>();
        let bytes = match parts {
            Ok(Some(parts)) if parts.len() == 1 => Ok(Cow::Borrowed(parts[0])),
            Ok(Some(parts)) => Ok(Cow::Owned(parts.concat())),
            Ok(None) => Err(anyhow::anyhow!("a segment past the bytes fetched")),
            Err(error) => Err(anyhow::anyhow!("{error}")),
        };
        (page, n, bytes)
    }).collect();
    if stale.is_empty() {
        return decode_all(joined, palette, finish);
    }
    let jobs = stale.into_iter().map(|(page, n)| Job::Segment(page, n));
    let stale = Done::Stale(prefix, generation, Held::Jobs(jobs.collect()));
    if joined.is_empty() {
        return finish(stale);
    }
    decode_all(joined, palette, move |decoded| finish(Done::Many(vec![decoded, stale])));
}

/// A part of a segment fetched: its bytes, `None` for one past the bytes fetched, or why its
/// run failed.
type Part<'a> = Result<Option<&'a [u8]>, &'a str>;

/// A segment's page, number, and its bytes or why there are none.
type Joined<'a> = (PageId, usize, anyhow::Result<Cow<'a, [u8]>>);

/// Segments being decoded for one request, until the last lands.
struct Gather {
    fetched: Vec<Fetched>,
    left: usize,
    finish: Option<Box<dyn FnOnce(Done) + Send>>,
}

/// Decode each of `segments` with [`decode`], then hand them all to `finish` as one
/// [`Done::Fetched`].
fn decode_all(
    segments: Vec<Joined<'_>>,
    palette: &[[u8; 4]],
    finish: impl FnOnce(Done) + Send + 'static,
) {
    let gather = Arc::new(Mutex::new(Gather {
        fetched: Vec::with_capacity(segments.len()),
        left: segments.len(),
        finish: Some(Box::new(finish)),
    }));
    for (page, n, bytes) in segments {
        let gather = gather.clone();
        let land = move |decoder: anyhow::Result<Decoder>| {
            let mut gather = gather.lock().expect("loader poisoned");
            gather
                .fetched
                .push(Fetched::Segment(page, n, decoder.map(Some)));
            gather.left -= 1;
            if gather.left == 0 {
                let finish = gather.finish.take().expect("a request finishes once");
                let fetched = std::mem::take(&mut gather.fetched);
                drop(gather);
                finish(Done::Fetched(fetched));
            }
        };
        match bytes {
            Ok(bytes) => decode(&bytes, palette, land),
            Err(error) => land(Err(error)),
        }
    }
}

/// `job` failed with `error`.
fn failed(job: Job, error: &str) -> Fetched {
    let error = anyhow::anyhow!("{error}");
    match job {
        Job::Manifest => Fetched::Manifest(Err(error)),
        Job::Index(page) => Fetched::Index(page, Err(error)),
        Job::Segment(page, n) => Fetched::Segment(page, n, Err(error)),
        Job::TrendIndex => Fetched::TrendIndex(Err(error)),
        Job::Trend(path) => Fetched::Trend(path, Err(error)),
    }
}

/// What the trend file at `path` holds: the index, or a block file's bytes.
fn trend(path: String, bytes: Bytes) -> Fetched {
    if path != trends::INDEX {
        return Fetched::Trend(path, bytes);
    }
    let index = bytes.and_then(|bytes| bytes.map(|bytes| serde_json::from_slice(&bytes)).transpose().map_err(Into::into));
    Fetched::TrendIndex(index.context("reading the trend index"))
}

/// A trend block file's period, `<grain>/<period>`, and its path within the period.
fn trend_period(path: &str) -> Option<(String, &str)> {
    let mut parts = path.strip_prefix("trends/")?.splitn(3, '/');
    let (grain, period, file) = (parts.next()?, parts.next()?, parts.next()?);
    Some((format!("{grain}/{period}"), file))
}

/// Decode a segment and hand the decoder to `done`: here, natively, since the loader already
/// runs off the render thread.
#[cfg(not(target_arch = "wasm32"))]
fn decode(
    bytes: &[u8],
    palette: &[[u8; 4]],
    done: impl FnOnce(anyhow::Result<Decoder>) + Send + 'static,
) {
    done(wpa_codec::Parts::decode(bytes, palette).and_then(Decoder::from_parts));
}

/// On the web, in a worker: see [`crate::decode`].
#[cfg(target_arch = "wasm32")]
use crate::decode::decode;

/// The root manifest, in either layout.
fn root(bytes: &[u8]) -> anyhow::Result<Root> {
    let manifest: Manifest = serde_json::from_slice(bytes).context("reading manifest.json")?;
    match manifest.format {
        manifest::FORMAT => Ok(Root::Directory(manifest)),
        pack::FORMAT => Ok(Root::Packed(packed(bytes, "")?)),
        format => anyhow::bail!(
            "This timelapse is format {format}, and the player reads formats {} and {}. Encode it again with wpa-encode.",
            manifest::FORMAT,
            pack::FORMAT
        ),
    }
}

/// A destination's format-4 manifest.
fn packed(bytes: &[u8], prefix: &str) -> anyhow::Result<PackedManifest> {
    let manifest: PackedManifest =
        serde_json::from_slice(bytes).with_context(|| format!("reading {prefix}manifest.json"))?;
    anyhow::ensure!(
        manifest.timelapse.format == pack::FORMAT,
        "{prefix}manifest.json is format {}, not {}",
        manifest.timelapse.format,
        pack::FORMAT
    );
    Ok(manifest)
}

/// A part of a segment wanted: its page, number, which part, and location.
type Member = (PageId, usize, usize, Location);
/// One Range request for segments: the byte range of a pack, and the parts in it.
type Run = (Range<u64>, Vec<Member>);

/// The segments `runs` hold parts of, each once.
fn segments_of(runs: &[Run]) -> impl Iterator<Item = (PageId, usize)> {
    let segments: BTreeSet<(PageId, usize)> = runs
        .iter()
        .flat_map(|(_, members)| members.iter().map(|&(page, n, ..)| (page, n)))
        .collect();
    segments.into_iter()
}

/// The segments wanted in `batch` (each with its destination folder and parts in order), as
/// one request per run of a pack whose gaps are at most [`GAP`], in pack order. Runs holding
/// parts of one segment go in one group, with its destination folder: a group is issued
/// whole, so every segment's parts come in together.
fn coalesce(batch: Vec<(String, PageId, usize, Vec<Location>)>) -> Vec<(String, Vec<Run>)> {
    let mut parts: Vec<(String, Member)> = batch
        .into_iter()
        .flat_map(|(prefix, page, n, parts)| {
            let parts = parts.into_iter().enumerate();
            parts.map(move |(part, at)| (prefix.clone(), (page, n, part, at)))
        })
        .collect();
    parts.sort_by(|(a, x), (b, y)| (a, x.3.pack, x.3.offset).cmp(&(b, y.3.pack, y.3.offset)));
    let mut runs: Vec<(String, Run)> = Vec::new();
    for (prefix, member) in parts {
        let at = member.3;
        match runs.last_mut() {
            Some((last, (range, members)))
                if *last == prefix && members[0].3.pack == at.pack && at.offset <= range.end + GAP =>
            {
                range.end = range.end.max(at.range().end);
                members.push(member);
            }
            _ => runs.push((prefix, (at.range(), vec![member]))),
        }
    }
    // Join runs sharing a segment, each group under its earliest run.
    fn root(group: &mut [usize], mut run: usize) -> usize {
        while group[run] != run {
            group[run] = group[group[run]];
            run = group[run];
        }
        run
    }
    let mut group: Vec<usize> = (0..runs.len()).collect();
    let mut first: HashMap<(PageId, usize), usize> = HashMap::new();
    for (run, (_, (_, members))) in runs.iter().enumerate() {
        for &(page, n, ..) in members {
            let other = *first.entry((page, n)).or_insert(run);
            let (a, b) = (root(&mut group, run), root(&mut group, other));
            group[a.max(b)] = a.min(b);
        }
    }
    let mut groups: BTreeMap<usize, (String, Vec<Run>)> = BTreeMap::new();
    for (run, (prefix, members)) in runs.into_iter().enumerate() {
        let entry = groups.entry(root(&mut group, run));
        entry.or_insert_with(|| (prefix, Vec::new())).1.push(members);
    }
    groups.into_values().collect()
}
