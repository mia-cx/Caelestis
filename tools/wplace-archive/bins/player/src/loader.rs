//! Fetches a timelapse's files off the render path: from a local directory on a worker
//! thread, or over HTTP (always, on the web). Results queue up until [`Loader::drain`].
//!
//! A timelapse is either of two layouts, which its `manifest.json` tells apart:
//!
//! - **Format 4**, as published to a bucket (`wpa_codec::pack`): a page's segments are byte
//!   ranges of packs, which its index chunk names. The loader fetches a destination's
//!   manifest (each shard's too, for the levels a sharded archive keeps there), then each
//!   chunk the pages asked for, then their segments. Segments asked for in the same frame and
//!   lying in the same pack less than [`GAP`] apart come in one Range request, so a viewport
//!   of neighbouring pages, which pack order keeps together, costs a few requests.
//! - **Format 3**, a directory as the encoder writes it (`wpa_codec::manifest`): a file per
//!   page index and segment, fetched one by one. Local development plays these.
//!
//! A pack missing on the server means the manifest was replaced and its packs since deleted:
//! the loader fetches that destination's manifest again, once, and retries.
//!
//! The trend dataset (`wpa_codec::trends`) comes the same way: in a directory, a file each;
//! packed, the root manifest names the trend index and each period's trend chunk, which names
//! its block files, each fetched by a Range request. A sharded archive keeps the whole
//! canvas's trends at its root.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ops::Range;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use wpa_codec::Decoder;
use wpa_codec::manifest::{self, Manifest, PageIndex};
use wpa_codec::pack::{self, ChunkId, ChunkPage, Location, PackedManifest, TrendChunk, decode_chunk, pack_key};
use wpa_codec::trends::{self, TrendIndex};
use wpa_pyramid::{PageId, SHARD_LEVEL, shard_of_page};

/// Requests in flight at once. Enough to keep a connection busy without queueing a whole
/// screen of pages behind ones scrolled past.
const MAX_IN_FLIGHT: usize = 8;
/// Segments in one pack this close or closer come in one request: fetching the bytes between
/// them costs less than a request's round trip.
pub const GAP: u64 = 64 << 10;

/// A finished fetch. `Ok(None)` means the file doesn't exist: the page has no history, or
/// there is no timelapse at the loader's base.
pub enum Fetched {
    Manifest(anyhow::Result<Option<Manifest>>),
    Index(PageId, anyhow::Result<Option<PageIndex>>),
    Segment(PageId, usize, anyhow::Result<Option<Decoder>>),
    TrendIndex(anyhow::Result<Option<TrendIndex>>),
    /// A trend block file's bytes, by its path in a timelapse directory.
    Trend(String, anyhow::Result<Option<Vec<u8>>>),
}

/// What the player asked for.
#[derive(Clone)]
enum Job {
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
    Chunk(String, ChunkId, Location),
    /// A format-3 page index or segment.
    File(Job),
    /// Segments of one pack in the destination: each page, number and location, within
    /// `range`.
    Segments {
        prefix: String,
        range: Range<u64>,
        members: Vec<Member>,
    },
    /// A period's trend chunk, by `<grain>/<period>`.
    TrendChunk(String, Location),
    /// The trend index (`trends::INDEX`) or a block file, by path, in a pack.
    Trend(String, Location),
}

/// A request's outcome, read on whichever thread fetched it.
enum Done {
    Root(anyhow::Result<Option<Root>>),
    Destination(String, anyhow::Result<Option<PackedManifest>>),
    Chunk(
        String,
        ChunkId,
        anyhow::Result<HashMap<(u16, u16), ChunkPage>>,
    ),
    Fetched(Vec<Fetched>),
    TrendChunk(String, anyhow::Result<BTreeMap<String, Location>>),
    /// A pack the destination's manifest named is gone: the chunk or these jobs wait for it
    /// again.
    Stale(String, Option<ChunkId>, Vec<Job>),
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
    Packed { shards: Option<u32> },
}

