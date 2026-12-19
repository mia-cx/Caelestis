//! Several timelapses played as one timeline, oldest first: each plays from its own start
//! until the next one starts, and the last to its end. The player chains an older
//! timelapse built from someone else's archive (see `wpa-backfill`) before the archive's own.

use wpa_codec::manifest::{Manifest, PageIndex, Provenance, TileBounds};

/// The live opening scan fills in the initial canvas as tiles arrive. Historical
/// snapshots instead record when artwork first appeared on each page.
#[derive(Clone, Copy)]
pub enum FirstCapture {
    FromStart,
    AtCapture,
}

impl FirstCapture {
    /// How to display the first image of each page in this recording.
    pub fn of(manifest: &Manifest) -> Self {
        if manifest.source.is_some() { Self::AtCapture } else { Self::FromStart }
    }

    /// The segment to draw at `t`, or none while the page is transparent.
    pub fn segment_at(self, index: &PageIndex, t: u64) -> Option<usize> {
        index.segment_at(t).or_else(|| {
            (matches!(self, Self::FromStart) && !index.segments.is_empty()).then_some(0)
        })
    }
}

/// The timelapse that plays at `t`: the last to start by then, or the first before any has.
pub fn playing(chain: &[&Manifest], t: u64) -> usize {
    chain
        .iter()
        .rposition(|manifest| manifest.start_ms <= t)
        .unwrap_or(0)
}

/// The span the `i`th timelapse plays in Unix milliseconds. Only the last includes its end.
pub fn span(chain: &[&Manifest], i: usize) -> [u64; 2] {
    let to = chain
        .get(i + 1)
        .map_or(chain[i].end_ms, |next| next.start_ms);
    [chain[i].start_ms, to.max(chain[i].start_ms)]
}

/// Exact display times and pixel counts for a mixed archive, or the original activity buckets.
pub fn activity(m: &Manifest) -> impl Iterator<Item = (u64, u64)> + '_ {
    let snapshots = m.source.as_ref().map_or(&[][..], |s| s.snapshots.as_slice());
    let counts = if snapshots.is_empty() { &m.activity.counts[..] } else { &[] };
    snapshots.iter().map(|s| (s.at_ms, s.count)).chain(
        counts.iter().enumerate()
            .filter(|&(_, &count)| count > 0)
            .map(|(i, &count)| (m.start_ms + i as u64 * m.activity.bucket_ms, count))
    )
}

/// Snapshot times and the handoff to the next timelapse. The museum's own recording
/// changes continuously and has no snap points.
fn snapshots(chain: &[&Manifest], t: f64) -> Option<Vec<f64>> {
    let i = playing(chain, t as u64);
    let manifest = chain[i];
    manifest.source.as_ref()?;
    let to = span(chain, i)[1] as f64;
    let mut times: Vec<f64> = activity(manifest)
        .map(|(at, _)| at as f64)
        .take_while(|&time| time < to || (time == to && i + 1 == chain.len()))
        .collect();
    if i + 1 < chain.len() {
        times.push(to);
    }
    Some(times)
}

/// Where the playhead shows `t`: on the last snapshot by then while snapshots play, as the
/// map can't change between them; `t` itself elsewhere.
pub fn shown(chain: &[&Manifest], t: f64) -> f64 {
    snapshots(chain, t)
        .and_then(|times| times.into_iter().take_while(|&time| time <= t).last())
        .unwrap_or(t)
}

/// `t` moved onto the nearest snapshot while snapshots play, so a scrub lands on one.
pub fn snap(chain: &[&Manifest], t: f64) -> f64 {
    snapshots(chain, t)
        .and_then(|times| times.into_iter().min_by(|a, b| (a - t).abs().total_cmp(&(b - t).abs())))
        .unwrap_or(t)
}

/// The snapshot after the one shown at `t`, or before it when not `forward`, while snapshots
/// play. `None` elsewhere, or past the first one.
pub fn step(chain: &[&Manifest], t: f64, forward: bool) -> Option<f64> {
    let times = snapshots(chain, t)?;
    let shown = shown(chain, t);
    match forward {
        true => times.into_iter().find(|&time| time > shown),
        false => times.into_iter().rev().find(|&time| time < shown),
    }
}

/// The whole timeline: the first start to the last end.
pub fn bounds(chain: &[&Manifest]) -> [u64; 2] {
    let last = chain.last().expect("a chain has a timelapse");
    [chain[0].start_ms, last.end_ms.max(chain[0].start_ms)]
}

/// Credit the last snapshot still on screen, including the quiet time before the next one.
pub fn credit<'m>(chain: &[&'m Manifest], t: u64) -> Option<&'m Provenance> {
    Some(chain[playing(chain, t)].source.as_ref()?.at(t))
}

