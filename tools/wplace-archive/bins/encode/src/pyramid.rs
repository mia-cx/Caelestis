use std::collections::VecDeque;
use std::fs;
use std::ops::{Range, RangeInclusive};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use anyhow::Context;
use rayon::prelude::*;
use wpa_codec::manifest::{PageIndex, index_path, segment_path};
use wpa_codec::{Decoder, SegmentWriter};
use wpa_contracts::TileId;
use wpa_pyramid::{PAGE, PAGE_SAMPLES, PageId, Reducer, sample_bytes, unit_index, unit_of};

use crate::PALETTE;
use crate::batch::{Batch, read_json, write_synced};

/// A rectangle of a page's samples, as column and row ranges.
pub type Rect = (Range<u32>, Range<u32>);

/// A page's history as its parent reads it.
pub type Child<'s> = Box<dyn History + Send + 's>;

/// Where a change falls in the one order every page replays its changes in: by time, then
/// by unit ([`wpa_pyramid::unit_index`]), then by `seq`, the change's place in its unit's
/// input (journal order in the encoder, segment order when the publisher replays a page). Sharded or not, a
/// page above the units replays the same changes in the same order, so it comes out the same.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Key {
    pub at_ms: u64,
    pub unit: u32,
    pub seq: u32,
}

/// A page's changes in one run, in [`Key`] order, as its parent reads them.
pub trait History {
    /// The next change: where it falls and the samples it may have changed. The page's
    /// state moves on to after it.
    fn next(&mut self) -> anyhow::Result<Option<(Key, Rect)>>;
    /// The page's samples as of the change [`History::next`] last returned; `None` while it
    /// has no history.
    fn state(&self) -> Option<&[u8]>;
}

impl<H: History + ?Sized> History for &mut H {
    fn next(&mut self) -> anyhow::Result<Option<(Key, Rect)>> {
        (**self).next()
    }

    fn state(&self) -> Option<&[u8]> {
        (**self).state()
    }
}

/// What [`Pyramid::close`] wrote.
#[derive(Clone, Copy, Debug, Default)]
pub struct Written {
    /// Pages whose index changed.
    pub pages: usize,
    /// Segment files written.
    pub segments: usize,
}

/// The pages of a timelapse directory being brought up to date, built bottom-up one subtree
/// at a time ([`Pyramid::build`]): a page's history depends only on its four children's, so
/// it is built right after them, from their changes merged in [`Key`] order, each reduced
/// into it over the area it changed. Coarse levels stay exact reductions of the levels below.
/// Only pages at its `levels` are written: [`crate::encode`] writes from level 0 up, and
/// the publisher (`wpa_publish`) feeds in the shards' level-6 histories and writes the levels
/// above.
///
/// A built page goes straight to the batch and hands its parent only its list of changes;
/// its parent reads its states back from its segments. Sibling subtrees build in parallel,
/// so each thread holds about one page per level, with up to four children's segment
/// decoders, whatever the canvas size.
pub struct Pyramid<'a> {
    batch: Batch<'a>,
    levels: RangeInclusive<u8>,
    /// Resume each page's last segment from the directory, rather than start afresh.
    append: bool,
    /// How the changes level 0 hands its parents are dated; see [`Pyramid::dated`].
    first_ms: Option<u64>,
    floor_ms: u64,
    reducer: Reducer,
    /// Pages whose index changed, and segment files staged.
    pages: AtomicUsize,
    segments: AtomicUsize,
    /// Mip segments closed this run, as [`Page::closed`].
    closed: Mutex<Vec<(String, bool)>>,
}

impl<'a> Pyramid<'a> {
    /// Write the pages at `levels` into `batch`'s directory, appending to their history there
    /// when `append`.
    pub fn new(batch: Batch<'a>, levels: RangeInclusive<u8>, append: bool) -> Self {
        Self {
            batch,
            levels,
            append,
            first_ms: None,
            floor_ms: 0,
            reducer: Reducer::new(&PALETTE),
            pages: AtomicUsize::new(0),
            segments: AtomicUsize::new(0),
            closed: Mutex::default(),
        }
    }

