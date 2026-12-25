//! Which pages are on the GPU, and at what time.
//!
//! Every frame the player asks for the pages in view at a time `t` and gets back the page
//! table. A page that is ready has its decoder seeked to `t` and only the rows that changed
//! written to its GPU slot, so a slot always mirrors its decoder. A page still loading or
//! waiting for an upload draws from its nearest ancestor at the playhead. Only if none
//! is ready does it keep the old image. A page stays transparent until its first capture.
//!
//! The pages fetched are the levels in view, the pyramid's top page, a stand-in level three
//! above the finest in view ([`Frame::stand_in`]), and up to three levels below it around
//! where a zoom in would land ([`Frame::finer`]). The top page is always loaded, so any page
//! draws from it until a nearer level arrives; the stand-in's page or two covering the view
//! arrive before the finer pages, so the view shows blurred art meanwhile rather than the top
//! page's flat colour. Each frame tells the loader what it wants, most urgent first: the top
//! page, the stand-in, the finer level's pages from the centre out, then the coarser level's,
//! then the segments each will play next ([`Lead`]), soonest needed first, then the levels a
//! zoom in lands on, coarsest first, loaded and decoded but given no slot until in view.
//! A cold view starts with visible stand-ins and central detail. While paused, speculative
//! reads wait for both visible levels to draw. Fetches for anything else, such as a level the
//! camera zoomed past, are dropped unstarted.
//!
//! A page whose index or segment failed to load fetches it again after [`RETRY`] while it is
//! in view, so a passing failure never leaves it blank or behind.

use std::collections::HashMap;
use std::ops::Range;
use std::time::Duration;

use web_time::Instant;

use wpa_codec::Decoder;
use wpa_codec::manifest::{PageIndex, TileBounds};
use wpa_pyramid::{PAGE_SAMPLES, PageId, TOP, sample_bytes};
use wpa_view::flash;

use crate::flash::Slot;
use crate::gpu::{Area, Slots, entry, pack_area, upload_areas};
use crate::loader::{Fetched, Job, Loader, RETRY, SNAPSHOT, due};
use crate::playback::{Direction, Lead};
use crate::view::{Frame, Grid};

/// The pyramid's one page at its top level, the whole canvas: always loaded, it stands in for
/// any page whose own level hasn't loaded yet.
const TOP_PAGE: PageId = PageId { level: TOP, x: 0, y: 0 };
/// Frames a page may go unused before its decoders are dropped (its index is kept).
const IDLE_FRAMES: u64 = 600;
/// The most segments a level-0 page loads for its per-pixel heat.
pub const MAX_HISTORY: usize = 16;
/// Segments of a page fetched ahead of the one playing. Each decoder holds a page's samples,
/// up to 4 MB at the colour levels, so a view of a few dozen pages keeps this few.
const MAX_AHEAD: usize = 2;
/// Bytes the decoders of every timelapse in the chain may hold together on the largest
/// screens ([`decoder_budget`]): without a bound a few minutes of browsing grew the wasm heap
/// past 2.5 GB, and wasm memory never shrinks.
pub const MAX_DECODERS: usize = 512 << 20;
/// The least any screen gets.
const MIN_DECODERS: usize = 128 << 20;
/// Bytes of decoders per square point of screen: a phone's 390×844 gets about 130 MB, a
/// laptop's 1440×900 and anything larger the most. A phone has as many physical pixels as a
/// desktop, so as many pages in view, but a tab there is killed at 1–1.5 GB in all.
const DECODERS_PER_POINT: f64 = 420.0;
/// The most on a machine with [`LITTLE_MEMORY`], which the decoders share with the graphics
/// chip and everything else open.
const LITTLE_DECODERS: usize = 192 << 20;
/// Gigabytes, as the browser rounds them.
const LITTLE_MEMORY: f64 = 4.0;
/// Replace the visible previews before fetching anything speculative.
const REFINE: u8 = 2;
/// The urgency tier of what is fetched ahead, after both levels' pages as they are now.
const AHEAD: u8 = 3;
/// The urgency tier of the finer levels a zoom in lands on, after everything in view.
const FINER: u8 = 4;
/// The urgency tier of the views a flight passes: last, with nothing fetched ahead.
const PASSING: u8 = 5;
/// Give the intermediate image a head start, but never let a slow pack block detail.
const HEAD_START: Duration = Duration::from_secs(8);
/// Bytes of whole pages written to the GPU a frame: one colour page or four of level 0. Each
/// costs a copy here and GPU time, so many landing at once spread over frames: at 8 MiB a
/// zoom into a busy area still dropped 3–5 frames, at 4 MiB none.
const FILL_BUDGET: usize = 4 << 20;
/// Bytes for changed rows per frame. The top page can also use spare fill capacity.
/// Live playback writes up to 6 MB a frame; a seek through Eralyon's daily snapshots up to
/// 55 MB, which blocked the main thread 100–200 ms a frame.
const CHANGE_BUDGET: usize = 16 << 20;

/// Where a page stands this frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ready {
    /// Nothing to draw: no history at this time.
    Empty,
    /// Drawn from this GPU slot.
    Slot(u32),
    /// The slot still shows another moment. Use only if no ancestor can show this one.
    Behind(u32),
    /// Still loading.
    Pending,
    /// Ready, but every slot is drawing something nearer the centre of the view.
    Crowded,
}

/// Levels loaded beside those in view, for the interactive map; an export renders only what
/// it shows and names none.
#[derive(Default)]
pub struct Beyond {
    /// Loaded first and drawn wherever a finer page is still loading ([`Frame::stand_in`]).
    pub stand_in: Option<Grid>,
    /// Loaded last and decoded, for a zoom in to land on ([`Frame::finer`]).
    pub finer: Vec<Grid>,
    /// Leaves out `finer` until the viewer has reached for the map: many visits never zoom, and
    /// it weighs as much as the view itself.
    pub untouched: bool,
}

/// What a frame of playback changed, for [`crate::flash`].
#[derive(Default)]
pub struct Flashed {
    /// Slots now holding another page.
    pub refilled: Vec<Slot>,
    /// Slots whose page changed, with the samples that flash, in order.
    pub changed: Vec<(Slot, Vec<u32>)>,
}

/// Writes an area of a page into its GPU slot, tightly packed row-major.
pub type Write<'a> = dyn FnMut(PageId, u32, Area, &[u8]) + 'a;

