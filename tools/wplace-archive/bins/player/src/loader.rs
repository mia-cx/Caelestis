//! Fetches a timelapse's files off the render path: from a local directory on a worker
//! thread, or over HTTP (always, on the web). Results queue up until [`Loader::drain`].
//!
//! A timelapse is either of two layouts, which its `manifest.json` tells apart:
//!
//! - **Format 4**, as published to a bucket (`wpa_codec::pack`): a page's segments are byte
//!   ranges of packs, which its index chunk names, a range per part of a segment published in
//!   parts. The loader fetches the destination's manifest, then each chunk the pages asked
//!   for, then their segments. Nearby parts in the same pack can share a Range request
//!   within [`GAP`]. Previews, recordings at the playhead and speculative reads travel
//!   separately so slower downloads cannot hold up an earlier image.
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
//! the view draws now, then what can wait, then jobs held until the view resolves.
//! Queued fetches start in that order, and one that can wait starts only once every
//! fetch for what is drawn has, into slots of its own, so it never takes one from what is
//! drawn. Segments fetched wait for a decoder ([`crate::decode`]) the same way: each frame a
//! free worker takes the one the focus ranks first. Fetches and decodes the focus no longer
//! names are dropped and handed back as [`Fetched::Dropped`], so panning, zooming past a
//! level or changing speed never leaves work for what is gone ahead of what is on screen.
//! The manifest and trend files are asked for once, small, and always urgent: the focus never
//! drops them.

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
use wpa_view::chain::FirstCapture;

use crate::decode;

/// Requests in flight at once for what the view draws. A 1600×1000 view blends two levels:
/// up to about 5×4 pages of the finer and 3×3 of the coarser, a request per run of them in
/// pack order, plus chunks. 32 lets a whole level's requests run together, so a few slow
/// reads (a cold read into a pack Cloudflare hasn't cached) never hold up the rest. Browsers
/// multiplex them over one HTTP/2 or HTTP/3 connection, which takes 100 streams or more.
const MAX_IN_FLIGHT: usize = 32;
/// Requests in flight at once for what can wait, beside those for what the view draws: their
/// slots are their own, so what the view draws always finds room, and what can wait shares
/// the connection rather than waiting for it to empty.
const LATER_IN_FLIGHT: usize = MAX_IN_FLIGHT / 2;
/// Bytes of segments fetched and waiting for a decoder past which no more segments that can
/// wait are fetched: decoding, not the network, is what holds them up then.
const BACKLOG: usize = 64 << 20;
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
/// A keyframe-only preview uses the normal fetch and decode path, but never a
/// timeline index (even after a manifest refresh adds more segments).
pub(crate) const SNAPSHOT: usize = usize::MAX;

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
    /// A segment's bytes, all its parts joined, to wait for a decoder.
    Encoded(PageId, usize, Vec<u8>),
    TrendChunk(String, u64, anyhow::Result<BTreeMap<String, Location>>),
    /// A pack the destination's manifest of that generation named is gone.
    Stale(String, u64, Held),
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
#[derive(Clone, Copy)]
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

enum Lookup<T> {
    /// What was read from its entry (`None` with no history), and its destination's folder.
    Page(T, String),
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
    pub(crate) first_capture: FirstCapture,
    destinations: HashMap<String, Destination>,
    requests: usize,
    /// Each job the last [`Loader::focus`] named, by urgency (0 first); `None` until the
    /// player names any, when everything queued is wanted, first come first served.
    focus: Option<HashMap<Job, usize>>,
    /// The last rank using the slots reserved for the dominant level.
    drawn: usize,
    /// The last rank at the playhead, including the other level of the blend.
    visible: usize,
    /// Higher ranks stay queued, even with spare connections.
    start_through: usize,
    /// Segments fetched whole and waiting for a decoder, oldest first.
    encoded: Vec<(PageId, usize, Vec<u8>)>,
}

