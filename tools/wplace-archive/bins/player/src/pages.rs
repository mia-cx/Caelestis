//! Which pages are on the GPU, and at what time.
//!
//! Every frame the player asks for the pages in view at a time `t`. A page that is ready
//! has its decoder seeked to `t` and only the samples that changed written to its GPU slot,
//! so a slot always mirrors its decoder. A page still loading is drawn from its nearest
//! ready ancestor, cropped and scaled, so nothing goes blank while zooming. A page with no
//! history at `t` draws nothing, and neither do its ancestors' crops of it.

use std::collections::HashMap;
use std::ops::Range;

use wpa_codec::manifest::{PageIndex, TileBounds};
use wpa_codec::Decoder;
use wpa_pyramid::{PAGE, PageId, covering};

use crate::gpu::{Instance, SLOTS, WHOLE_PAGE, uploads};
use crate::loader::{Fetched, Loader};

/// Frames a page may go unused before its decoders are dropped (its index is kept).
const IDLE_FRAMES: u64 = 600;

/// Where a page stands this frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ready {
    /// Nothing to draw: no history at this time.
    Empty,
    /// Drawn from this GPU slot.
    Slot(u32),
    /// Still loading.
    Pending,
}

/// Writes `bytes` into a GPU slot at a byte offset.
pub type Write<'a> = dyn FnMut(u32, u64, &[u8]) + 'a;

pub struct Pages {
    entries: HashMap<PageId, Entry>,
    owners: Vec<Option<PageId>>,
    /// The frame each slot was last drawn in.
    used: Vec<u64>,
    frame: u64,
    resolved: HashMap<PageId, Ready>,
}

#[derive(Default)]
struct Entry {
    index: Index,
    segments: HashMap<usize, Segment>,
    /// The GPU slot and which segment's decoder it mirrors.
    slot: Option<(u32, usize)>,
    touched: u64,
}

#[derive(Default)]
enum Index {
    #[default]
    Unrequested,
    Loading,
    Ready(PageIndex),
    Absent,
}

enum Segment {
    Loading,
    Ready(Box<Decoder>),
    Failed,
}

impl Default for Pages {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            owners: vec![None; SLOTS as usize],
            used: vec![0; SLOTS as usize],
            frame: 0,
            resolved: HashMap::new(),
        }
    }
}

impl Pages {
    /// Take in a finished fetch. Returns a message for a failure worth showing.
    pub fn receive(&mut self, fetched: Fetched) -> Option<String> {
        match fetched {
            Fetched::Manifest(_) => None,
            Fetched::Index(page, result) => {
                let entry = self.entries.entry(page).or_default();
                let (index, error) = match result {
                    Ok(Some(index)) if !index.segments.is_empty() => (Index::Ready(index), None),
                    Ok(_) => (Index::Absent, None),
                    Err(error) => (Index::Absent, Some(format!("{error:#}"))),
                };
                entry.index = index;
                error
            }
            Fetched::Segment(page, n, result) => {
                let entry = self.entries.entry(page).or_default();
                let (segment, error) = match result {
                    Ok(Some(decoder)) => (Segment::Ready(Box::new(decoder)), None),
                    Ok(None) => (Segment::Failed, Some(format!("{page:?} segment {n} is missing"))),
                    Err(error) => (Segment::Failed, Some(format!("{error:#}"))),
                };
                entry.segments.insert(n, segment);
                error
            }
        }
    }

    /// Start a frame: forget last frame's answers, and drop decoders nobody has looked at
    /// for a while.
    pub fn begin_frame(&mut self) {
        self.frame += 1;
        self.resolved.clear();
        if self.frame.is_multiple_of(IDLE_FRAMES) {
            let frame = self.frame;
            for entry in self.entries.values_mut() {
                if entry.touched + IDLE_FRAMES < frame {
                    entry.segments.clear();
                }
            }
        }
    }

    /// The instances drawing `wanted` at time `t`, with each page's screen rectangle from
    /// `rect`. Requests what is missing from `loader` and writes changed samples through
    /// `write`.
    pub fn instances(
        &mut self,
        wanted: &[PageId],
        t: u64,
        loader: &mut Loader,
        write: &mut Write<'_>,
        rect: impl Fn(PageId) -> [f32; 4],
    ) -> Vec<Instance> {
        let mut instances = Vec::with_capacity(wanted.len());
        for &page in wanted {
            let mut source = Some(page);
            while let Some(candidate) = source {
                match self.resolve(candidate, t, loader, write) {
                    Ready::Slot(slot) => {
                        let uv = crop(candidate, page);
                        instances.push(Instance { rect: rect(page), uv, slot, _pad: [0; 3] });
                        break;
                    }
                    Ready::Empty => break,
                    Ready::Pending => source = candidate.parent(),
                }
            }
        }
        instances
    }

    /// Whether every page asked for this frame was ready or empty.
    pub fn settled(&self) -> bool {
        !self.resolved.values().any(|r| *r == Ready::Pending)
    }