pub struct Pages {
    entries: HashMap<PageId, Entry>,
    /// Level 0's slots, then the colour slots.
    pools: [Pool; 2],
    /// Keep the fallback that allowed a source switch for the first real draw.
    handoff_fallback: Option<Beyond>,
    refining_since: Option<Instant>,
    /// Only interactive, stationary views can draw a temporary current image.
    previews: bool,
    /// With no overview, load an intermediate page only once detail needs it.
    fallback_level: Option<u8>,
    frame: u64,
    resolved: HashMap<PageId, Ready>,
    /// Where playback is heading this frame.
    lead: Lead,
    /// What this frame wants loaded, by urgency: tier (0 for the level drawing most of the
    /// view, 1 for the other, [`AHEAD`] for what plays next), then order within it.
    wanted: Vec<((u8, u64, usize), Job)>,
    /// Pages in view last frame whose segment at the playhead was still loading.
    stalled: usize,
    /// Pages of the level the view draws last frame still loading, drawn coarser or not at all.
    waiting: usize,
    /// Bytes spent on whole pages and any top-page rows charged to the fill budget.
    filled: usize,
    /// Bytes of changed rows written to the GPU this frame.
    changed: usize,
    /// Whether a page of the level the view draws waited for room to fill, this frame and
    /// the last.
    drawn_held: [bool; 2],
    /// Whether any page waited for room to fill this frame.
    deferred: bool,
    /// Whether a page in view this frame waits to fetch again what failed to load.
    retrying: bool,
    /// What playback changed, kept while the map flashes it ([`Pages::flash`]).
    flashed: Option<Flashed>,
    /// The playhead jumped, and pages are still catching up with it.
    jumping: bool,
    /// Reusable buffer for packing narrow multi-row dirty areas before GPU upload.
    pack_scratch: Vec<u8>,
}

struct Pool {
    owners: Vec<Option<PageId>>,
    /// The frame each slot was last drawn in.
    used: Vec<u64>,
}

impl Pool {
    fn new(slots: u32) -> Self {
        Self { owners: vec![None; slots as usize], used: vec![0; slots as usize] }
    }
}

fn pool(page: PageId) -> usize {
    usize::from(page.level > 0)
}

#[derive(Default)]
struct Entry {
    index: Index,
    snapshot_failed: bool,
    segments: HashMap<usize, Segment>,
    /// The GPU slot and which segment's decoder it mirrors: `None` once that decoder was
    /// dropped, so the slot fills whole again.
    slot: Option<(u32, Option<usize>)>,
    touched: u64,
    /// The last frame its slot showed the playhead's moment.
    synced: u64,
    /// The segment its slot still shows while playback fills it with the next, to flash what
    /// differs.
    leaving: Option<Box<Decoder>>,
    /// Segments kept loaded beyond playback's own, for per-pixel heat, and the frame that
    /// last asked for them ([`Pages::hold_history`]).
    held: Range<usize>,
    held_at: u64,
}

impl Entry {
    /// Ask for a segment only once while its request or decoder is still held.
    fn request(&mut self, page: PageId, n: usize, loader: &mut Loader) -> &Segment {
        self.segments.entry(n).or_insert_with(|| {
            loader.segment(page, n);
            Segment::Loading
        })
    }

    /// A page is known empty before its first snapshot or after a permanent miss.
    fn empty_at(&self, t: u64) -> bool {
        match &self.index {
            Index::Absent => true,
            Index::Ready(index) => {
                let Some(n) = index.segment_at(t) else { return true };
                matches!(self.segments.get(&n), Some(Segment::Failed(None)))
            }
            Index::Unrequested | Index::Loading | Index::Failed(_) => false,
        }
    }

    /// Bytes its decoders hold.
    fn memory(&self) -> usize {
        let ready = self.segments.values().filter_map(|segment| match segment {
            Segment::Ready(decoder) => Some(decoder),
            _ => None,
        });
        ready.chain(&self.leaving).map(|decoder| decoder.memory()).sum()
    }
}

#[derive(Default)]
enum Index {
    #[default]
    Unrequested,
    Loading,
    Ready(PageIndex),
    Absent,
    /// Failed to load then: drawn empty, and fetched again [`RETRY`] after.
    Failed(Instant),
}

enum Segment {
    Loading,
    Ready(Box<Decoder>),
    /// Failed to load then, and fetched again [`RETRY`] after; `None` if missing, for good.
    Failed(Option<Instant>),
}

enum Prefetch {
    Loading,
    Decoded,
    Unavailable,
}

/// The native player's pools, [`Slots::MAX`].
impl Default for Pages {
    fn default() -> Self {
        Self::new(Slots::MAX)
    }
}

impl Pages {
    /// Pages drawn into the GPU's pools of `slots`.
    pub fn new(slots: Slots) -> Self {
        Self {
            entries: HashMap::new(),
            pools: [Pool::new(slots.indexed), Pool::new(slots.color)],
            handoff_fallback: None,
            refining_since: None,
            previews: false,
            fallback_level: None,
            frame: 0,
            resolved: HashMap::new(),
            lead: Lead::Still,
            wanted: Vec::new(),
            stalled: 0,
            waiting: 0,
            filled: 0,
            changed: 0,
            drawn_held: [false; 2],
            deferred: false,
            retrying: false,
            flashed: None,
            jumping: false,
            pack_scratch: Vec::new(),
        }
    }

    /// Take in a finished fetch. Returns a message for a failure worth showing.
    pub fn receive(&mut self, fetched: Fetched) -> Option<String> {
        match fetched {
            Fetched::Manifest(_) | Fetched::TrendIndex(_) | Fetched::Trend(..) => None,
            Fetched::Index(page, result) => {
                let entry = self.entries.entry(page).or_default();
                let (index, error) = match result {
                    Ok(Some(index)) if !index.segments.is_empty() => (Index::Ready(index), None),
                    Ok(_) => (Index::Absent, None),
                    Err(error) => (Index::Failed(Instant::now()), Some(format!("{error:#}"))),
                };
                entry.index = index;
                error
            }
            Fetched::Segment(page, n, result) => {
                let entry = self.entries.entry(page).or_default();
                if n == SNAPSHOT {
                    // A missing pack can cause the loader to retry under a newer
                    // manifest. Never use its image for an older page index.
                    let valid = matches!((&entry.index, &result), (Index::Ready(index), Ok(Some(image)))
                        if index.segments.last().is_some_and(|s| s[1] == image.start_ms())
                            && image.sample_bytes() == 4 && image.start_ms() == image.end_ms());
                    if !valid {
                        entry.snapshot_failed = true;
                        entry.segments.remove(&n);
                        return Some(format!("{page:?} preview unavailable, loading its recording"));
                    }
                }
                // A segment loads again only after its decoder was dropped; the new one stands
                // wherever it opened, not where the slot was last written from.
                // A preview is a single immutable frame. Keep its slot tagged
                // even if its decoder was evicted and loaded again.
                if n != SNAPSHOT && let Some((_, mirrored)) = &mut entry.slot
                    && *mirrored == Some(n)
                {
                    *mirrored = None;
                }
                let (segment, error) = match result {
                    Ok(Some(decoder)) => (Segment::Ready(Box::new(decoder)), None),
                    Ok(None) => (Segment::Failed(None), Some(format!("{page:?} segment {n} is missing"))),
                    Err(error) => (Segment::Failed(Some(Instant::now())), Some(format!("{error:#}"))),
                };
                entry.segments.insert(n, segment);
                error
            }
            Fetched::Dropped(job) => {
                match job {
                    Job::Index(page) => {
                        if let Some(entry @ Entry { index: Index::Loading, .. }) = self.entries.get_mut(&page) {
                            entry.index = Index::Unrequested;
                        }
                    }
                    Job::Segment(page, n) => {
                        if let Some(entry) = self.entries.get_mut(&page)
                            && matches!(entry.segments.get(&n), Some(Segment::Loading))
                        {
                            entry.segments.remove(&n);
                        }
                    }
                    Job::Manifest | Job::TrendIndex | Job::Trend(_) => {}
                }
                None
            }
        }
    }