    /// Date the changes level 0 hands the levels above it. A tile's first state counts from
    /// `first_ms`, the timelapse's start, so the coarse levels show every tile from the first
    /// frame: a tile's first capture often comes hours after the start, while its level-0 page
    /// stays transparent until then (readers draw that page's first keyframe in its place).
    /// No change lands before `floor_ms`: a later run never changes the levels above 0 at or
    /// before what an earlier one encoded up to, so a publisher may read them up to there as
    /// final. Without it, changes keep their own times.
    pub fn dated(self, first_ms: u64, floor_ms: u64) -> Self {
        Self {
            first_ms: Some(first_ms),
            floor_ms,
            ..self
        }
    }

    /// Build every page at the pyramid's levels above `items`, which sit on pages one level
    /// (`page_of`) and are sorted in Morton order of those, items on one page in their own
    /// order. `leaf` turns the items on one such page into its history. A page is built once
    /// its children are; sibling subtrees build in parallel.
    pub fn build<'s, T: Send>(
        &self,
        items: &'s mut [T],
        page_of: impl Fn(&T) -> PageId + Sync,
        leaf: impl Fn(&Self, PageId, &'s mut [T]) -> anyhow::Result<Child<'s>> + Sync,
    ) -> anyhow::Result<()> {
        debug_assert!(items.is_sorted_by_key(|item| page_of(item).morton()));
        let top = *self.levels.end();
        let roots: Vec<_> = items
            .chunk_by_mut(|a, b| page_of(a).ancestor(top) == page_of(b).ancestor(top))
            .collect();
        roots.into_par_iter().try_for_each(|group| {
            let root = page_of(&group[0]).ancestor(top);
            self.subtree(root, group, &page_of, &leaf).map(drop)
        })
    }

    /// The history of `page`, built from `items`, all of which lie under it.
    fn subtree<'s, T: Send>(
        &self,
        page: PageId,
        items: &'s mut [T],
        page_of: &(impl Fn(&T) -> PageId + Sync),
        leaf: &(impl Fn(&Self, PageId, &'s mut [T]) -> anyhow::Result<Child<'s>> + Sync),
    ) -> anyhow::Result<Option<Child<'s>>> {
        if page_of(&items[0]).level == page.level {
            return leaf(self, page, items).map(Some);
        }
        let ids = page
            .children()
            .expect("a page above the items has children");
        let level = page.level - 1;
        let groups: Vec<_> = items
            .chunk_by_mut(|a, b| page_of(a).ancestor(level) == page_of(b).ancestor(level))
            .collect();
        let built: Vec<_> = groups
            .into_par_iter()
            .map(|group| {
                let child = page_of(&group[0]).ancestor(level);
                let at = ids
                    .iter()
                    .position(|&id| id == child)
                    .expect("a child of the page");
                Ok((at, self.subtree(child, group, page_of, leaf)?))
            })
            .collect::<anyhow::Result<_>>()?;
        let mut children: [Option<Child<'s>>; 4] = Default::default();
        for (at, child) in built {
            children[at] = child;
        }
        self.reduce(page, children)
    }