struct Shared {
    done: Vec<Done>,
    /// Requests in flight for what the view draws, and for what can wait.
    in_flight: [usize; 2],
    /// Segments out at a decoder.
    decoding: usize,
    /// The manifest's palette, which segments are decoded with; set when it loads.
    palette: Arc<[[u8; 4]]>,
    /// How long a request takes, in seconds: a moving average.
    latency: f64,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            done: Vec::new(),
            in_flight: [0; 2],
            decoding: 0,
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
            first_capture: FirstCapture::AtCapture,
            destinations: HashMap::new(),
            requests: 0,
            focus: None,
            drawn: 0,
            visible: 0,
            start_through: 0,
            encoded: Vec::new(),
        }
    }

    /// Follow a second moment with independent request priorities and decoders. Start
    /// with the same manifest, so both sides address the same published packs.
    pub fn for_comparison(&self) -> Self {
        let wake = self.wake.clone();
        let mut other = Self::new(&self.base, move || wake());
        other.layout = self.layout;
        other.first_capture = self.first_capture;
        other.shared.lock().expect("new loader").palette = self.shared.lock().expect("loader poisoned").palette.clone();
        if let Some(DestinationState::Ready(root)) = self.destinations.get("").map(|d| &d.state) {
            other.destinations.entry(String::new()).or_default().state = DestinationState::Ready(root.clone());
        }
        other
    }

    /// Name the dominant level, its blend partner, look-ahead and deferred work,
    /// each most urgent first. The next [`drain`](Self::drain)
    /// starts queued fetches and decodes in this order. Fetches that can wait use their
    /// own slots once everything drawn has started. Deferred downloads stay queued
    /// only while each frame renews them. Unnamed jobs return as [`Fetched::Dropped`].
    /// The manifest is always wanted, first.
    pub fn focus(
        &mut self,
        drawn: impl IntoIterator<Item = Job>,
        blend: impl IntoIterator<Item = Job>,
        later: impl IntoIterator<Item = Job>,
        deferred: impl IntoIterator<Item = Job>,
    ) {
        fn append(focus: &mut HashMap<Job, usize>, jobs: impl IntoIterator<Item = Job>) -> usize {
            for job in jobs {
                let rank = focus.len();
                focus.entry(job).or_insert(rank);
            }
            focus.len() - 1
        }
        let mut focus = HashMap::from([(Job::Manifest, 0)]);
        self.drawn = append(&mut focus, drawn);
        self.visible = append(&mut focus, blend);
        self.start_through = append(&mut focus, later);
        append(&mut focus, deferred);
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

    /// Time of this page's optional current image in the loaded index.
    pub(crate) fn snapshot_time(&self, page: PageId) -> Option<u64> {
        let chunk = self.destinations.get("")?.chunks.get(&ChunkId::of(page))?;
        let ChunkState::Ready(pages) = chunk else { return None };
        let entry = pages.get(&(page.x, page.y))?;
        entry.latest?;
        Some(entry.segments.last()?.end_ms)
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

    /// Whether anything is queued, in flight, waiting for a decoder or decoding.
    pub fn busy(&self) -> bool {
        let shared = self.shared.lock().expect("loader poisoned");
        let working = shared.in_flight != [0; 2] || shared.decoding > 0 || !shared.done.is_empty();
        working || !self.queue.is_empty() || !self.encoded.is_empty()
    }

    /// Take in finished requests and decodes, hand free decoders the most urgent segments
    /// fetched, start queued requests up to the in-flight limits, and return every finished
    /// fetch.
    pub fn drain(&mut self) -> Vec<Fetched> {
        #[cfg(target_arch = "wasm32")]
        decode::settle();
        let done = std::mem::take(&mut self.shared.lock().expect("loader poisoned").done);
        let mut out = Vec::new();
        for done in done {
            self.settle(done, &mut out);
        }
        self.dispatch(&mut out);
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
            if self.rank(&job) > self.start_through || held && !urgent {
                waiting.push_back(job);
                continue;
            }
            let (room, before) = (self.room(urgent, 1), waiting.len());
            match (&self.layout, job.clone()) {
                (_, Job::Manifest) if room => self.issue(Want::Manifest, urgent),
                (Layout::Directory, Job::Index(_) | Job::Segment(..) | Job::TrendIndex | Job::Trend(_))
                    if room =>
                {
                    self.issue(Want::File(job), urgent)
                }
                (Layout::Packed, Job::TrendIndex) => match self.trend_lookup(trends::INDEX) {
                    TrendLookup::At(at) if room => {
                        self.issue(Want::Trend(trends::INDEX.to_owned(), self.generation(""), at), urgent)
                    }
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::TrendIndex(Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::TrendIndex(Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed, Job::Trend(path)) => match self.trend_lookup(&path) {
                    TrendLookup::At(at) if room => self.issue(Want::Trend(path, self.generation(""), at), urgent),
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::Trend(path, Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::Trend(path, Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed, Job::Index(page)) => match self.lookup(page, urgent, |entry| entry.map(ChunkPage::index)) {
                    Lookup::Page(index, _) => out.push(Fetched::Index(page, Ok(index))),
                    Lookup::Wait => waiting.push_back(job),
                    Lookup::Fail(error) => {
                        out.push(Fetched::Index(page, Err(anyhow::anyhow!(error))))
                    }
                },
                (Layout::Packed, Job::Segment(page, n)) => match self.lookup(page, urgent, |entry| {
                    let entry = entry?;
                    if n == SNAPSHOT {
                        return Some(vec![entry.latest?]);
                    }
                    Some(entry.segments.get(n)?.parts().collect::<Vec<_>>())
                }) {
                    Lookup::Page(Some(parts), prefix) => batch.push((prefix, page, n, parts)),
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
        // A range only delivers once its last byte arrives. The blend partner
        // shares request slots with look-ahead, but must finish independently.
        let class = |&(page, n, ..): &Member| (n == SNAPSHOT, self.rank(&Job::Segment(page, n)) <= self.visible);
        let mut groups = coalesce(batch, |a, b| class(a) == class(b));
        groups.sort_by_key(|(_, runs)| {
            let ranks = segments_of(runs).map(|(page, n)| self.rank(&Job::Segment(page, n)));
            ranks.min()
        });
        let backlog: usize = self.encoded.iter().map(|(.., bytes)| bytes.len()).sum();
        for (prefix, runs) in groups {
            let urgent = segments_of(&runs).any(|(page, n)| self.urgent(&Job::Segment(page, n)));
            if (urgent || !held && backlog < BACKLOG) && self.room(urgent, runs.len()) {
                let generation = self.generation(&prefix);
                self.issue(Want::Segments { prefix, generation, runs }, urgent);
            } else {
                // What can wait waits behind any group that couldn't start, so one too large
                // to share its slots still starts once they empty.
                held = true;
                waiting.extend(segments_of(&runs).map(|(page, n)| Job::Segment(page, n)));
            }
        }
        self.queue = waiting;
        // After a source switch we still drain the old recording, but it no
        // longer gets a focus. Let the next drain drop unrenewed deferrals
        // so they cannot keep the paused player repainting indefinitely.
        if let Some(focus) = &mut self.focus && focus.len() > self.start_through + 1 {
            focus.retain(|_, rank| *rank <= self.start_through);
        }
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
    /// start: within their own limit, or alone in it when they are more than it.
    fn room(&self, urgent: bool, requests: usize) -> bool {
        let (tier, limit) = if urgent { (0, MAX_IN_FLIGHT) } else { (1, LATER_IN_FLIGHT) };
        let in_flight = self.shared.lock().expect("loader poisoned").in_flight[tier];
        in_flight == 0 || in_flight + requests <= limit
    }

    /// Drop the segments waiting for a decoder that the focus no longer names, handing each
    /// back as [`Fetched::Dropped`], and hand each free worker the one it ranks first now.
    fn dispatch(&mut self, out: &mut Vec<Fetched>) {
        let (wanted, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut self.encoded)
            .into_iter()
            .partition(|&(page, n, _)| self.rank(&Job::Segment(page, n)) != usize::MAX);
        self.encoded = wanted;
        out.extend(gone.into_iter().map(|(page, n, _)| Fetched::Dropped(Job::Segment(page, n))));
        for _ in 0..decode::free() {
            let rank = |&(page, n, _): &(PageId, usize, Vec<u8>)| self.rank(&Job::Segment(page, n));
            let Some(next) = (0..self.encoded.len()).min_by_key(|&i| rank(&self.encoded[i])) else {
                return;
            };
            let (page, n, bytes) = self.encoded.remove(next);
            let (shared, wake) = (self.shared.clone(), self.wake.clone());
            let palette = {
                let mut shared = shared.lock().expect("loader poisoned");
                shared.decoding += 1;
                shared.palette.clone()
            };
            decode::decode(bytes, palette, move |decoder| {
                let mut shared = shared.lock().expect("loader poisoned");
                shared.decoding -= 1;
                shared.done.push(Done::Fetched(vec![Fetched::Segment(page, n, decoder.map(Some))]));
                drop(shared);
                wake();
            });
        }
    }

    /// Take in one finished request.
    fn settle(&mut self, done: Done, out: &mut Vec<Fetched>) {
        match done {
            Done::Root(Ok(Some(Root::Packed(manifest)))) => {
                self.layout = Layout::Packed;
                self.first_capture = FirstCapture::of(&manifest.timelapse);
                out.push(Fetched::Manifest(Ok(Some(manifest.timelapse.clone()))));
                self.destinations.entry(String::new()).or_default().state =
                    DestinationState::Ready(Box::new(manifest));
            }
            Done::Root(Ok(Some(Root::Directory(manifest)))) => {
                self.layout = Layout::Directory;
                self.first_capture = FirstCapture::of(&manifest);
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
            Done::Encoded(page, n, bytes) => self.encoded.push((page, n, bytes)),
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
    fn lookup<T>(&mut self, page: PageId, urgent: bool, read: impl FnOnce(Option<&ChunkPage>) -> T) -> Lookup<T> {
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
            DestinationState::Missing => return Lookup::Page(read(None), prefix),
            DestinationState::Failed(error) => return Lookup::Fail(error.clone()),
            DestinationState::Ready(manifest) => {
                let id = ChunkId::of(page);
                let Some(at) = manifest.chunk(page) else {
                    return Lookup::Page(read(None), prefix);
                };
                match destination.chunks.get(&id) {
                    None if room => {
                        destination.chunks.insert(id, ChunkState::Loading);
                        Want::Chunk(prefix, destination.generation, id, at)
                    }
                    None | Some(ChunkState::Loading) => return Lookup::Wait,
                    Some(ChunkState::Failed(error)) => return Lookup::Fail(error.clone()),
                    Some(ChunkState::Ready(pages)) => {
                        return Lookup::Page(read(pages.get(&(page.x, page.y))), prefix);
                    }
                }
            }
        };
        self.issue(want, urgent);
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
            self.issue(Want::Destination(String::new()), true);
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
                self.issue(Want::TrendChunk(period, generation, chunk), true);
                TrendLookup::Wait
            }
            None => TrendLookup::Wait,
        }
    }

    /// Start `want`'s requests, for what the view draws (`urgent`) or for what can wait: one,
    /// or one per run of segment parts. Each frees its slot as soon as its bytes are in.
    fn issue(&mut self, want: Want, urgent: bool) {
        let reads: Vec<(String, Option<Range<u64>>, Read)> = match want {
            Want::Segments { prefix, generation, runs } => {
                let scatter = Arc::new(Mutex::new(Scatter::new(prefix.clone(), generation, &runs)));
                runs.into_iter()
                    .map(|(range, members)| {
                        let path = format!("{prefix}{}", pack_key(members[0].3.pack));
                        let (scatter, start) = (scatter.clone(), range.start);
                        let read: Read = Box::new(move |bytes| {
                            scatter.lock().expect("loader poisoned").take(start, &members, bytes)
                        });
                        (path, Some(range), read)
                    })
                    .collect()
            }
            want => {
                let (path, range) = location(&want);
                let shared = self.shared.clone();
                vec![(path, range, Box::new(move |bytes| vec![outcome(want, bytes, &shared)]))]
            }
        };
        let tier = usize::from(!urgent);
        self.requests += reads.len();
        self.shared.lock().expect("loader poisoned").in_flight[tier] += reads.len();
        let (shared, wake) = (self.shared.clone(), self.wake.clone());
        let started = Instant::now();
        // A request's bytes are in: free its slot and take in what they mean.
        let land = move |done: Vec<Done>| {
            let seconds = started.elapsed().as_secs_f64();
            let mut shared = shared.lock().expect("loader poisoned");
            shared.latency += LATENCY_WEIGHT * (seconds - shared.latency);
            shared.in_flight[tier] -= 1;
            shared.done.extend(done);
            drop(shared);
            wake();
        };
        for (path, range, read) in reads {
            let land = land.clone();
            self.get(path, range, move |bytes| land(read(bytes)));
        }
    }

    /// Fetch `path` under the base, or `range` of it, and hand its bytes to `done`, off the
    /// calling thread where the platform allows. On the web, what the page fetched ahead
    /// ([`crate::web::prime`]) is taken instead.
    fn get(
        &self,
        path: String,
        range: Option<Range<u64>>,
        done: impl FnOnce(Bytes) + Send + 'static,
    ) {
        let location = format!("{}/{path}", self.base);
        #[cfg(target_arch = "wasm32")]
        if let Some(bytes) = crate::web::primed(&location, &range) {
            wasm_bindgen_futures::spawn_local(async move { done(bytes.await) });
            return;
        }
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

/// What a request does with its bytes: the outcomes they finish.
type Read = Box<dyn FnOnce(Bytes) -> Vec<Done> + Send>;

/// The path under the base, and the range of it, of a want's one request.
fn location(want: &Want) -> (String, Option<Range<u64>>) {
    match want {
        Want::Manifest => (manifest::MANIFEST.to_owned(), None),
        Want::Destination(prefix) => (format!("{prefix}{}", manifest::MANIFEST), None),
        Want::Chunk(prefix, _, _, at) => (format!("{prefix}{}", pack_key(at.pack)), Some(at.range())),
        Want::File(Job::Index(page)) => (manifest::index_path(*page), None),
        Want::File(Job::Segment(page, n)) => (manifest::segment_path(*page, *n), None),
        Want::File(Job::TrendIndex) => (trends::INDEX.to_owned(), None),
        Want::File(Job::Trend(path)) => (path.clone(), None),
        Want::File(Job::Manifest) => unreachable!("the manifest is its own want"),
        Want::TrendChunk(_, _, at) | Want::Trend(_, _, at) => (pack_key(at.pack), Some(at.range())),
        Want::Segments { .. } => unreachable!("segments come a request per run"),
    }
}

/// What a want of one request's bytes mean.
fn outcome(want: Want, bytes: Bytes, shared: &Mutex<Shared>) -> Done {
    match want {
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
            Ok(Some(bytes)) => Done::Encoded(page, n, bytes),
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
        Want::Segments { .. } => unreachable!("segments come a request per run"),
    }
}

/// A request group's segments as their parts come in, each handed on once all its own are.
struct Scatter {
    prefix: String,
    generation: u64,
    segments: HashMap<(PageId, usize), Gathered>,
}

/// A segment's parts as they come in.
#[derive(Default)]
struct Gathered {
    /// Its parts' bytes, by part number.
    parts: Vec<Vec<u8>>,
    /// Its parts still to come.
    left: usize,
    /// A pack holding a part is gone: the manifest was replaced.
    stale: bool,
    /// Why a request for a part failed.
    error: Option<String>,
}

impl Scatter {
    fn new(prefix: String, generation: u64, runs: &[Run]) -> Self {
        let mut segments: HashMap<_, Gathered> = HashMap::new();
        for &(page, n, part, _) in runs.iter().flat_map(|(_, members)| members) {
            let segment = segments.entry((page, n)).or_default();
            segment.left += 1;
            segment.parts.resize(segment.parts.len().max(part + 1), Vec::new());
        }
        Self { prefix, generation, segments }
    }

    /// Take in `bytes`, the run starting at `start` that holds `members`, and hand on each
    /// segment now all in: for a decoder, or failed with every other segment in a request
    /// that failed, or, its pack gone, to wait for the manifest fetched again.
    fn take(&mut self, start: u64, members: &[Member], bytes: Bytes) -> Vec<Done> {
        let (mut done, mut stale) = (Vec::new(), Vec::new());
        for &(page, n, part, at) in members {
            let segment = self.segments.get_mut(&(page, n)).expect("a segment of the group");
            match &bytes {
                Ok(Some(bytes)) => {
                    let from = (at.offset - start) as usize;
                    match bytes.get(from..from + at.len as usize) {
                        Some(slice) => segment.parts[part] = slice.to_vec(),
                        None => {
                            segment.error.get_or_insert_with(|| "a segment past the bytes fetched".to_owned());
                        }
                    }
                }
                Ok(None) => segment.stale = true,
                Err(error) => {
                    segment.error.get_or_insert_with(|| format!("{error:#}"));
                }
            }
            segment.left -= 1;
            if segment.left > 0 {
                continue;
            }
            let Gathered { mut parts, stale: gone, error, .. } = self.segments.remove(&(page, n)).expect("seen above");
            match error {
                _ if gone => stale.push(Job::Segment(page, n)),
                Some(error) => done.push(Done::Fetched(vec![Fetched::Segment(page, n, Err(anyhow::anyhow!(error)))])),
                None if parts.len() == 1 => done.push(Done::Encoded(page, n, parts.swap_remove(0))),
                None => done.push(Done::Encoded(page, n, parts.concat())),
            }
        }
        if !stale.is_empty() {
            done.push(Done::Stale(self.prefix.clone(), self.generation, Held::Jobs(stale)));
        }
        done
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
/// one request per compatible run of a pack whose gaps are at most [`GAP`], in pack order. Runs holding
/// parts of one segment go in one group, with its destination folder: a group is issued
/// whole, so every segment's parts come in together.
fn coalesce(
    batch: Vec<(String, PageId, usize, Vec<Location>)>,
    compatible: impl Fn(&Member, &Member) -> bool,
) -> Vec<(String, Vec<Run>)> {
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
                if *last == prefix && members[0].3.pack == at.pack && at.offset <= range.end + GAP
                    && compatible(&members[0], &member) =>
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