    /// Pages in view last frame whose segment at the playhead was still loading: each shows
    /// an older segment or a coarser level meanwhile, so playback there stalled.
    pub fn stalled(&self) -> usize {
        self.stalled
    }

    /// Pages of the level drawing most of the view (of the two it blends) that were still
    /// loading last frame, each drawn from a coarser level or not at all meanwhile.
    pub fn waiting(&self) -> usize {
        self.waiting
    }

    /// How soon the pages need another frame though nothing else changes: at once, to fill
    /// pages that waited for room this frame; after [`RETRY`], to fetch again what failed to
    /// load; or not at all.
    pub fn next_frame(&self) -> Option<Duration> {
        if self.deferred {
            Some(Duration::ZERO)
        } else {
            self.retrying.then_some(RETRY)
        }
    }

    /// Keep what the next [`Pages::table`] changes when `on`, for [`Pages::take_flashed`]. Only
    /// playback flashes: not a playhead that `jumped`, until every page has caught up with it.
    pub fn flash(&mut self, on: bool, jumped: bool) {
        self.flashed = on.then(Flashed::default);
        self.jumping |= jumped;
    }

    pub fn take_flashed(&mut self) -> Flashed {
        self.flashed.take().unwrap_or_default()
    }

    /// The page table for `frame` at time `t`: each grid's entries in turn, row by row.
    /// Pages outside `tiles` are empty. Requests what is missing from `loader`, and what the
    /// pages in view play next as `lead` says, then focuses the loader on all of it; writes
    /// changed rows through `write`.
    ///
    /// In flight to `destination`, its pages normally come first and the views passed on the way
    /// load only with what is left over, so the place lands ready rather than after it.
    /// `beyond` names the levels loaded beside those in view.
    #[allow(clippy::too_many_arguments)]
    pub fn table(
        &mut self,
        frame: &Frame,
        destination: Option<&Frame>,
        beyond: &Beyond,
        tiles: TileBounds,
        t: u64,
        lead: Lead,
        loader: &mut Loader,
        write: &mut Write<'_>,
    ) -> Vec<u32> {
        self.begin_frame();
        self.lead = lead;
        // A flight can target a different stand-in level and spend the entire
        // upload budget there. Draw the probed view first.
        let fallback = self.handoff_fallback.take();
        let destination = destination.filter(|_| fallback.is_none());
        let beyond = fallback.as_ref().unwrap_or(beyond);
        self.previews = lead.still() && (beyond.stand_in.is_some() || !beyond.finer.is_empty());
        // The top page first, so it always has a slot and every page stands in from it. Once
        // its slot holds the segment playing it only stands in, so it is brought to `t` only
        // in a frame that draws it: scrubbing re-uploaded it each frame unseen, three
        // quarters of all bytes written.
        self.want_before(TOP_PAGE, t, loader);
        if !self.stands_by(TOP_PAGE, t) {
            self.resolve(TOP_PAGE, Some(0), t, loader, write);
            // Standing in, it holds up no page in view; in view, the grids count it.
            self.stalled = 0;
        }
        let grids = |frame: &Frame| -> Vec<Vec<Option<PageId>>> {
            frame.grids.iter().map(|grid| in_grid(grid, tiles)).collect()
        };
        let (shown, landing) = (grids(frame), destination.map(grids));
        let target = destination.unwrap_or(frame);
        let stand_in = beyond.stand_in.as_ref()
            .map(|grid| in_grid(&target.visible_at(grid.level), tiles)).unwrap_or_default();
        // Keep the slots of every page in view, so filling one never evicts another.
        for page in shown.iter().chain(landing.iter().flatten()).flatten().chain(&stand_in).flatten() {
            if let Some(Entry { slot: Some((slot, _)), .. }) = self.entries.get(page) {
                self.pools[pool(*page)].used[*slot as usize] = self.frame;
            }
        }
        // Without an overview, save the first upload for a page the view actually
        // uses. Only the visible part of the stand-in competes with detail.
        let missing_top = self.resolved.get(&TOP_PAGE) == Some(&Ready::Empty);
        self.fallback_level = None;
        if missing_top || fallback.is_some() {
            self.fallback_level = beyond.stand_in.as_ref().map(|grid| grid.level);
        } else {
            // Like the top page, brought to `t` only if a page in view draws from it.
            for &page in stand_in.iter().flatten() {
                if !self.stands_by(page, t) {
                    self.resolve(page, Some(0), t, loader, write);
                }
            }
        }
        if let (Some(destination), Some(landing)) = (destination, &landing) {
            self.resolve_grids(destination, landing, None, t, loader, write);
        }
        let tables = self.resolve_grids(frame, &shown, destination.map(|_| PASSING), t, loader, write);
        // Moving the pointer over the newly opened map can otherwise start
        // twelve recordings. Prepare one zoom until the playhead moves.
        let levels = if beyond.untouched { 0 } else if lead == Lead::Opened { 1 } else { beyond.finer.len() };
        let finer = beyond.finer.iter().take(levels);
        for grid in beyond.stand_in.iter().chain(finer) {
            for page in in_grid(grid, tiles).into_iter().flatten() {
                if !self.resolved.contains_key(&page) && !self.mirrors(page, t) {
                    self.prefetch(page, t, loader);
                }
            }
        }
        self.focus(landing.as_ref().unwrap_or(&shown), &stand_in, loader);
        self.jumping &= self.deferred || self.stalled > 0;
        tables.concat()
    }

    /// Give the view bandwidth in stages, including on connections where there
    /// are plenty of request slots but very few bytes per second.
    fn focus(&mut self, detail: &[Vec<Option<PageId>>], stand_in: &[Option<PageId>], loader: &mut Loader) {
        let visible = || detail.iter().flatten().flatten();
        let pending = |page: &PageId| matches!(self.resolved.get(page), Some(Ready::Pending | Ready::Behind(_)));
        let loading = visible().any(pending);
        let cold = self.lead.still() && loading && stand_in.iter().flatten().any(pending)
            && !visible().chain(stand_in.iter().flatten()).any(|p| matches!(self.resolved.get(p), Some(Ready::Slot(_))));
        if !cold {
            self.refining_since = None;
        }
        let head_start = cold && self.refining_since.get_or_insert_with(Instant::now).elapsed() < HEAD_START;
        // Only refine previews that can still contribute. On a large screen a
        // crowded edge can keep drawing a stand-in even after detail loads.
        let covered = self.previews && visible().all(|p| matches!(self.resolved.get(p), Some(Ready::Slot(_) | Ready::Empty)));
        let mut refinements = 0;
        self.wanted.retain_mut(|((tier, ..), job)| {
            if *tier == REFINE && let Job::Segment(page, n) = job {
                let detail = visible().any(|p| p == page);
                if !detail && covered {
                    return false;
                }
                let entry = self.entries.get_mut(page).expect("a preview has an entry");
                if matches!(entry.request(*page, *n, loader), Segment::Loading) && detail {
                    refinements += 1;
                } else {
                    *tier = AHEAD;
                }
            }
            true
        });
        let hold_from = if loading && !self.lead.still() {
            // Playback needs its next segment even while a visible tile lags.
            FINER
        } else if loading {
            REFINE
        } else if refinements > 0 {
            self.stalled += refinements;
            AHEAD
        } else {
            PASSING
        };
        self.wanted.sort_by_key(|(urgency, _)| *urgency);
        // Let one central detail page race the preview. Even on a stalled preview
        // connection we can draw detail, and on a slow link we don't split it 32 ways.
        let mut centre = None;
        let (mut drawn, mut blend, mut later, mut deferred) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for ((tier, ..), job) in self.wanted.drain(..) {
            let hold_detail = head_start && matches!(job, Job::Segment(page, _)
                if page != TOP_PAGE && !stand_in.contains(&Some(page)) && *centre.get_or_insert(page) != page);
            if hold_detail || (hold_from..PASSING).contains(&tier) {
                deferred.push(job);
            } else if tier == 0 {
                drawn.push(job);
            } else if tier == 1 {
                blend.push(job);
            } else {
                later.push(job);
            }
        }
        loader.focus(drawn, blend, later, deferred);
    }

