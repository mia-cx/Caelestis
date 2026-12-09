use std::collections::{BTreeMap, btree_map::Entry};
use std::fs;
use std::ops::{Range, RangeInclusive};
use std::path::Path;

use anyhow::Context;
use wpa_codec::SegmentWriter;
use wpa_codec::manifest::{PageIndex, index_path, segment_path};
use wpa_pyramid::{PAGE_SAMPLES, PageId, Reducer, sample_bytes};

use crate::PALETTE;
use crate::batch::{Batch, read_json};

/// A rectangle of a page's samples, as column and row ranges.
pub type Rect = (Range<u32>, Range<u32>);

/// What [`Pyramid::close`] wrote.
#[derive(Clone, Copy, Debug)]
pub struct Written {
    /// Pages whose index changed.
    pub pages: usize,
    /// Segment files written.
    pub segments: usize,
}

/// The pages of a timelapse directory being brought up to date. Each change to a page is
/// reduced into its ancestors over the area that changed, so coarse levels stay exact
/// reductions of the levels below. Only pages at its `levels` are written: [`crate::encode`]
/// writes from level 0 up, and `wpa-merge` feeds in the shards' level-6 pages and writes
/// the levels above. Pages load on first use and stay in memory until [`Pyramid::close`].
pub struct Pyramid<'a> {
    batch: Batch<'a>,
    pages: BTreeMap<PageId, Page>,
    levels: RangeInclusive<u8>,
    /// Resume each page's last segment from the directory, rather than start afresh.
    append: bool,
    reducer: Reducer,
    /// The parent page being recomputed.
    scratch: Box<[u8]>,
    segments: usize,
}

impl<'a> Pyramid<'a> {
    /// Write the pages at `levels` into `batch`'s directory, appending to their history there
    /// when `append`.
    pub fn new(batch: Batch<'a>, levels: RangeInclusive<u8>, append: bool) -> Self {
        Self {
            batch,
            pages: BTreeMap::new(),
            levels,
            append,
            reducer: Reducer::new(&PALETTE),
            scratch: vec![0; PAGE_SAMPLES * sample_bytes(1)].into(),
            segments: 0,
        }
    }

    /// The current samples of `page`, one of the pages this pyramid writes; `None` while it
    /// has no history.
    pub fn state(&mut self, page: PageId) -> anyhow::Result<Option<&[u8]>> {
        Ok(load(&mut self.pages, self.batch.root(), page, self.append)?.state())
    }

    /// Record that `page` became `state` at `at_ms`, where `changed` bounds the samples that
    /// differ from its previous state (`None` when none do), then recompute its ancestors up
    /// to the top level over that area. A page below the pyramid's levels only feeds its
    /// parent, so its samples come from `state` alone.
    pub fn update(
        &mut self,
        page: PageId,
        at_ms: u64,
        state: &[u8],
        changed: Option<Rect>,
    ) -> anyhow::Result<()> {
        let (out, append) = (self.batch.root(), self.append);
        if self.levels.contains(&page.level) {
            let written =
                load(&mut self.pages, out, page, append)?.push(at_ms, state, &mut self.batch)?;
            self.segments += written;
        }
        let top = *self.levels.end();
        let (mut child, mut dirty) = (page, changed);
        while let (Some(parent), Some((columns, rows))) = (
            child.parent().filter(|parent| parent.level <= top),
            dirty.take(),
        ) {
            match load(&mut self.pages, out, parent, append)?.state() {
                Some(samples) => self.scratch.copy_from_slice(samples),
                None => self.scratch.fill(0),
            }
            let samples = match child == page {
                true => Some(state),
                false => load(&mut self.pages, out, child, append)?.state(),
            };
            dirty = Some(
                self.reducer
                    .reduce(child, samples, columns, rows, &mut self.scratch),
            );
            let written = load(&mut self.pages, out, parent, append)?.push(
                at_ms,
                &self.scratch,
                &mut self.batch,
            )?;
            self.segments += written;
            child = parent;
        }
        Ok(())
    }

    /// Stage every page that changed, its open segment and its index, and hand back the
    /// batch for the files that must follow them, such as the manifest.
    pub fn close(mut self) -> anyhow::Result<(Batch<'a>, Written)> {
        let mut pages = 0;
        for page in self.pages.values_mut().filter(|page| page.dirty) {
            self.segments += page.close(&mut self.batch)?;
            self.batch
                .stage(index_path(page.id), &serde_json::to_vec(&page.index)?)?;
            pages += 1;
        }
        Ok((
            self.batch,
            Written {
                pages,
                segments: self.segments,
            },
        ))
    }
}

/// `id` from `pages`, loading it from `out` on first use.
fn load<'p>(
    pages: &'p mut BTreeMap<PageId, Page>,
    out: &Path,
    id: PageId,
    append: bool,
) -> anyhow::Result<&'p mut Page> {
    Ok(match pages.entry(id) {
        Entry::Occupied(slot) => slot.into_mut(),
        Entry::Vacant(slot) => slot.insert(Page::load(out, id, append)?),
    })
}

struct Page {
    id: PageId,
    index: PageIndex,
    open: Option<SegmentWriter>,
    dirty: bool,
}

impl Page {
    fn load(out: &Path, id: PageId, append: bool) -> anyhow::Result<Self> {
        let mut page = Self {
            id,
            index: PageIndex::default(),
            open: None,
            dirty: false,
        };
        if append && let Some(mut index) = read_json::<PageIndex>(&out.join(index_path(id)))? {
            if index.segments.pop().is_some() {
                let path = out.join(segment_path(id, index.segments.len()));
                let load = || SegmentWriter::resume(&fs::read(&path)?);
                page.open = Some(load().with_context(|| format!("resuming {}", path.display()))?);
            }
            page.index = index;
        }
        Ok(page)
    }

    /// The page's current samples; `None` while it has no history.
    fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(SegmentWriter::state)
    }

    fn push(&mut self, at_ms: u64, state: &[u8], batch: &mut Batch<'_>) -> anyhow::Result<usize> {
        let mut written = 0;
        let mut at_ms = at_ms;
        if let Some(writer) = &mut self.open {
            if !writer.is_full() {
                self.dirty |= writer.push(at_ms, state);
                return Ok(0);
            }
            if writer.state() == state {
                return Ok(0);
            }
            // Match SegmentWriter::push when a late event arrives after an earlier append.
            at_ms = at_ms.max(writer.end_ms());
            written = self.close(batch)?;
        }
        self.open = Some(SegmentWriter::new(at_ms, state));
        self.dirty = true;
        Ok(written)
    }

    fn close(&mut self, batch: &mut Batch<'_>) -> anyhow::Result<usize> {
        let writer = self.open.take().expect("only an open segment can close");
        let written = usize::from(self.dirty);
        if self.dirty {
            batch.stage(
                segment_path(self.id, self.index.segments.len()),
                &writer.encode(),
            )?;
        }
        self.index
            .segments
            .push([writer.start_ms(), writer.end_ms()]);
        Ok(written)
    }
}
