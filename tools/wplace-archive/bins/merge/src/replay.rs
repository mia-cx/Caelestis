//! Replaying the shards' level-6 history into the levels above.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, VecDeque};
use std::ops::Range;

use anyhow::{Context, ensure};
use wpa_codec::Decoder;
use wpa_encode::{Pyramid, Rect};
use wpa_pyramid::{PAGE, PageId, sample_bytes, unit_index};

use crate::Position;
use crate::fetch::Input;

/// Replay every input's new history into `pyramid`, all pages together in time order, and
/// record in `positions` how far each was read. Returns the changes replayed.
pub(crate) fn replay(
    pyramid: &mut Pyramid<'_>,
    inputs: Vec<Input>,
    positions: &mut BTreeMap<String, Position>,
) -> anyhow::Result<usize> {
    let mut cursors: Vec<_> = inputs.into_iter().map(Cursor::new).collect();
    // The next change of each page, earliest first; changes at one time unit by unit in
    // Morton order, as the encoder sorts them.
    let mut next = BinaryHeap::new();
    for (i, cursor) in cursors.iter_mut().enumerate() {
        if let Some(at_ms) = cursor.peek()? {
            next.push(Reverse((at_ms, cursor.unit, i)));
        }
    }
    let mut changes = 0;
    while let Some(Reverse((at_ms, _, i))) = next.pop() {
        let cursor = &mut cursors[i];
        let changed = cursor.step();
        pyramid.update(cursor.page, at_ms, cursor.state(), changed)?;
        changes += 1;
        if let Some(at_ms) = cursor.peek()? {
            next.push(Reverse((at_ms, cursor.unit, i)));
        }
    }
    for cursor in cursors {
        let position = cursor.position.context("a replayed page has a segment")?;
        positions.insert(cursor.page.path(), position);
    }
    Ok(changes)
}

/// One level-6 page's new history, one change at a time: each segment's keyframe (the page
/// as a whole, which it became at that time), then each of its events.
struct Cursor {
    page: PageId,
    unit: u32,
    /// Where the last merge stopped, to check against the first segment.
    resume: Option<Position>,
    /// Segments not yet opened: number, bytes and listed version.
    queued: VecDeque<(usize, Vec<u8>, String)>,
    open: Option<Decoder>,
    times: Vec<u64>,
    /// Changes of the open segment applied: its keyframe, then each event.
    applied: usize,
    position: Option<Position>,
}

impl Cursor {
    fn new(input: Input) -> Self {
        Self {
            page: input.page,
            unit: unit_index(input.page),
            resume: input.resume,
            queued: input.segments.into(),
            open: None,
            times: Vec::new(),
            applied: 0,
            position: None,
        }
    }

    /// The time of the next change, opening the next segment when the open one is done.
    fn peek(&mut self) -> anyhow::Result<Option<u64>> {
        loop {
            if let Some(decoder) = &self.open {
                match self.applied {
                    0 => return Ok(Some(decoder.start_ms())),
                    applied if applied <= self.times.len() => {
                        return Ok(Some(self.times[applied - 1]));
                    }
                    _ => {}
                }
            }
            let Some((segment, bytes, version)) = self.queued.pop_front() else {
                return Ok(None);
            };
            let path = format!("{}/{segment}.seg", self.page.path());
            let mut decoder = Decoder::new(&bytes).with_context(|| format!("reading {path}"))?;
            self.times = decoder.event_times().collect();
            self.applied = 0;
            if let Some(read) = self.resume.take() {
                ensure!(
                    read.start_ms == decoder.start_ms() && read.events <= self.times.len(),
                    "{path} no longer starts as the merge read it; a shard rewrote its \
                     history, so delete the merge's directory and merge again"
                );
                decoder.seek_events(read.events);
                self.applied = read.events + 1;
            }
            self.position = Some(Position {
                segment,
                start_ms: decoder.start_ms(),
                events: self.times.len(),
                version,
            });
            self.open = Some(decoder);
        }
    }

    /// Apply the change [`Cursor::peek`] named; returns the samples it changed.
    fn step(&mut self) -> Option<Rect> {
        let decoder = self.open.as_mut().expect("peek opened a segment");
        self.applied += 1;
        if self.applied == 1 {
            return Some((0..PAGE, 0..PAGE));
        }
        bounds(&decoder.seek_events(self.applied - 1))
    }

    fn state(&self) -> &[u8] {
        self.open.as_ref().expect("peek opened a segment").state()
    }
}

/// The smallest rectangle of a level-6 page holding the byte ranges `changed` of its
/// samples.
fn bounds(changed: &[Range<u32>]) -> Option<Rect> {
    let sample = sample_bytes(wpa_pyramid::SHARD_LEVEL) as u32;
    changed.iter().fold(None, |rect, range| {
        let (first, last) = (range.start / sample, range.end / sample - 1);
        let rows = first / PAGE..last / PAGE + 1;
        let columns = match rows.len() {
            1 => first % PAGE..last % PAGE + 1,
            _ => 0..PAGE,
        };
        Some(match rect {
            None => (columns, rows),
            Some((c, r)) => (
                c.start.min(columns.start)..c.end.max(columns.end),
                r.start.min(rows.start)..r.end.max(rows.end),
            ),
        })
    })
}