    /// The table entries of `frame`'s `grids` of pages, each page requested at urgency
    /// `tier`, or if `None` at 0 for the level drawing most of the view and 1 for the other.
    fn resolve_grids(
        &mut self,
        frame: &Frame,
        grids: &[Vec<Option<PageId>>],
        tier: Option<u8>,
        t: u64,
        loader: &mut Loader,
        write: &mut Write<'_>,
    ) -> Vec<Vec<u32>> {
        // The view draws mostly the level it blends towards once past halfway: that one comes
        // first, the other can wait.
        let drawn = usize::from(grids.len() > 1 && frame.lod.fract() > 0.5);
        // The coarse level first, then each level from the centre out: when slots run
        // short, the edges of the finer level fall back to the coarser one.
        let mut tables: Vec<Vec<u32>> = grids.iter().map(|pages| vec![0; pages.len()]).collect();
        for (g, pages) in grids.iter().enumerate().rev() {
            let tier = tier.unwrap_or(u8::from(g != drawn));
            let columns = frame.grids[g].columns.len();
            let rows = frame.grids[g].rows.len();
            // Twice each cell's centre's distance from the grid's, so an even grid's middle
            // cells tie rather than the one right of and below the middle going first.
            let from_centre = |&i: &usize| {
                let dx = 2 * (i % columns) as i64 + 1 - columns as i64;
                let dy = 2 * (i / columns) as i64 + 1 - rows as i64;
                dx * dx + dy * dy
            };
            let mut order: Vec<usize> = (0..pages.len()).filter(|&i| pages[i].is_some()).collect();
            order.sort_by_key(from_centre);
            for i in order {
                let page = pages[i].expect("only pages are ordered");
                tables[g][i] = self.entry_for(page, tier, t, loader, write);
                if tier == 0 && self.resolved.get(&page) == Some(&Ready::Pending) {
                    self.waiting += 1;
                }
            }
        }
        tables
    }

    /// Load the next recording without writing into the current recording's slots.
    /// Once the top page is decoded, `table` uploads it first and can cover the whole
    /// view. If it is unavailable, wait for a drawable fallback or a known empty view.
    /// Use the incoming frame's `lead` because only paused views can draw previews.
    pub fn prepare_handoff(&mut self, frame: &Frame, tiles: TileBounds, t: u64, lead: Lead, loader: &mut Loader) -> bool {
        // A confirmed empty view supersedes the old artwork even if the overview
        // is still retrying. Pages outside the recording's bounds are empty too.
        let mut visible = frame.grids.iter().flat_map(|grid| in_grid(grid, tiles)).flatten();
        if visible.all(|page| self.entries.get(&page).is_some_and(|entry| entry.empty_at(t))) {
            return true;
        }
        match self.prefetch(TOP_PAGE, t, loader) {
            Prefetch::Decoded => return true,
            Prefetch::Unavailable => {
                // Use the renderer's actual coverage and retry decisions. Discard its
                // provisional slots so the first real draw uploads every page it uses.
                let beyond = Beyond { stand_in: frame.stand_in(), ..Beyond::default() };
                let table = self.table(frame, None, &beyond, tiles, t, lead, loader, &mut |_, _, _, _| {});
                self.release_slots();
                self.handoff_fallback = table.iter().any(|&entry| entry != 0).then_some(beyond);
                return self.handoff_fallback.is_some();
            }
            Prefetch::Loading => {}
        }
        // Start detail in parallel so the handoff doesn't add a round trip.
        for grid in frame.stand_in().iter().chain(&frame.grids) {
            for page in in_grid(grid, tiles).into_iter().flatten() {
                self.prefetch(page, t, loader);
            }
        }
        loader.focus(self.wanted.drain(..).map(|(_, job)| job), [], [], []);
        // A cancelled seek must leave these offscreen decoders evictable.
        self.frame += 1;
        false
    }

    /// Give up every GPU slot, for another timelapse to draw into; indexes and decoders stay,
    /// so coming back only uploads the pages again, though as decoders of pages out of view
    /// they are the first to go ([`keep_decoders_within`]).
    pub fn release_slots(&mut self) {
        for entry in self.entries.values_mut() {
            entry.slot = None;
            entry.leaving = None;
        }
        self.pools = self.pools.each_ref().map(|pool| Pool::new(pool.owners.len() as u32));
        // Deferred uploads in a probe must not throttle the first real draw.
        self.drawn_held = [false; 2];
        self.resolved.clear();
        // A frame passes with none of its pages drawn: all of them are out of view now.
        self.frame += 1;
    }

    /// Keep loaded every segment holding page `page`'s changes from `from` to `to`, fetching
    /// those missing, for as long as each frame asks. `None` when the page isn't drawn from a
    /// slot of its own, so it has no history to show; else whether all of them are loaded,
    /// never when there are more than [`MAX_HISTORY`].
    pub fn hold_history(&mut self, page: PageId, from: u64, to: u64, loader: &mut Loader) -> Option<bool> {
        let frame = self.frame;
        let entry = self.entries.get_mut(&page)?;
        entry.slot?;
        let Index::Ready(index) = &entry.index else { return None };
        let Some(last) = index.segment_at(to) else { return Some(true) };
        let segments = index.segment_at(from).unwrap_or(0)..last + 1;
        if segments.len() > MAX_HISTORY {
            return Some(false);
        }
        (entry.held, entry.held_at) = (segments.clone(), frame);
        let mut loaded = true;
        for n in segments {
            match entry.request(page, n, loader) {
                Segment::Ready(_) => {}
                Segment::Loading => loaded = false,
                Segment::Failed(_) => return Some(false),
            }
        }
        Some(loaded)
    }