/// The tiles any of the timelapses has history for.
pub fn tiles(chain: &[&Manifest]) -> TileBounds {
    let union = |a: [u16; 2], b: [u16; 2]| [a[0].min(b[0]), a[1].max(b[1])];
    chain
        .iter()
        .skip(1)
        .fold(chain[0].tiles, |tiles, manifest| TileBounds {
            x: union(tiles.x, manifest.tiles.x),
            y: union(tiles.y, manifest.tiles.y),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use wpa_codec::manifest::{Activity, FORMAT};

    fn manifest(start_ms: u64, end_ms: u64, source: Option<Provenance>) -> Manifest {
        Manifest {
            format: FORMAT,
            palette: vec![[0; 4]],
            start_ms,
            end_ms,
            tiles: TileBounds {
                x: [0, 0],
                y: [0, 0],
            },
            activity: Activity {
                bucket_ms: 60_000,
                counts: Vec::new(),
            },
            unwatched: Vec::new(),
            journal_offset: 0,
            source: source.map(Into::into),
        }
    }

    fn archive() -> Provenance {
        Provenance {
            name: "Wplace Daily Archives".into(),
            url: "https://wplace.eralyon.net".into(),
            maintainer: "Hugi-R".into(),
            maintainer_url: "https://github.com/Hugi-R/wplace-daily-archives".into(),
            note: String::new(),
        }
    }

    /// While snapshots play, the playhead sits on the one the map shows, a scrub lands on the
    /// nearest (or where the live timelapse takes over), and the arrows step between them.
    /// The live timelapse moves freely.
    #[test]
    fn the_playhead_snaps_to_snapshots_while_they_play() {
        const MINUTE: f64 = 60_000.0;
        let mut older = manifest(0, 600_000, Some(archive()));
        // Snapshots at minutes 1 and 4; the live timelapse starts at 5.
        older.activity.counts = vec![0, 7, 0, 0, 3];
        let live = manifest(300_000, 1_000_000, None);
        let chain = [&older, &live];
        let at = |minutes: f64| minutes * MINUTE;

        assert_eq!(shown(&chain, at(0.5)), at(0.5), "nothing to show before the first");
        assert_eq!(shown(&chain, at(2.0)), at(1.0));
        assert_eq!(shown(&chain, at(4.5)), at(4.0));
        assert_eq!(shown(&chain, at(6.5)), at(6.5));

        assert_eq!(snap(&chain, at(2.0)), at(1.0));
        assert_eq!(snap(&chain, at(3.0)), at(4.0));
        assert_eq!(snap(&chain, at(4.8)), at(5.0));
        assert_eq!(snap(&chain, at(6.5)), at(6.5));

        assert_eq!(step(&chain, at(2.0), true), Some(at(4.0)));
        assert_eq!(step(&chain, at(4.5), true), Some(at(5.0)));
        assert_eq!(step(&chain, at(4.5), false), Some(at(1.0)));
        assert_eq!(step(&chain, at(1.0), false), None);
        assert_eq!(step(&chain, at(6.5), true), None);
    }

    #[test]
    fn an_inserted_snapshot_keeps_its_credit_until_another_snapshot_replaces_it() {
        let mut history = manifest(100, 240_100, Some(archive()));
        history.activity.counts = vec![0, 9, 0, 4];
        let other = Provenance { name: "Another archive".into(), ..archive() };
        let sources = history.source.as_mut().unwrap();
        sources.contributors.push(other.clone());
        use wpa_codec::manifest::Snapshot;
        sources.snapshots = vec![
            Snapshot { at_ms: 60_100, source: 1, count: 9 },
            Snapshot { at_ms: 180_100, source: 0, count: 4 },
        ];
        let live = manifest(300_100, 400_100, None);
        let chain = [&history, &live];
        assert_eq!(credit(&chain, 60_099), Some(&archive()));
        assert_eq!(credit(&chain, 60_100), Some(&other));
        assert_eq!(credit(&chain, 180_099), Some(&other));
        assert_eq!(credit(&chain, 180_100), Some(&archive()));
        assert_eq!(credit(&chain, 300_100), None);
    }

    /// The older archive plays, credited, until the live timelapse starts, even where the
    /// two overlap or leave a gap; from then on the live one plays, with no credit.
    #[test]
    fn the_older_archive_plays_and_is_credited_until_the_live_timelapse_starts() {
        let archive = archive();
        let older = manifest(100, 500, Some(archive.clone()));
        for live_start in [400, 700] {
            let live = manifest(live_start, 1_000, None);
            let chain = [&older, &live];
            assert_eq!(bounds(&chain), [100, 1_000]);
            assert_eq!(span(&chain, 0), [100, live_start]);
            for t in [0, 100, 350, live_start - 1] {
                assert_eq!(playing(&chain, t), 0, "at {t}");
                assert_eq!(credit(&chain, t), Some(&archive), "at {t}");
            }
            for t in [live_start, 999, 2_000] {
                assert_eq!(playing(&chain, t), 1, "at {t}");
                assert_eq!(credit(&chain, t), None, "at {t}");
            }
        }
    }
}