    /// Build `parent` from its children's histories, merged in [`Key`] order. Every change at
    /// one time is reduced in before the parent takes one state for that time: a state
    /// between two changes at one time is one no reader seeking by time can see, and pushing
    /// each would fill segments, and start new ones, with states no one plays. `None` when
    /// they have no changes, which leaves it as it was.
    fn reduce<'s>(
        &self,
        parent: PageId,
        mut children: [Option<Child<'s>>; 4],
    ) -> anyhow::Result<Option<Child<'s>>> {
        let ids = parent.children().expect("a parent has children");
        let mut heads: [Option<(Key, Rect)>; 4] = Default::default();
        for (head, child) in heads.iter_mut().zip(&mut children) {
            if let Some(child) = child {
                *head = child.next()?;
            }
        }
        if heads.iter().all(Option::is_none) {
            return Ok(None);
        }
        let mut page = Page::load(self.batch.root(), parent, self.append)?;
        // The page's state after every push, which is where each change is reduced into.
        let mut scratch: Box<[u8]> = match page.state() {
            Some(samples) => samples.into(),
            None => vec![0; PAGE_SAMPLES * sample_bytes(parent.level)].into(),
        };
        // The top page has no parent to read its changes.
        let keep = parent.level < *self.levels.end();
        let mut changes = Vec::new();
        let next = |heads: &[Option<(Key, Rect)>; 4]| {
            let keys = heads.iter().enumerate();
            let keys = keys.filter_map(|(i, head)| head.as_ref().map(|(key, _)| (*key, i)));
            keys.min()
        };
        while let Some((first, _)) = next(&heads) {
            let mut area: Option<Rect> = None;
            while let Some((_, i)) = next(&heads).filter(|(key, _)| key.at_ms == first.at_ms) {
                let (_, (columns, rows)) = heads[i].take().expect("a head");
                let child = children[i].as_mut().expect("a child with a change");
                let (c, r) =
                    self.reducer
                        .reduce(ids[i], child.state(), columns, rows, &mut scratch);
                area = Some(match area {
                    None => (c, r),
                    Some((ac, ar)) => (
                        ac.start.min(c.start)..ac.end.max(c.end),
                        ar.start.min(r.start)..ar.end.max(r.end),
                    ),
                });
                heads[i] = child.next()?;
            }
            let changed = page.push(first.at_ms, &scratch, &self.batch)?;
            if keep {
                changes.push(Change::new(first, area.expect("a change"), changed));
            }
        }
        Ok(Some(Box::new(self.finish(page, changes)?)))
    }

    /// The batch the pages are staged into, for files a leaf writes beside them.
    pub fn batch(&self) -> &Batch<'a> {
        &self.batch
    }

    /// The level-0 page `id` as the directory holds it, to push its states into: the leaf
    /// [`Pyramid::build`] takes for it.
    pub fn leaf(&self, id: PageId) -> anyhow::Result<Leaf> {
        debug_assert_eq!(id.level, 0);
        Ok(Leaf {
            page: Page::load(self.batch.root(), id, self.append)?,
            unit: unit_index(unit_of(TileId::new(id.x, id.y))),
            changes: Vec::new(),
        })
    }

    /// Stage `page`'s open segment and index if it changed, and hand back its history this
    /// run, `changes` being what it did that changed samples, in order.
    fn finish(&self, mut page: Page, changes: Vec<Change>) -> anyhow::Result<Built> {
        if page.dirty {
            page.close(&self.batch)?;
            self.batch
                .stage(index_path(page.id), &serde_json::to_vec(&page.index)?)?;
            self.pages.fetch_add(1, Ordering::Relaxed);
        } else if let Some(events) = page.resumed {
            // Its state stayed as the run found it.
            let path = segment_path(page.id, page.index.segments.len());
            page.segments
                .push_back((self.batch.root().join(path), Some(events)));
        }
        self.segments.fetch_add(page.staged, Ordering::Relaxed);
        // The top level stays lossless: the publisher reads a shard's top pages back as its
        // inputs, and they must be the states its own levels were reduced from.
        if page.id.level < *self.levels.end() {
            self.closed
                .lock()
                .expect("closed segments poisoned")
                .extend(page.closed);
        }
        Ok(Built {
            changes: changes.into_iter(),
            segments: page.segments,
            open: None,
            applied: 0,
        })
    }

    /// Make the keyframes of the mip segments closed this run lossy, now that no page reads
    /// them back, and hand back the batch, with every page staged, for the files that must
    /// follow them, such as the manifest.
    pub fn close(self) -> anyhow::Result<(Batch<'a>, Written)> {
        let closed = self.closed.into_inner().expect("closed segments poisoned");
        let restaged = AtomicUsize::new(0);
        closed.into_par_iter().try_for_each(|(path, staged)| {
            let from = match staged {
                true => self.batch.staged_path(&path),
                false => self.batch.root().join(&path),
            };
            let bytes = fs::read(&from).with_context(|| format!("reading {}", from.display()))?;
            let lossy = wpa_codec::with_lossy_keyframe(&bytes)
                .with_context(|| format!("making {}'s keyframe lossy", from.display()))?;
            if staged {
                write_synced(&from, &lossy).with_context(|| format!("writing {}", from.display()))
            } else {
                restaged.fetch_add(1, Ordering::Relaxed);
                self.batch.stage(path, &lossy)
            }
        })?;
        let written = Written {
            pages: self.pages.into_inner(),
            segments: self.segments.into_inner() + restaged.into_inner(),
        };
        Ok((self.batch, written))
    }
}