    /// Level-0 `page`'s GPU slot and the decoders, oldest first, of every segment holding its
    /// changes from `from` to `to`, if it has a slot and all of them are loaded; the
    /// segments' numbers name which.
    pub fn history(&self, page: PageId, from: u64, to: u64) -> Option<(u32, Range<usize>, Vec<&Decoder>)> {
        let entry = self.entries.get(&page)?;
        let (slot, _) = entry.slot?;
        let Index::Ready(index) = &entry.index else { return None };
        let segments = index.segment_at(from).unwrap_or(0)..index.segment_at(to)? + 1;
        let decoders = segments
            .clone()
            .map(|n| match entry.segments.get(&n) {
                Some(Segment::Ready(decoder)) => Some(&**decoder),
                _ => None,
            })
            .collect::<Option<Vec<_>>>()?;
        Some((slot, segments, decoders))
    }

    /// Bytes every page's decoders hold.
    pub fn memory(&self) -> usize {
        self.entries.values().map(Entry::memory).sum()
    }

    /// Whether every page asked for last frame was drawn, empty, or crowded out,
    /// with no uploads waiting for another frame.
    pub fn settled(&self) -> bool {
        !self.deferred && !self.resolved.values().any(|r| *r == Ready::Pending)
    }

    /// Forget last frame's answers, and drop decoders nobody has looked at for a while.
    fn begin_frame(&mut self) {
        self.frame += 1;
        // A page that left the view, or whose slot another took, has nothing left to flash.
        for (page, entry) in &mut self.entries {
            if entry.leaving.is_some() && (entry.slot.is_none() || !self.resolved.contains_key(page)) {
                entry.leaving = None;
            }
        }
        self.resolved.clear();
        self.stalled = 0;
        self.waiting = 0;
        self.filled = 0;
        self.changed = 0;
        self.drawn_held = [false, self.drawn_held[0]];
        self.deferred = false;
        self.retrying = false;
        if self.frame.is_multiple_of(IDLE_FRAMES) {
            let frame = self.frame;
            for entry in self.entries.values_mut() {
                if entry.touched + IDLE_FRAMES < frame {
                    entry.segments.clear();
                }
            }
        }
    }

