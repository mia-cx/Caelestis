//! Order a bounded sample of one tile. Keep evidence even when no event is needed.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use wpa_contracts::CANVAS_TILES;
use wpa_pyramid::PageId;

const LIVE_START: u64 = 1_796_945_365_000; // 2026-12-10 23:29:25 UTC

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Eralyon,
    // The hour-zero seed supplies initial pixels without a fresh observation.
    Carry,
    Scheit,
    Snowpity,
    Murolem,
    Hugi,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Observation {
    pub x: u16,
    pub y: u16,
    pub source: Source,
    pub original: String,
    pub at_ms: u64,
    pub until_ms: u64,
    pub modified_ms: Option<u64>,
    pub state: String,
}

impl Observation {
    pub fn page(&self) -> PageId {
        PageId::new(0, self.x, self.y)
    }

    pub fn time(&self) -> u64 {
        // A crawl only establishes that the image was seen by the end of the window.
        match self.source {
            Source::Murolem => self.until_ms,
            _ => self.at_ms,
        }
    }

    pub fn baseline(&self) -> bool {
        matches!(self.source, Source::Eralyon | Source::Carry)
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.x < CANVAS_TILES && self.y < CANVAS_TILES,
            "invalid tile"
        );
        ensure!(
            !self.original.trim().is_empty(),
            "missing source identifier"
        );
        ensure!(
            self.at_ms <= self.until_ms && self.until_ms < LIVE_START,
            "invalid historical window"
        );
        ensure!(
            self.state.len() == 64
                && self
                    .state
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
            "invalid BLAKE3 hash"
        );
        Ok(())
    }

    fn conflicts(&self, other: &Self) -> bool {
        let different = self.state != other.state;
        if self.at_ms <= other.until_ms && other.at_ms <= self.until_ms {
            return different;
        }
        let (early, late) = if self.at_ms < other.at_ms {
            (self, other)
        } else {
            (other, self)
        };
        // A later image with an older modification clock needs review. Repeated
        // clocks can only corroborate the same image.
        if let (Some(a), Some(b)) = (early.modified_ms, late.modified_ms)
            && (a > b || (a == b && different))
        {
            return true;
        }
        early.source != Source::Carry
            && different
            && late.modified_ms.is_some_and(|t| t < early.at_ms)
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Review,
    Seed,
    Repeat,
    Keep,
    Earlier,
    Insert,
}

/// Compare all pairs before removing repeats. An ambiguous image must not
/// disappear just because it happened to sort behind another candidate.
pub fn resolve(rows: &[Observation]) -> Result<Vec<Decision>> {
    let mut decisions = Vec::new();
    let mut previous: Option<&Observation> = None;
    for (i, row) in rows.iter().enumerate() {
        // Later weeks start from the weekly collection's own last pixels.
        // They supply no evidence that the map reverted after an insertion.
        if previous.is_some() && row.source == Source::Carry {
            decisions.push(Decision::Seed);
            continue;
        }
        let suspect = row.modified_ms.is_some_and(|t| t > row.until_ms)
            || (row.source == Source::Hugi && row.modified_ms.is_none())
            || rows
                .iter()
                .enumerate()
                .filter(|(index, other)| {
                    other.source != Source::Carry || decisions.get(*index) == Some(&Decision::Keep)
                })
                .map(|(_, other)| other)
                .any(|other| (!row.baseline() || other.baseline()) && row.conflicts(other));
        if suspect {
            ensure!(!row.baseline(), "inconsistent baseline at {}", row.original);
            decisions.push(Decision::Review);
            continue;
        }
        decisions.push(if previous.is_some_and(|p| p.state == row.state) {
            Decision::Repeat
        } else if row.baseline() {
            Decision::Keep
        } else if rows[i + 1..]
            .iter()
            .find(|r| r.source == Source::Eralyon)
            .is_some_and(|r| r.state == row.state)
        {
            Decision::Earlier
        } else {
            Decision::Insert
        });
        previous = Some(row);
    }
    Ok(decisions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Decision::*;

    fn row(source: Source, at_ms: u64, until_ms: u64, state: &str) -> Observation {
        Observation {
            x: 1,
            y: 1,
            source,
            original: "capture".into(),
            at_ms,
            until_ms,
            modified_ms: None,
            state: state.into(),
        }
    }

    #[test]
    fn restores_a_repeated_baseline_after_an_insert_and_keeps_earlier_evidence() {
        use Source::*;
        let rows = [
            row(Eralyon, 1, 1, "a"),
            row(Scheit, 2, 2, "b"),
            row(Eralyon, 3, 3, "a"),
            row(Murolem, 4, 6, "c"),
            row(Snowpity, 7, 7, "c"),
            row(Eralyon, 8, 8, "c"),
        ];
        assert_eq!(
            resolve(&rows).unwrap(),
            [Keep, Insert, Keep, Earlier, Repeat, Repeat]
        );
    }

    #[test]
    fn a_held_capture_does_not_displace_the_opening_seed() {
        use Source::*;
        let mut rows = [
            row(Scheit, 10, 10, "b"),
            row(Carry, 11, 11, "a"),
            row(Eralyon, 12, 12, "a"),
        ];
        rows[2].modified_ms = Some(9);
        assert_eq!(resolve(&rows).unwrap(), [Review, Keep, Repeat]);
    }

    #[test]
    fn a_later_weekly_seed_cannot_undo_an_insertion() {
        use Source::*;
        let rows = [
            row(Carry, 1, 1, "a"),
            row(Scheit, 2, 2, "b"),
            row(Carry, 3, 3, "a"),
            row(Eralyon, 4, 4, "b"),
        ];
        assert_eq!(resolve(&rows).unwrap(), [Keep, Earlier, Seed, Repeat]);
    }

    #[test]
    fn holds_both_sides_of_a_conflict_and_protects_the_baseline() {
        use Source::*;
        let rows = [
            row(Eralyon, 1, 1, "a"),
            row(Scheit, 3, 3, "b"),
            row(Murolem, 2, 5, "a"),
            row(Snowpity, 6, 6, "b"),
            row(Eralyon, 6, 7, "a"),
        ];
        assert_eq!(
            resolve(&rows).unwrap(),
            [Keep, Review, Review, Review, Repeat]
        );
    }
}