/// A level-0 page taking whole states in time order ([`Pyramid::leaf`]): the archive's
/// captures in [`crate::encode`], or another archive's snapshots.
pub struct Leaf {
    page: Page,
    unit: u32,
    changes: Vec<Change>,
}

/// A level-0 page before its first state: transparent.
static EMPTY: [u8; PAGE_SAMPLES] = [0; PAGE_SAMPLES];

impl Leaf {
    /// The page's palette indices now; `None` while it has no history.
    pub fn state(&self) -> Option<&[u8]> {
        self.page.state()
    }

    /// Record that the page became `state`, palette indices, at `at_ms`. `seq` orders pushes
    /// at the same time in the same unit ([`Key`]), so it must rise between such pushes.
    /// Returns how many samples differ from the page's last state (all transparent before
    /// its first); 0 adds no event.
    pub fn push(
        &mut self,
        pyramid: &Pyramid<'_>,
        at_ms: u64,
        seq: u32,
        state: &[u8],
    ) -> anyhow::Result<u64> {
        let first = self.page.state().is_none();
        let old = self.page.state().unwrap_or(&EMPTY);
        let differ = old.iter().zip(state).filter(|(a, b)| a != b).count() as u64;
        let rect = changed_rect(old, state);
        let changed = self.page.push(at_ms, state, &pyramid.batch)?;
        if first && rect.is_none() {
            // A transparent first state is a keyframe its parent has already seen: the page
            // was transparent before it. The parent's first change reads the event after it.
            self.page.resumed = Some(0);
        }
        if let Some(rect) = rect {
            let dated = match pyramid.first_ms {
                Some(first_ms) if first => first_ms,
                _ => at_ms,
            };
            let key = Key {
                at_ms: dated.max(pyramid.floor_ms),
                unit: self.unit,
                seq,
            };
            self.changes.push(Change::new(key, rect, changed));
        }
        Ok(differ)
    }

    /// Stage the page if it changed, and hand back its history this run for its parent.
    pub fn finish<'s>(self, pyramid: &Pyramid<'_>) -> anyhow::Result<Child<'s>> {
        Ok(Box::new(pyramid.finish(self.page, self.changes)?))
    }
}

/// The smallest rectangle of a level-0 page, as column and row ranges, holding every sample
/// where `old` and `new` differ. `None` when they are equal.
fn changed_rect(old: &[u8], new: &[u8]) -> Option<Rect> {
    let width = PAGE as usize;
    let mut rect: Option<Rect> = None;
    for (j, (a, b)) in old.chunks(width).zip(new.chunks(width)).enumerate() {
        let differs = |(x, y): (&u8, &u8)| x != y;
        let Some(first) = a.iter().zip(b).position(differs) else {
            continue;
        };
        let last = a.iter().zip(b).rposition(differs).expect("the row differs");
        let (first, end, j) = (first as u32, last as u32 + 1, j as u32);
        rect = Some(match rect {
            None => (first..end, j..j + 1),
            Some((columns, rows)) => (
                columns.start.min(first)..columns.end.max(end),
                rows.start..j + 1,
            ),
        });
    }
    rect
}

/// A push into a page that may have changed samples, as its parent replays it.
pub(crate) struct Change {
    key: Key,
    /// The rectangle, as columns then rows; a page side fits in 16 bits.
    rect: [u16; 4],
    /// Whether the page's state changed, so its next state is in its segments.
    changed: bool,
}

impl Change {
    pub(crate) fn new(key: Key, (columns, rows): Rect, changed: bool) -> Self {
        let rect = [columns.start, columns.end, rows.start, rows.end].map(|v| v as u16);
        Self { key, rect, changed }
    }
}

/// A page built this run, read back for its parent: its changes, and its states from the
/// segments it wrote.
pub(crate) struct Built {
    changes: std::vec::IntoIter<Change>,
    /// Segments not yet opened, oldest first. The first carries, when the page resumed it,
    /// the events it held before this run, whose end is the page's state then.
    segments: VecDeque<(PathBuf, Option<usize>)>,
    open: Option<Decoder>,
    /// Events of the open segment applied.
    applied: usize,
}

