//! Building the levels above the shards from their level-6 history.

use std::collections::{BTreeMap, VecDeque};
use std::ops::Range;

use anyhow::{Context, ensure};
use wpa_codec::Decoder;
use wpa_encode::{History, Key, PALETTE, Pyramid, Rect};
use wpa_pyramid::{PAGE, PageId, sample_bytes, unit_index};

use crate::Position;
use crate::fetch::Input;

/// Build the pages above the inputs from their new history, bottom-up one subtree at a time
/// ([`Pyramid::build`]), and record in `positions` how far each input was read. Returns the
/// changes replayed.
pub(crate) fn replay(
    pyramid: &Pyramid<'_>,
    inputs: Vec<Input>,
    positions: &mut BTreeMap<String, Position>,
) -> anyhow::Result<usize> {
    let mut cursors: Vec<_> = inputs.into_iter().map(Cursor::new).collect();
    cursors.sort_by_key(|cursor| cursor.unit);
    pyramid.build(
        &mut cursors,
        |cursor| cursor.page,
        |_, _, cursor| Ok(Box::new(&mut cursor[0])),
    )?;
    let mut changes = 0;
    for cursor in cursors {
        let position = cursor.position.context("a replayed page has a segment")?;
        positions.insert(cursor.page.path(), position);
        changes += cursor.changes;
    }
    Ok(changes)
}

/// One level-6 page's new history, one change at a time: each segment's keyframe (the page
/// as a whole, which it became at that time), then each of its events. Its changes fall in
/// [`Key`] order by their time, its unit, and their place in its history.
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
    /// Changes replayed so far.
    changes: usize,
    position: Option<Position>,
}

impl History for Cursor {
    fn next(&mut self) -> anyhow::Result<Option<(Key, Rect)>> {
        while let Some(at_ms) = self.peek()? {
            let changed = self.step();
            self.changes += 1;
            if let Some(rect) = changed {
                let seq = u32::try_from(self.changes).context("too many changes in one merge")?;
                return Ok(Some((
                    Key {
                        at_ms,
                        unit: self.unit,
                        seq,
                    },
                    rect,
                )));
            }
        }
        // Done: free the decoded segment while the rest of the pyramid builds.
        self.open = None;
        Ok(None)
    }

    fn state(&self) -> Option<&[u8]> {
        self.open.as_ref().map(Decoder::state)
    }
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
            changes: 0,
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
            let mut decoder =
                Decoder::new(&bytes, &PALETTE).with_context(|| format!("reading {path}"))?;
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
