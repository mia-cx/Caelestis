//! Reading one timelapse's samples for an area at one level, moment after moment, through a
//! [`Loader`] of its own, so an export never competes with the view for fetches or decoders.
//! Segments decode in the loader's workers on the web. Each page keeps the segment showing the
//! moment asked for and the one after it, so memory stays bounded and the next segment is
//! usually in by the time it is needed.

use std::collections::HashMap;

use wpa_codec::Decoder;
use wpa_codec::manifest::PageIndex;
use wpa_pyramid::{PAGE, PageId, pages_per_side, sample_bytes};

use super::plan::Rect;
use crate::loader::{Fetched, Loader};

enum Index {
    Loading,
    Ready(PageIndex),
    /// No history: transparent throughout.
    Absent,
}

enum Segment {
    Loading,
    Ready(Box<Decoder>),
    Failed,
}

struct Page {
    id: PageId,
    index: Index,
    segments: HashMap<usize, Segment>,
    /// The segment last read, kept until [`AreaReader::changes`] has compared it with the next.
    at: Option<usize>,
}

pub struct AreaReader {
    loader: Loader,
    level: u8,
    /// The area, in samples at `level`.
    area: Rect,
    pages: Vec<Page>,
    failed: Option<String>,
}

impl AreaReader {
    /// A reader of the samples `area` at `level` of the timelapse at `base`, waking the player
    /// through `wake` as fetches land. It starts fetching at once.
    pub fn new(base: &str, level: u8, area: Rect, wake: impl Fn() + Send + Sync + 'static) -> Self {
        let mut loader = Loader::new(base, wake);
        loader.manifest();
        let last = u32::from(pages_per_side(level));
        let span = |[from, to]: [u32; 2]| (from / PAGE).min(last)..to.div_ceil(PAGE).min(last);
        let pages: Vec<Page> = span(area.y)
            .flat_map(|y| span(area.x).map(move |x| PageId::new(level, x as u16, y as u16)))
            .map(|id| {
                loader.index(id);
                Page {
                    id,
                    index: Index::Loading,
                    segments: HashMap::new(),
                    at: None,
                }
            })
            .collect();
        Self {
            loader,
            level,
            area,
            pages,
            failed: None,
        }
    }

    /// The area at `t` into `out`, row by row: a palette index a sample at level 0, as the
    /// timelapse stores it, else premultiplied RGBA as its pages hold it; zero where nothing is
    /// painted. `Ok(false)` while something it needs is loading; it fetches what is missing.
    pub fn read(&mut self, t: u64, out: &mut [u8]) -> Result<bool, String> {
        // Only changes need the segment before.
        self.pages.iter_mut().for_each(|page| page.at = None);
        if !self.load(t)? {
            return Ok(false);
        }
        let bytes = sample_bytes(self.level);
        let stride = self.area.width() as usize * bytes;
        for page in &mut self.pages {
            let [px, py] = [page.id.x, page.id.y].map(|v| u32::from(v) * PAGE);
            // The part of the page inside the area, in area samples.
            let x = [self.area.x[0].max(px), self.area.x[1].min(px + PAGE)];
            let y = [self.area.y[0].max(py), self.area.y[1].min(py + PAGE)];
            page.at = match &page.index {
                Index::Ready(index) => index.segment_at(t),
                _ => None,
            };
            let state = page.at.map(|n| {
                let Some(Segment::Ready(decoder)) = page.segments.get_mut(&n) else {
                    unreachable!("every page's segment is ready")
                };
                decoder.seek(t);
                decoder.state()
            });
            for row in y[0]..y[1] {
                let to = (row - self.area.y[0]) as usize * stride
                    + (x[0] - self.area.x[0]) as usize * bytes;
                let len = (x[1] - x[0]) as usize * bytes;
                let target = &mut out[to..to + len];
                match state {
                    Some(state) => {
                        let from = ((row - py) * PAGE + x[0] - px) as usize * bytes;
                        target.copy_from_slice(&state[from..from + len]);
                    }
                    None => target.fill(0),
                }
            }
        }
        Ok(true)
    }