impl Built {
    fn open_next(&mut self) -> anyhow::Result<()> {
        let (path, events) = self
            .segments
            .pop_front()
            .context("a change has a segment")?;
        let read = || Decoder::new(&fs::read(&path)?, &PALETTE);
        let mut decoder = read().with_context(|| format!("reading back {}", path.display()))?;
        self.applied = events.unwrap_or(0);
        decoder.seek_events(self.applied);
        self.open = Some(decoder);
        Ok(())
    }
}

impl History for Built {
    fn next(&mut self) -> anyhow::Result<Option<(Key, Rect)>> {
        let Some(change) = self.changes.next() else {
            self.open = None;
            return Ok(None);
        };
        if matches!(self.segments.front(), Some((_, Some(_)))) {
            self.open_next()?;
        }
        if change.changed {
            match &mut self.open {
                Some(decoder) if self.applied < decoder.event_times().len() => {
                    self.applied += 1;
                    decoder.seek_events(self.applied);
                }
                _ => self.open_next()?,
            }
        }
        let [c0, c1, r0, r1] = change.rect.map(u32::from);
        Ok(Some((change.key, (c0..c1, r0..r1))))
    }

    fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(Decoder::state)
    }
}

pub(crate) struct Page {
    id: PageId,
    index: PageIndex,
    open: Option<SegmentWriter>,
    dirty: bool,
    /// The events of the open segment its parent has already seen: those it held when this
    /// run resumed it, or 0 when its keyframe is a transparent first state ([`Leaf::push`]).
    resumed: Option<usize>,
    /// The segments closed this run, as [`Built`] reads them back.
    segments: VecDeque<(PathBuf, Option<usize>)>,
    /// Segment files staged.
    staged: usize,
    /// Mip segments a later one followed this run: their paths, and whether this run staged
    /// them. Their keyframes turn lossy once nothing reads them back ([`Pyramid::close`]).
    closed: Vec<(String, bool)>,
}

impl Page {
    fn load(out: &Path, id: PageId, append: bool) -> anyhow::Result<Self> {
        let mut page = Self {
            id,
            index: PageIndex::default(),
            open: None,
            dirty: false,
            resumed: None,
            segments: VecDeque::new(),
            staged: 0,
            closed: Vec::new(),
        };
        if append && let Some(mut index) = read_json::<PageIndex>(&out.join(index_path(id)))? {
            if index.segments.pop().is_some() {
                let path = out.join(segment_path(id, index.segments.len()));
                let load = || SegmentWriter::resume(&fs::read(&path)?, &PALETTE);
                let writer = load().with_context(|| format!("resuming {}", path.display()))?;
                page.resumed = Some(writer.events());
                page.open = Some(writer);
            }
            page.index = index;
        }
        Ok(page)
    }

    /// The page's current samples; `None` while it has no history.
    pub(crate) fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(SegmentWriter::state)
    }

    /// Returns whether the state changed.
    fn push(&mut self, at_ms: u64, state: &[u8], batch: &Batch<'_>) -> anyhow::Result<bool> {
        let mut at_ms = at_ms;
        if let Some(writer) = &mut self.open {
            if !writer.is_full() {
                let changed = writer.push(at_ms, state)?;
                self.dirty |= changed;
                return Ok(changed);
            }
            if writer.state() == state {
                return Ok(false);
            }
            // Match SegmentWriter::push when a late event arrives after an earlier append.
            at_ms = at_ms.max(writer.end_ms());
            let staged = self.dirty;
            let path = self.close(batch)?;
            if self.id.level > 0 {
                self.closed.push((path, staged));
            }
        }
        self.open = Some(SegmentWriter::new(at_ms, state, &PALETTE)?);
        self.dirty = true;
        Ok(true)
    }

    /// Close the open segment, staging it if it changed; returns its path.
    fn close(&mut self, batch: &Batch<'_>) -> anyhow::Result<String> {
        let writer = self.open.take().expect("only an open segment can close");
        let path = segment_path(self.id, self.index.segments.len());
        let read_from = if self.dirty {
            batch.stage(path.clone(), &writer.encode()?)?;
            self.staged += 1;
            batch.staged_path(&path)
        } else {
            batch.root().join(&path)
        };
        self.segments.push_back((read_from, self.resumed.take()));
        self.index
            .segments
            .push([writer.start_ms(), writer.end_ms()]);
        Ok(path)
    }
}