    fn resolve(&mut self, page: PageId, t: u64, loader: &mut Loader, write: &mut Write<'_>) -> Ready {
        if let Some(ready) = self.resolved.get(&page) {
            return *ready;
        }
        let ready = self.resolve_now(page, t, loader, write);
        self.resolved.insert(page, ready);
        ready
    }

    fn resolve_now(&mut self, page: PageId, t: u64, loader: &mut Loader, write: &mut Write<'_>) -> Ready {
        let frame = self.frame;
        let entry = self.entries.entry(page).or_default();
        entry.touched = frame;
        let (n, count) = match &entry.index {
            Index::Unrequested => {
                loader.index(page);
                entry.index = Index::Loading;
                return Ready::Pending;
            }
            Index::Loading => return Ready::Pending,
            Index::Absent => return Ready::Empty,
            Index::Ready(index) => match index.segment_at(t) {
                Some(n) => (n, index.segments.len()),
                None => return Ready::Empty,
            },
        };
        // The segment playing, and its neighbours so playback crosses into either without a
        // gap, forward or backward.
        for k in n.saturating_sub(1)..(n + 2).min(count) {
            entry.segments.entry(k).or_insert_with(|| {
                loader.segment(page, k);
                Segment::Loading
            });
        }
        entry.segments.retain(|&k, _| k + 1 >= n && k <= n + 1);

        let decoder_ready = matches!(entry.segments.get(&n), Some(Segment::Ready(_)));
        let slot = match (decoder_ready, entry.slot) {
            // The slot mirrors this decoder: send what changed.
            (true, Some((slot, segment))) if segment == n => {
                let Some(Segment::Ready(decoder)) = entry.segments.get_mut(&n) else { unreachable!() };
                for (offset, bytes) in uploads(&decoder.seek(t), decoder.state()) {
                    write(slot, offset, bytes);
                }
                slot
            }
            // A new segment, or no slot yet: fill a slot with the whole page.
            (true, current) => {
                let Some(slot) = current.map(|(slot, _)| slot).or_else(|| self.allocate(page)) else {
                    return Ready::Pending;
                };
                let entry = self.entries.get_mut(&page).expect("entry exists");
                let Some(Segment::Ready(decoder)) = entry.segments.get_mut(&n) else { unreachable!() };
                decoder.seek(t);
                for (offset, bytes) in uploads(std::slice::from_ref(&WHOLE_PAGE), decoder.state()) {
                    write(slot, offset, bytes);
                }
                entry.slot = Some((slot, n));
                slot
            }
            // The next segment is still loading: keep showing the last one.
            (false, Some((slot, _))) => slot,
            // A segment that failed to load shows nothing rather than waiting forever.
            (false, None) if matches!(entry.segments.get(&n), Some(Segment::Failed)) => return Ready::Empty,
            (false, None) => return Ready::Pending,
        };
        self.used[slot as usize] = frame;
        Ready::Slot(slot)
    }

    /// A slot for `page`: a free one, or the least recently drawn one not drawn this frame.
    fn allocate(&mut self, page: PageId) -> Option<u32> {
        let slot = self.owners.iter().position(Option::is_none).or_else(|| {
            (0..self.owners.len())
                .filter(|&s| self.used[s] < self.frame)
                .min_by_key(|&s| self.used[s])
        })?;
        if let Some(previous) = self.owners[slot].replace(page)
            && let Some(entry) = self.entries.get_mut(&previous)
        {
            entry.slot = None;
        }
        Some(slot as u32)
    }
}

/// The samples of `source` that cover `page`, which is `source` or one of its descendants.
fn crop(source: PageId, page: PageId) -> [f32; 4] {
    let (sx, sy) = source.origin();
    let (px, py) = page.origin();
    let stride = f64::from(source.stride());
    let u0 = f64::from(px - sx) / stride;
    let v0 = f64::from(py - sy) / stride;
    let size = f64::from(PAGE) / f64::from(1u32 << (source.level - page.level));
    [u0 as f32, v0 as f32, (u0 + size) as f32, (v0 + size) as f32]
}

/// The pages at `level` in view that lie within the timelapse's tiles.
pub fn wanted(level: u8, tiles: TileBounds, view: (Range<f64>, Range<f64>)) -> Vec<PageId> {
    let x = (tiles.x[0] >> level)..=(tiles.x[1] >> level);
    let y = (tiles.y[0] >> level)..=(tiles.y[1] >> level);
    covering(level, view.0, view.1)
        .filter(|page| x.contains(&page.x) && y.contains(&page.y))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_ancestor_crop_covers_exactly_the_child() {
        let child = PageId::containing(0, 1_036_500, 703_200);
        let parent = child.parent().unwrap();
        let [u0, v0, u1, v1] = crop(parent, child);
        assert_eq!([u1 - u0, v1 - v0], [500.0, 500.0]);
        let (cx, cy) = child.origin();
        let (px, py) = parent.origin();
        assert_eq!([u0, v0], [((cx - px) / 2) as f32, ((cy - py) / 2) as f32]);
        assert_eq!(crop(child, child), [0.0, 0.0, 1000.0, 1000.0]);
    }
}
