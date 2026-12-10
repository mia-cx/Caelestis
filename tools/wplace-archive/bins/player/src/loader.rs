//! Fetches a timelapse's files off the render path: from a local directory on a worker
//! thread, or over HTTP (always, on the web). Results queue up until [`Loader::drain`].

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use wpa_codec::Decoder;
use wpa_codec::manifest::{self, Manifest, PageIndex};
use wpa_pyramid::PageId;

/// Requests in flight at once. Enough to keep a connection busy without queueing a whole
/// screen of pages behind ones scrolled past.
const MAX_IN_FLIGHT: usize = 8;

/// A finished fetch. `Ok(None)` means the file doesn't exist: the page has no history, or
/// there is no timelapse at the loader's base.
pub enum Fetched {
    Manifest(anyhow::Result<Option<Manifest>>),
    Index(PageId, anyhow::Result<Option<PageIndex>>),
    Segment(PageId, usize, anyhow::Result<Option<Decoder>>),
}

enum Job {
    Manifest,
    Index(PageId),
    Segment(PageId, usize),
}

type Bytes = anyhow::Result<Option<Vec<u8>>>;

pub struct Loader {
    base: String,
    queue: VecDeque<Job>,
    shared: Arc<Mutex<Shared>>,
    /// Called when a result lands, to wake the UI.
    wake: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Default)]
struct Shared {
    done: Vec<Fetched>,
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

    /// Whether anything is queued or in flight.
    pub fn busy(&self) -> bool {
        !self.queue.is_empty() || self.shared.lock().expect("loader poisoned").in_flight > 0
    }

    /// Start queued fetches up to the in-flight limit, and return every finished one.
    pub fn drain(&mut self) -> Vec<Fetched> {
        let mut shared = self.shared.lock().expect("loader poisoned");
        while shared.in_flight < MAX_IN_FLIGHT {
            let Some(job) = self.queue.pop_front() else { break };
            shared.in_flight += 1;
            self.start(job);
        }
        std::mem::take(&mut shared.done)
    }

    fn start(&self, job: Job) {
        let path = match &job {
            Job::Manifest => manifest::MANIFEST.to_owned(),
            Job::Index(page) => manifest::index_path(*page),
            Job::Segment(page, n) => manifest::segment_path(*page, *n),
        };
        let (shared, wake) = (self.shared.clone(), self.wake.clone());
        let done = move |bytes: Bytes| {
            let fetched = match job {
                Job::Manifest => Fetched::Manifest(bytes.and_then(|b| {
                    let Some(b) = b else { return Ok(None) };
                    let manifest: Manifest = serde_json::from_slice(&b).context("reading manifest.json")?;
                    anyhow::ensure!(
                        manifest.format == manifest::FORMAT,
                        "This timelapse is format {}, and the player reads format {}. Encode it again with wpa-encode.",
                        manifest.format,
                        manifest::FORMAT
                    );
                    shared.lock().expect("loader poisoned").palette = manifest.palette.as_slice().into();
                    Ok(Some(manifest))
                })),
                Job::Index(page) => Fetched::Index(
                    page,
                    bytes.and_then(|b| b.map(|b| serde_json::from_slice(&b)).transpose().map_err(Into::into)),
                ),
                Job::Segment(page, n) => {
                    let palette = shared.lock().expect("loader poisoned").palette.clone();
                    Fetched::Segment(page, n, bytes.and_then(|b| b.map(|b| Decoder::new(&b, &palette)).transpose()))
                }
            };
            let mut shared = shared.lock().expect("loader poisoned");
            shared.in_flight -= 1;
            shared.done.push(fetched);
            drop(shared);
            wake();
        };
        self.get(path, done);
    }

    /// Fetch `path` under the base and hand its bytes to `done`, off the calling thread
    /// where the platform allows.
    fn get(&self, path: String, done: impl FnOnce(Bytes) + Send + 'static) {
        let location = format!("{}/{path}", self.base);
        #[cfg(not(target_arch = "wasm32"))]
        if !location.starts_with("http://") && !location.starts_with("https://") {
            std::thread::spawn(move || {
                done(match std::fs::read(&location) {
                    Ok(bytes) => Ok(Some(bytes)),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                    Err(error) => Err(anyhow::Error::new(error).context(location)),
                })
            });
            return;
        }
        ehttp::fetch(ehttp::Request::get(&location), move |response| {
            done(match response {
                Ok(r) if r.status == 404 => Ok(None),
                Ok(r) if r.ok => Ok(Some(r.bytes)),
                Ok(r) => Err(anyhow::anyhow!("GET {location}: {} {}", r.status, r.status_text)),
                Err(error) => Err(anyhow::anyhow!("GET {location}: {error}")),
            })
        });
    }
}