    /// Drop the decoders of pages not drawn this frame, least recently drawn first, until
    /// all of them hold at most `budget` bytes; what is in view stays whatever it holds.
    fn keep_decoders_within(&mut self, budget: usize) {
        let mut total = self.memory();
        if total <= budget {
            return;
        }
        let frame = self.frame;
        let mut gone: Vec<(u64, PageId)> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.touched < frame && entry.memory() > 0)
            .map(|(&page, entry)| (entry.touched, page))
            .collect();
        gone.sort_unstable();
        for (_, page) in gone {
            if total <= budget {
                break;
            }
            let entry = self.entries.get_mut(&page).expect("listed from the entries");
            total -= entry.memory();
            // A segment still loading holds nothing yet; forgetting it would fetch it again.
            entry.segments.retain(|_, segment| matches!(segment, Segment::Loading));
        }
    }

    /// The table entry for `page`, in view at urgency `tier` (0 for the level drawing most of
    /// the view, 1 for the other): its own slot, the nearest ancestor's standing in, or 0.
    /// A needed stand-in uses the same preview and recording selection as visible pages.
    /// Other ancestors can only contribute what is already loaded.
    fn entry_for(&mut self, page: PageId, tier: u8, t: u64, loader: &mut Loader, write: &mut Write<'_>) -> u32 {
        let mut source = page;
        let mut up = 0;
        let mut previous = None;
        loop {
            let in_view = if up == 0 {
                Some(tier)
            } else {
                (tier != PASSING && self.fallback_level == Some(source.level)).then_some(0)
            };
            match self.resolve(source, in_view, t, loader, write) {
                Ready::Slot(slot) => return entry(slot, up),
                Ready::Behind(slot) => {
                    previous.get_or_insert(entry(slot, up));
                }
                Ready::Empty if previous.is_none() => return 0,
                Ready::Empty | Ready::Pending | Ready::Crowded => {}
            }
            let Some(parent) = source.parent() else { return previous.unwrap_or(0) };
            source = parent;
            up += 1;
        }
    }

    /// Load `page`'s index and the segment it plays at `t`, at urgency [`FINER`], without
    /// drawing it: a zoom in finds it decoded and only fills its slot. It keeps no other
    /// segment, so a page waiting under the pointer while playback runs holds just one.
    fn prefetch(&mut self, page: PageId, t: u64, loader: &mut Loader) -> Prefetch {
        let seq = self.wanted.len();
        let entry = self.entries.entry(page).or_default();
        entry.touched = self.frame;
        let job = match &entry.index {
            Index::Unrequested => {
                loader.index(page);
                entry.index = Index::Loading;
                Job::Index(page)
            }
            Index::Loading => Job::Index(page),
            Index::Ready(index) => {
                let Some(n) = index.segment_at(t) else { return Prefetch::Unavailable };
                entry.segments.retain(|&k, _| k == n);
                match entry.request(page, n, loader) {
                    Segment::Ready(_) => return Prefetch::Decoded,
                    Segment::Failed(_) => return Prefetch::Unavailable,
                    Segment::Loading => {}
                }
                Job::Segment(page, n)
            }
            Index::Absent | Index::Failed(_) => return Prefetch::Unavailable,
        };
        self.wanted.push(((FINER, 0, seq), job));
        Prefetch::Loading
    }

    fn resolve(&mut self, page: PageId, grid: Option<u8>, t: u64, loader: &mut Loader, write: &mut Write<'_>) -> Ready {
        if let Some(ready) = self.resolved.get(&page) {
            return *ready;
        }
        let ready = self.resolve_now(page, grid, t, loader, write);
        self.resolved.insert(page, ready);
        ready
    }

    /// Where `page` stands at `t`. A page in view at urgency `grid` (see [`Self::entry_for`])
    /// requests what it lacks and what it plays next, and is wanted this frame; one standing
    /// in for a finer page (`None`) only draws what it has.
    fn resolve_now(&mut self, page: PageId, grid: Option<u8>, t: u64, loader: &mut Loader, write: &mut Write<'_>) -> Ready {
        let (frame, seq) = (self.frame, self.wanted.len());
        // The top page keeps the segment before too, for the first scrub back ([`Self::want_before`]).
        let lead = if page == TOP_PAGE && self.lead == Lead::Opened { Lead::Still } else { self.lead };
        let entry = self.entries.entry(page).or_default();
        entry.touched = frame;
        if grid.is_some() && matches!(entry.index, Index::Failed(at) if due(at)) {
            entry.index = Index::Unrequested;
        }
        let mut n = match (&entry.index, grid) {
            (Index::Unrequested | Index::Loading, None) => return Ready::Pending,
            (Index::Unrequested | Index::Loading, Some(grid)) => {
                if matches!(entry.index, Index::Unrequested) {
                    loader.index(page);
                    entry.index = Index::Loading;
                }
                self.wanted.push(((grid, 0, seq), Job::Index(page)));
                return Ready::Pending;
            }
            (Index::Absent, _) => return Ready::Empty,
            (Index::Failed(_), grid) => {
                self.retrying |= grid.is_some();
                return Ready::Empty;
            }
            (Index::Ready(index), _) => {
                let Some(n) = index.segment_at(t) else {
                    // Fetch the first image as playback approaches it, but never draw it early.
                    let until = index.segments[0][0] - t;
                    if grid.is_some_and(|tier| tier != PASSING)
                        && matches!(lead, Lead::Ahead(Direction::Forward, ms) if until <= ms)
                        && matches!(entry.request(page, 0, loader), Segment::Loading)
                    {
                        self.wanted.push(((AHEAD, until, seq), Job::Segment(page, 0)));
                    }
                    return Ready::Empty;
                };
                // A preview has no earlier frames. Retire its slot too, so it
                // cannot stand in while a recording waits to load or upload.
                if let Some((slot, Some(SNAPSHOT))) = entry.slot
                    && index.segments.last().is_some_and(|s| t < s[1])
                {
                    self.pools[pool(page)].owners[slot as usize] = None;
                    entry.slot = None;
                }
                n
            }
        };
        // The history the per-pixel heat holds this frame stays loaded too.
        let held = if entry.held_at + 1 >= frame { entry.held.clone() } else { 0..0 };
        if let (Some(grid), Index::Ready(index)) = (grid, &entry.index) {
            // The segment playing, then those it plays into next, soonest first, then the
            // history held, which waits with them.
            let ahead = if grid == PASSING { Vec::new() } else { ahead(&index.segments, n, t, lead) };
            entry.segments.retain(|_, segment| !matches!(segment, Segment::Failed(Some(at)) if due(*at)));
            let recording = n;
            let preview = self.previews && page.level > 0 && !entry.snapshot_failed
                && !matches!(entry.segments.get(&n), Some(Segment::Ready(_)))
                && n + 1 == index.segments.len() && t >= index.segments[n][1]
                && loader.snapshot_time(page) == Some(index.segments[n][1]);
            if preview {
                n = SNAPSHOT;
            }
            let wanted = std::iter::once(((grid, 0, seq), n))
                .chain(preview.then_some(((REFINE, 0, seq), recording)))
                .chain(ahead.iter().map(|&(k, ms)| ((AHEAD, ms, seq), k)))
                .chain(held.clone().map(|k| ((AHEAD, u64::MAX, seq), k)));
            for (urgency, k) in wanted {
                // Only focus knows whether the recording behind a preview is needed.
                if urgency.0 != REFINE {
                    entry.request(page, k, loader);
                }
                self.wanted.push((urgency, Job::Segment(page, k)));
            }
            let drawn = entry.slot.and_then(|(_, segment)| segment).filter(|&k| k != n);
            if let Some(k) = drawn
                && self.flashed.is_some()
                && entry.synced + 1 >= frame
                && let Some(Segment::Ready(decoder)) = entry.segments.remove(&k)
            {
                entry.leaving = Some(decoder);
            }
            entry.segments.retain(|&k, _| {
                k == n || k == recording || ahead.iter().any(|&(a, _)| a == k) || held.contains(&k)
            });
        }

        if self.flashed.is_none() || self.jumping || lead.still() {
            entry.leaving = None;
        }
        let decoder_ready = matches!(entry.segments.get(&n), Some(Segment::Ready(_)));
        // Any segment it keeps, playing, ahead or held, that failed is fetched again.
        let failed = entry.segments.values().any(|segment| matches!(segment, Segment::Failed(Some(_))));
        self.retrying |= grid.is_some() && failed;
        if grid.is_some() && matches!(entry.segments.get(&n), Some(Segment::Loading)) {
            self.stalled += 1;
        }
        let page_bytes = PAGE_SAMPLES * sample_bytes(page.level);
        let ready = match (decoder_ready, entry.slot) {
            // The slot mirrors this decoder: send what changed, if this frame's changes leave
            // room; otherwise put the page back, and a later frame goes straight to its
            // playhead, skipping the times between.
            (true, Some((slot, Some(segment)))) if segment == n => {
                let Some(Segment::Ready(decoder)) = entry.segments.get_mut(&n) else { unreachable!() };
                let before = decoder.applied();
                // A page back in view may show a moment long past: it catches up quietly.
                let plays_on = !self.jumping && !lead.still() && entry.synced + 1 >= frame;
                let (changed, flashed) = if self.flashed.is_some() && plays_on {
                    flash::seek(decoder, t)
                } else {
                    (decoder.seek(t), Vec::new())
                };
                let areas = upload_areas(&changed, page.level);
                let bytes: usize = areas.iter().map(|area| area.bytes(page.level)).sum();
                // The top page can be the last current image for the whole view. If the
                // changed rows used their allowance, try the remaining fill budget.
                let budget = if self.changed + bytes <= CHANGE_BUDGET {
                    Some(&mut self.changed)
                } else if page == TOP_PAGE && may_fill(self.filled, self.drawn_held[1], grid, bytes) {
                    Some(&mut self.filled)
                } else {
                    None
                };
                if let Some(spent) = budget {
                    *spent += bytes;
                    for area in areas {
                        let packed = pack_area(&area, page.level, decoder.state(), &mut self.pack_scratch);
                        write(page, slot, area, packed);
                    }
                    if let Some(out) = self.flashed.as_mut().filter(|_| !flashed.is_empty()) {
                        out.changed.push(((pool(page), slot), flashed));
                    }
                    entry.synced = frame;
                    Ready::Slot(slot)
                } else {
                    decoder.seek_events(before);
                    self.deferred = true;
                    if grid.is_some() {
                        self.stalled += 1;
                    }
                    Ready::Behind(slot)
                }
            }
            // A new segment, or no slot yet: fill a slot with the whole page, if this frame's
            // uploads leave room. Until then prefer a current stand-in to the old slot.
            (true, current) if !may_fill(self.filled, self.drawn_held[1], grid, page_bytes) => {
                if grid.is_some() {
                    self.stalled += 1;
                }
                self.deferred = true;
                self.drawn_held[0] |= grid == Some(0);
                match current {
                    Some((slot, _)) => Ready::Behind(slot),
                    None => return Ready::Pending,
                }
            }
            (true, current) => {
                let Some(slot) = current.map(|(slot, _)| slot).or_else(|| self.allocate(page)) else {
                    return Ready::Crowded;
                };
                let kept = current.is_some();
                self.filled += page_bytes;
                let entry = self.entries.get_mut(&page).expect("entry exists");
                let Some(Segment::Ready(decoder)) = entry.segments.get_mut(&n) else { unreachable!() };
                write(page, slot, Area::rows(0..wpa_pyramid::PAGE), decoder.state_at(t));
                if let Some(left) = entry.leaving.take().filter(|_| kept)
                    && let Some(out) = &mut self.flashed
                {
                    let flashed = flash::between(left.state(), decoder.state(), sample_bytes(page.level));
                    if !flashed.is_empty() {
                        out.changed.push(((pool(page), slot), flashed));
                    }
                }
                entry.slot = Some((slot, Some(n)));
                entry.synced = frame;
                Ready::Slot(slot)
            }
            (false, Some((slot, _))) => Ready::Behind(slot),
            // A segment that failed to load shows nothing rather than waiting forever.
            (false, None) if matches!(entry.segments.get(&n), Some(Segment::Failed(_))) => return Ready::Empty,
            (false, None) => return Ready::Pending,
        };
        if let Ready::Slot(slot) | Ready::Behind(slot) = ready {
            self.pools[pool(page)].used[slot as usize] = frame;
        }
        ready
    }

    /// Load the segment before the one `page` plays at `t` while the playhead rests: the first
    /// scrub back from the newest moment then shows the whole canvas as it was, if coarsely,
    /// rather than the newer picture until its own pages come in.
    fn want_before(&mut self, page: PageId, t: u64, loader: &mut Loader) {
        let Some(entry) = self.entries.get_mut(&page).filter(|_| self.lead.still()) else { return };
        let Index::Ready(index) = &entry.index else { return };
        let Some(before) = index.segment_at(t).and_then(|n| n.checked_sub(1)) else { return };
        if matches!(entry.request(page, before, loader), Segment::Loading) {
            self.wanted.push(((AHEAD, 0, self.wanted.len()), Job::Segment(page, before)));
        }
    }

    /// Whether `page` is ready to stand in at `t` ([`Self::mirrors`]), kept so if it is.
    fn stands_by(&mut self, page: PageId, t: u64) -> bool {
        let ready = self.mirrors(page, t);
        if ready && let Some(entry) = self.entries.get_mut(&page) {
            entry.touched = self.frame;
            if let Some((slot, _)) = entry.slot {
                self.pools[pool(page)].used[slot as usize] = self.frame;
            }
        }
        ready
    }

    /// Whether `page`'s slot holds the segment playing at `t`, its decoder loaded.
    fn mirrors(&self, page: PageId, t: u64) -> bool {
        let Some(entry) = self.entries.get(&page) else { return false };
        let Index::Ready(index) = &entry.index else { return false };
        let Some(n) = index.segment_at(t) else { return false };
        matches!(entry.segments.get(&n), Some(Segment::Ready(_))) && entry.slot.is_some_and(|(_, s)| s == Some(n))
    }

    /// A slot for `page`: a free one, or the least recently drawn one not drawn this frame.
    fn allocate(&mut self, page: PageId) -> Option<u32> {
        let (frame, pool_of) = (self.frame, pool(page));
        let pool = &mut self.pools[pool_of];
        let slot = pool.owners.iter().position(Option::is_none).or_else(|| {
            (0..pool.owners.len()).filter(|&s| pool.used[s] < frame).min_by_key(|&s| pool.used[s])
        })?;
        if let Some(previous) = pool.owners[slot].replace(page)
            && let Some(entry) = self.entries.get_mut(&previous)
        {
            entry.slot = None;
        }
        if let Some(out) = &mut self.flashed {
            out.refilled.push((pool_of, slot as u32));
        }
        Some(slot as u32)
    }
}