    /// Hand `each` every sample that differs at `t` from the moment last read: where it is in
    /// the area, counted row by row, and its bytes before and now. `Ok(false)` while something
    /// it needs is loading, as [`read`](Self::read).
    pub fn changes(&mut self, t: u64, mut each: impl FnMut(usize, &[u8], &[u8])) -> Result<bool, String> {
        if !self.load(t)? {
            return Ok(false);
        }
        let bytes = sample_bytes(self.level);
        let (area, width) = (self.area, self.area.width() as usize);
        for page in &mut self.pages {
            let Index::Ready(index) = &page.index else { continue };
            let Some(n) = index.segment_at(t) else { continue };
            let origin = [page.id.x, page.id.y].map(|v| u32::from(v) * PAGE);
            let mut hand = |i: u32, before: &[u8], now: &[u8]| {
                let [x, y] = [origin[0] + i % PAGE, origin[1] + i / PAGE];
                let inside = (area.x[0]..area.x[1]).contains(&x) && (area.y[0]..area.y[1]).contains(&y);
                if inside && before != now {
                    each((y - area.y[0]) as usize * width + (x - area.x[0]) as usize, before, now);
                }
            };
            let at = |i: u32| i as usize * bytes..(i as usize + 1) * bytes;
            let last = page.at.replace(n);
            if last == Some(n) {
                let Some(Segment::Ready(decoder)) = page.segments.get_mut(&n) else { continue };
                let samples = decoder.pending(t);
                let before: Vec<u8> = samples.iter().flat_map(|&i| &decoder.state()[at(i)]).copied().collect();
                decoder.seek(t);
                for (&i, before) in samples.iter().zip(before.chunks_exact(bytes)) {
                    hand(i, before, &decoder.state()[at(i)]);
                }
                continue;
            }
            // Another segment starts from a keyframe, so every sample may differ.
            let last = last.and_then(|last| page.segments.remove(&last));
            let Some(Segment::Ready(decoder)) = page.segments.get_mut(&n) else { continue };
            decoder.seek(t);
            let blank = [0; 4];
            for i in 0..PAGE * PAGE {
                let before = match &last {
                    Some(Segment::Ready(last)) => &last.state()[at(i)],
                    _ => &blank[..bytes],
                };
                hand(i, before, &decoder.state()[at(i)]);
            }
        }
        Ok(true)
    }

    /// Whether every segment showing the area at `t` is in; it fetches what is missing.
    fn load(&mut self, t: u64) -> Result<bool, String> {
        self.take_fetched();
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        let mut ready = true;
        for page in &mut self.pages {
            let Index::Ready(index) = &page.index else {
                ready &= matches!(page.index, Index::Absent);
                continue;
            };
            let Some(n) = index.segment_at(t) else { continue };
            let wanted = [Some(n), (n + 1 < index.segments.len()).then_some(n + 1)];
            page.segments.retain(|k, _| wanted.contains(&Some(*k)) || page.at == Some(*k));
            for k in wanted.into_iter().flatten() {
                page.segments.entry(k).or_insert_with(|| {
                    self.loader.segment(page.id, k);
                    Segment::Loading
                });
            }
            match page.segments[&n] {
                Segment::Ready(_) => {}
                Segment::Loading => ready = false,
                Segment::Failed => {
                    return Err(format!(
                        "Part of the area ({:?}) couldn't be read.",
                        page.id
                    ));
                }
            }
        }
        Ok(ready)
    }

    fn take_fetched(&mut self) {
        for fetched in self.loader.drain() {
            match fetched {
                Fetched::Manifest(Ok(Some(_)))
                | Fetched::TrendIndex(_)
                | Fetched::Trend(..)
                | Fetched::Dropped(_) => {}
                Fetched::Manifest(Ok(None)) => self.failed = Some("The timelapse is gone.".into()),
                Fetched::Manifest(Err(error)) => self.failed = Some(format!("{error:#}")),
                Fetched::Index(id, result) => {
                    let Some(page) = self.pages.iter_mut().find(|page| page.id == id) else {
                        continue;
                    };
                    page.index = match result {
                        Ok(Some(index)) if !index.segments.is_empty() => Index::Ready(index),
                        Ok(_) => Index::Absent,
                        Err(error) => {
                            self.failed = Some(format!("{error:#}"));
                            Index::Absent
                        }
                    };
                }
                Fetched::Segment(id, n, result) => {
                    let Some(page) = self.pages.iter_mut().find(|page| page.id == id) else {
                        continue;
                    };
                    let segment = match result {
                        Ok(Some(decoder)) => Segment::Ready(Box::new(decoder)),
                        _ => Segment::Failed,
                    };
                    // Only if still wanted: one the playhead moved past stays dropped.
                    if let Some(slot) = page.segments.get_mut(&n) {
                        *slot = segment;
                    }
                }
            }
        }
    }
}