#[derive(Default)]
struct Destination {
    state: DestinationState,
    chunks: HashMap<ChunkId, ChunkState>,
    /// Each period's trend chunk, by `<grain>/<period>`.
    trend_chunks: HashMap<String, TrendChunkState>,
    /// Whether its manifest was fetched again after a pack went missing.
    reloaded: bool,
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
}

#[derive(Default)]
struct Shared {
    done: Vec<Done>,
    in_flight: usize,
    /// The manifest's palette, which segments are decoded with; set when it loads.
    palette: Arc<[[u8; 4]]>,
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
        }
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
        let done = std::mem::take(&mut self.shared.lock().expect("loader poisoned").done);
        let mut out = Vec::new();
        for done in done {
            self.settle(done, &mut out);
        }
        let mut waiting = VecDeque::new();
        let mut batch = Vec::new();
        while let Some(job) = self.queue.pop_front() {
            match (&self.layout, job.clone()) {
                (_, Job::Manifest) if self.room() => self.issue(Want::Manifest),
                (Layout::Directory, Job::Index(_) | Job::Segment(..) | Job::TrendIndex | Job::Trend(_))
                    if self.room() =>
                {
                    self.issue(Want::File(job))
                }
                (Layout::Packed { .. }, Job::TrendIndex) => match self.trend_lookup(trends::INDEX) {
                    TrendLookup::At(at) if self.room() => self.issue(Want::Trend(trends::INDEX.to_owned(), at)),
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::TrendIndex(Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::TrendIndex(Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed { .. }, Job::Trend(path)) => match self.trend_lookup(&path) {
                    TrendLookup::At(at) if self.room() => self.issue(Want::Trend(path, at)),
                    TrendLookup::At(_) | TrendLookup::Wait => waiting.push_back(job),
                    TrendLookup::Absent => out.push(Fetched::Trend(path, Ok(None))),
                    TrendLookup::Fail(error) => out.push(Fetched::Trend(path, Err(anyhow::anyhow!(error)))),
                },
                (Layout::Packed { .. }, Job::Index(page)) => match self.lookup(page) {
                    Lookup::Page(entry, _) => {
                        out.push(Fetched::Index(page, Ok(entry.map(|entry| entry.index()))))
                    }
                    Lookup::Wait => waiting.push_back(job),
                    Lookup::Fail(error) => {
                        out.push(Fetched::Index(page, Err(anyhow::anyhow!(error))))
                    }
                },
                (Layout::Packed { .. }, Job::Segment(page, n)) => match self.lookup(page) {
                    Lookup::Page(Some(entry), prefix) if n < entry.segments.len() => {
                        batch.push((prefix, page, n, entry.segments[n].at));
                    }
                    Lookup::Page(..) => out.push(Fetched::Segment(page, n, Ok(None))),
                    Lookup::Wait => waiting.push_back(job),
                    Lookup::Fail(error) => {
                        out.push(Fetched::Segment(page, n, Err(anyhow::anyhow!(error))))
                    }
                },
                _ => waiting.push_back(job),
            }
        }
        for (prefix, range, members) in coalesce(batch) {
            if self.room() {
                self.issue(Want::Segments {
                    prefix,
                    range,
                    members,
                });
            } else {
                waiting.extend(
                    members
                        .into_iter()
                        .map(|(page, n, _)| Job::Segment(page, n)),
                );
            }
        }
        self.queue = waiting;
        out
    }

    fn room(&self) -> bool {
        self.shared.lock().expect("loader poisoned").in_flight < MAX_IN_FLIGHT
    }

    /// Take in one finished request.
    fn settle(&mut self, done: Done, out: &mut Vec<Fetched>) {
        match done {
            Done::Root(Ok(Some(Root::Packed(manifest)))) => {
                self.layout = Layout::Packed {
                    shards: manifest.shards,
                };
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
                destination.chunks.clear();
                destination.state = match result {
                    Ok(Some(manifest)) => DestinationState::Ready(Box::new(manifest)),
                    Ok(None) => DestinationState::Missing,
                    Err(error) => DestinationState::Failed(format!("{error:#}")),
                };
            }
            Done::Chunk(prefix, id, result) => {
                let state = match result {
                    Ok(pages) => ChunkState::Ready(pages),
                    Err(error) => ChunkState::Failed(format!("{error:#}")),
                };
                self.destinations
                    .entry(prefix)
                    .or_default()
                    .chunks
                    .insert(id, state);
            }
            Done::Fetched(fetched) => out.extend(fetched),
            Done::TrendChunk(period, files) => {
                let state = match files {
                    Ok(files) => TrendChunkState::Ready(files),
                    Err(error) => TrendChunkState::Failed(format!("{error:#}")),
                };
                self.destinations.entry(String::new()).or_default().trend_chunks.insert(period, state);
            }
            Done::Stale(prefix, chunk, jobs) => {
                let destination = self.destinations.entry(prefix.clone()).or_default();
                if destination.reloaded {
                    let error = format!("a pack of {}/{prefix} is missing", self.base);
                    for job in jobs {
                        if let Job::Segment(page, n) = job {
                            out.push(Fetched::Segment(page, n, Err(anyhow::anyhow!("{error}"))));
                        }
                    }
                    if let Some(id) = chunk {
                        destination.chunks.insert(id, ChunkState::Failed(error));
                    }
                    return;
                }
                destination.reloaded = true;
                destination.chunks.clear();
                destination.state = DestinationState::Unrequested;
                for job in jobs.into_iter().rev() {
                    self.queue.push_front(job);
                }
            }
        }
    }

    /// Where `page`'s chunk stands, requesting what it needs if there is room.
    fn lookup(&mut self, page: PageId) -> Lookup {
        let Layout::Packed { shards } = self.layout else {
            return Lookup::Wait;
        };
        let prefix = match shards {
            Some(count) if page.level <= SHARD_LEVEL => {
                format!("shards/{}/", shard_of_page(page, count))
            }
            _ => String::new(),
        };
        let room = self.room();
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
                        Want::Chunk(prefix, id, at)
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
        let room = self.room();
        let destination = self.destinations.entry(String::new()).or_default();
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
                self.issue(Want::TrendChunk(period, chunk));
                TrendLookup::Wait
            }
            None => TrendLookup::Wait,
        }
    }

    /// Start `want`'s request.
    fn issue(&mut self, want: Want) {
        let (path, range) = match &want {
            Want::Manifest => (manifest::MANIFEST.to_owned(), None),
            Want::Destination(prefix) => (format!("{prefix}{}", manifest::MANIFEST), None),
            Want::Chunk(prefix, _, at) => {
                (format!("{prefix}{}", pack_key(at.pack)), Some(at.range()))
            }
            Want::File(Job::Index(page)) => (manifest::index_path(*page), None),
            Want::File(Job::Segment(page, n)) => (manifest::segment_path(*page, *n), None),
            Want::File(Job::TrendIndex) => (trends::INDEX.to_owned(), None),
            Want::File(Job::Trend(path)) => (path.clone(), None),
            Want::File(Job::Manifest) => unreachable!("the manifest is its own want"),
            Want::TrendChunk(_, at) | Want::Trend(_, at) => (pack_key(at.pack), Some(at.range())),
            Want::Segments {
                prefix,
                range,
                members,
            } => (
                format!("{prefix}{}", pack_key(members[0].2.pack)),
                Some(range.clone()),
            ),
        };
        self.requests += 1;
        self.shared.lock().expect("loader poisoned").in_flight += 1;
        let (shared, wake) = (self.shared.clone(), self.wake.clone());
        let done = move |bytes: Bytes| {
            let done = outcome(want, bytes, &shared);
            let mut shared = shared.lock().expect("loader poisoned");
            shared.in_flight -= 1;
            shared.done.push(done);
            drop(shared);
            wake();
        };
        self.get(path, range, done);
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

/// What a request's bytes mean.
fn outcome(want: Want, bytes: Bytes, shared: &Mutex<Shared>) -> Done {
    let palette = || shared.lock().expect("loader poisoned").palette.clone();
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
        Want::Chunk(prefix, id, _) => match bytes {
            Ok(None) => Done::Stale(prefix, Some(id), Vec::new()),
            bytes => {
                let chunk = bytes.and_then(|bytes| {
                    let chunk: pack::Chunk = decode_chunk(&bytes.unwrap_or_default())?;
                    Ok(chunk
                        .pages
                        .into_iter()
                        .map(|page| ((page.x, page.y), page))
                        .collect())
                });
                Done::Chunk(prefix, id, chunk)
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
        Want::File(Job::Segment(page, n)) => {
            let decoder = bytes.and_then(|b| b.map(|b| Decoder::new(&b, &palette())).transpose());
            Done::Fetched(vec![Fetched::Segment(page, n, decoder)])
        }
        Want::File(Job::Manifest) => unreachable!("the manifest is its own want"),
        Want::File(Job::TrendIndex) => Done::Fetched(vec![trend(trends::INDEX.to_owned(), bytes)]),
        Want::File(Job::Trend(path)) | Want::Trend(path, _) => Done::Fetched(vec![trend(path, bytes)]),
        Want::TrendChunk(period, _) => {
            let files = bytes.and_then(|bytes| {
                let bytes = bytes.context("a trend chunk's pack is missing")?;
                Ok(decode_chunk::<TrendChunk>(&bytes)?.files)
            });
            Done::TrendChunk(period, files)
        }
        Want::Segments {
            prefix,
            range,
            members,
        } => match bytes {
            Ok(None) => {
                let jobs = members
                    .into_iter()
                    .map(|(page, n, _)| Job::Segment(page, n))
                    .collect();
                Done::Stale(prefix, None, jobs)
            }
            Ok(Some(bytes)) => {
                let palette = palette();
                let decoded = members.into_iter().map(|(page, n, at)| {
                    let start = (at.offset - range.start) as usize;
                    let decoder = bytes
                        .get(start..start + at.len as usize)
                        .context("a segment past the bytes fetched")
                        .and_then(|bytes| Decoder::new(bytes, &palette));
                    Fetched::Segment(page, n, decoder.map(Some))
                });
                Done::Fetched(decoded.collect())
            }
            Err(error) => {
                let error = format!("{error:#}");
                let failed = members
                    .into_iter()
                    .map(|(page, n, _)| Fetched::Segment(page, n, Err(anyhow::anyhow!("{error}"))));
                Done::Fetched(failed.collect())
            }
        },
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

/// A segment wanted: its page, number and location.
type Member = (PageId, usize, Location);
/// One request for segments: the destination folder, the byte range of the pack, and the
/// segments in it.
type Run = (String, Range<u64>, Vec<Member>);

/// Segments wanted in `batch` (each with its destination folder), as one request per run of a
/// pack whose gaps are at most [`GAP`].
fn coalesce(mut batch: Vec<(String, PageId, usize, Location)>) -> Vec<Run> {
    batch.sort_by(|a, b| (&a.0, a.3.pack, a.3.offset).cmp(&(&b.0, b.3.pack, b.3.offset)));
    let mut runs: Vec<Run> = Vec::new();
    for (prefix, page, n, at) in batch {
        match runs.last_mut() {
            Some((last, range, members))
                if *last == prefix
                    && members[0].2.pack == at.pack
                    && at.offset <= range.end + GAP =>
            {
                range.end = range.end.max(at.range().end);
                members.push((page, n, at));
            }
            _ => runs.push((prefix, at.range(), vec![(page, n, at)])),
        }
    }
    runs
}