/// Whether an upload of `bytes` at urgency `grid` (or standing in, `None`) can use the fill
/// budget. Other levels wait if the drawn level had to defer a fill last frame
/// (`drawn_held`). Even a first upload can wait if taking in a decoder took this turn.
fn may_fill(filled: usize, drawn_held: bool, grid: Option<u8>, bytes: usize) -> bool {
    let fits = filled == 0 || filled + bytes <= FILL_BUDGET;
    fits && (grid == Some(0) || !drawn_held) && crate::turn::may_upload(filled == 0)
}

/// The segments of a page (`segments`, each `[start, end]`) to have loaded beside `n`, the
/// one drawn at `t`, each with the archive milliseconds
/// before the playhead enters it. Paused where it opened, the next one, for playing on. Still,
/// both neighbours, for a seek or scrub either way.
/// Playing, the next one whatever the lead, then any more the playhead enters within it, up
/// to [`MAX_AHEAD`].
fn ahead(segments: &[[u64; 2]], n: usize, t: u64, lead: Lead) -> Vec<(usize, u64)> {
    let next = n + 1;
    // Only the first MAX_AHEAD of a long history are ever looked at.
    let after = (next < segments.len()).then_some((next, 0));
    let (entered, lead_ms): (Box<dyn Iterator<Item = (usize, u64)>>, u64) = match lead {
        Lead::Opened => return after.into_iter().collect(),
        Lead::Still => {
            return n.checked_sub(1).map(|before| (before, 0)).into_iter().chain(after).collect();
        }
        Lead::Ahead(Direction::Forward, ms) => {
            (Box::new((next..segments.len()).map(|k| (k, segments[k][0].saturating_sub(t)))), ms)
        }
        // Going back, the playhead enters a segment where the one after it starts.
        Lead::Ahead(Direction::Backward, ms) => {
            (Box::new((0..n).rev().map(|k| (k, t.saturating_sub(segments[k + 1][0])))), ms)
        }
    };
    entered
        .take(MAX_AHEAD)
        .enumerate()
        .take_while(|&(i, (_, ms))| i == 0 || ms <= lead_ms)
        .map(|(_, ahead)| ahead)
        .collect()
}

/// Bytes of decoders for a screen `points` across (CSS points on the web): [`DECODERS_PER_POINT`]
/// of its area, from [`MIN_DECODERS`] to [`MAX_DECODERS`], or [`LITTLE_DECODERS`] when the
/// machine is known to have little `memory` (gigabytes).
pub fn decoder_budget([width, height]: [f64; 2], memory: Option<f64>) -> usize {
    let most = if memory.is_some_and(|memory| memory <= LITTLE_MEMORY) { LITTLE_DECODERS } else { MAX_DECODERS };
    ((width * height * DECODERS_PER_POINT) as usize).clamp(MIN_DECODERS, most)
}

/// Keep the decoders of every timelapse within `budget` bytes together: `drawing`, whose
/// table this frame is done, and the `others` (the rest of the chain and those set aside).
/// The others' go first, then those of `drawing`'s pages out of view, each least recently
/// drawn first; the pages `drawing` drew this frame keep whatever they hold.
pub fn keep_decoders_within<'a>(drawing: &mut Pages, others: impl IntoIterator<Item = &'a mut Pages>, budget: usize) {
    let drawing_holds = drawing.memory();
    let mut held = 0;
    for pages in others {
        pages.keep_decoders_within(budget.saturating_sub(drawing_holds + held));
        held += pages.memory();
    }
    drawing.keep_decoders_within(budget.saturating_sub(held));
}

/// A grid's pages row by row, `None` where a page lies outside the timelapse's tiles.
fn in_grid(grid: &Grid, tiles: TileBounds) -> Vec<Option<PageId>> {
    let x = (tiles.x[0] >> grid.level)..=(tiles.x[1] >> grid.level);
    let y = (tiles.y[0] >> grid.level)..=(tiles.y[1] >> grid.level);
    grid.pages().map(|page| (x.contains(&page.x) && y.contains(&page.y)).then_some(page)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pages at `frame` with a level-0 decoder each, one per frame in `drawn`, and the bytes
    /// one decoder holds.
    fn pages_drawn_in(frame: u64, drawn: &[u64]) -> (Pages, usize) {
        let palette = [[0, 0, 0, 0], [255, 0, 0, 255]];
        let bytes = wpa_codec::SegmentWriter::new(0, &vec![1; PAGE_SAMPLES], &palette).unwrap().encode().unwrap();
        let decoder = || Box::new(Decoder::new(&bytes, &palette).unwrap());
        let mut pages = Pages { frame, ..Pages::default() };
        for &touched in drawn {
            let entry = Entry { touched, segments: HashMap::from([(0, Segment::Ready(decoder()))]), ..Entry::default() };
            pages.entries.insert(PageId::new(0, touched as u16, 0), entry);
        }
        (pages, decoder().memory())
    }

    /// The frames in which the pages that kept their decoders were drawn.
    fn kept(pages: &Pages) -> Vec<u64> {
        let mut kept: Vec<u64> = pages.entries.values().filter(|e| e.memory() > 0).map(|e| e.touched).collect();
        kept.sort_unstable();
        kept
    }

    /// Criterion: over the budget, the decoders of the pages drawn longest ago go first, and
    /// a page drawn this frame keeps its decoder whatever it holds.
    #[test]
    fn decoders_out_of_view_go_least_recently_drawn_first() {
        let (mut pages, one) = pages_drawn_in(10, &[3, 5, 7, 10]);

        pages.keep_decoders_within(3 * one);
        assert_eq!(kept(&pages), [5, 7, 10]);
        pages.keep_decoders_within(0);
        assert_eq!(kept(&pages), [10], "the page drawn this frame stays");
    }

    /// Criterion: a page giving up its decoders keeps the segments still loading, so coming
    /// back to it doesn't fetch them again.
    #[test]
    fn a_page_giving_up_its_decoders_keeps_what_is_still_loading() {
        let (mut pages, _) = pages_drawn_in(10, &[3, 10]);
        let page = PageId::new(0, 3, 0);
        pages.entries.get_mut(&page).unwrap().segments.insert(1, Segment::Loading);

        pages.keep_decoders_within(0);
        let segments = &pages.entries[&page].segments;
        assert!(matches!(segments.get(&1), Some(Segment::Loading)) && !segments.contains_key(&0));
    }

    /// Criterion: a page's last segment, kept to flash what the next one changes, goes once the
    /// page is out of view, and counts as memory until then.
    #[test]
    fn a_page_out_of_view_lets_go_of_the_segment_it_was_leaving() {
        let (mut pages, one) = pages_drawn_in(10, &[9, 10]);
        for (page, entry) in &mut pages.entries {
            let Some(Segment::Ready(decoder)) = entry.segments.remove(&0) else { unreachable!() };
            (entry.leaving, entry.slot) = (Some(decoder), Some((u32::from(page.x), Some(0))));
        }
        assert_eq!(pages.memory(), 2 * one);
        pages.resolved.insert(PageId::new(0, 10, 0), Ready::Behind(10));
        pages.begin_frame();
        assert_eq!(kept(&pages), [10]);
        pages.begin_frame();
        assert_eq!(pages.memory(), 0);
    }

    /// Criterion: the timelapses of a chain share one budget. Those not drawing give up
    /// their decoders first, even the pages they drew last; then the one drawing gives up
    /// those of its pages out of view; its pages in view stay past the budget.
    #[test]
    fn the_chain_shares_one_budget_and_the_timelapses_not_drawing_go_first() {
        let (mut drawing, one) = pages_drawn_in(20, &[18, 19, 20]);
        let (mut other, _) = pages_drawn_in(9, &[7, 8, 9]);
        other.release_slots();
        let total = |drawing: &Pages, other: &Pages| drawing.memory() + other.memory();

        keep_decoders_within(&mut drawing, [&mut other], 6 * one);
        assert_eq!((kept(&drawing), kept(&other)), (vec![18, 19, 20], vec![7, 8, 9]), "within budget, all stay");
        keep_decoders_within(&mut drawing, [&mut other], 4 * one);
        assert_eq!((kept(&drawing), kept(&other)), (vec![18, 19, 20], vec![9]));
        assert_eq!(total(&drawing, &other), 4 * one);
        keep_decoders_within(&mut drawing, [&mut other], 2 * one);
        assert_eq!((kept(&drawing), kept(&other)), (vec![19, 20], vec![]));
        keep_decoders_within(&mut drawing, [&mut other], 0);
        assert_eq!(kept(&drawing), [20], "the page in view stays");
    }

    /// Criterion: the budget grows with the screen in points, whatever its pixel ratio: a
    /// phone gets about a quarter of what a laptop or anything larger gets, unless that has
    /// little memory.
    #[test]
    fn the_decoder_budget_grows_with_the_screen() {
        let mb = |points| decoder_budget(points, None) >> 20;
        assert_eq!(mb([320.0, 568.0]), MIN_DECODERS >> 20, "a small phone");
        assert!((120..=160).contains(&mb([390.0, 844.0])), "an iPhone: {} MB", mb([390.0, 844.0]));
        assert!(mb([390.0, 844.0]) < mb([1024.0, 768.0]) && mb([1024.0, 768.0]) < MAX_DECODERS >> 20, "an iPad");
        assert_eq!(mb([1440.0, 900.0]), MAX_DECODERS >> 20, "a laptop");
        assert_eq!(mb([3840.0, 2160.0]), MAX_DECODERS >> 20);
        assert_eq!(decoder_budget([1366.0, 768.0], Some(4.0)) >> 20, 192, "a cheap laptop");
        assert_eq!(decoder_budget([1440.0, 900.0], Some(8.0)), MAX_DECODERS);
    }

    /// Which segments load beside the one playing: the next one as it opens, both neighbours
    /// when still, otherwise the next one whatever the lead and any more the playhead enters within it, each with
    /// how soon, in the direction of play.
    #[test]
    fn the_segments_ahead_follow_the_playhead_within_the_lead() {
        // Five segments of a second each from 1 s, the playhead halfway into segment n.
        let segments: Vec<[u64; 2]> = (1..=5).map(|s| [s * 1_000, s * 1_000 + 999]).collect();
        let forward = |ms| Lead::Ahead(Direction::Forward, ms);
        let backward = |ms| Lead::Ahead(Direction::Backward, ms);
        // The lead, the segment playing, and each segment ahead with how soon it plays.
        type Case = (Lead, usize, &'static [(usize, u64)]);
        let cases: [Case; 9] = [
            (Lead::Opened, 1, &[(2, 0)]),
            (Lead::Opened, 4, &[]),
            (Lead::Still, 1, &[(0, 0), (2, 0)]),
            (Lead::Still, 0, &[(1, 0)]),
            (forward(100), 1, &[(2, 500)]),
            (forward(1_600), 1, &[(2, 500), (3, 1_500)]),
            (forward(60_000), 1, &[(2, 500), (3, 1_500)]),
            (backward(100), 1, &[(0, 500)]),
            (forward(60_000), 4, &[]),
        ];
        for (lead, n, expected) in cases {
            let t = segments[n][0] + 500;
            assert_eq!(ahead(&segments, n, t, lead), expected, "{lead:?} from segment {n}");
        }
    }
}
