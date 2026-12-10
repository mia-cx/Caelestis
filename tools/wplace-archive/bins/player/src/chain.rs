//! Several timelapses played as one timeline, oldest first: each plays from its own start
//! until the next one starts, and the last to its end. The player chains an older
//! timelapse built from someone else's archive (see `wpa-backfill`) before the archive's own.

use wpa_codec::manifest::{Manifest, Provenance, TileBounds};

/// The timelapse that plays at `t`: the last to start by then, or the first before any has.
pub fn playing(chain: &[&Manifest], t: u64) -> usize {
    chain
        .iter()
        .rposition(|manifest| manifest.start_ms <= t)
        .unwrap_or(0)
}

/// The span the `i`th timelapse plays, Unix milliseconds `[from, to)`.
pub fn span(chain: &[&Manifest], i: usize) -> [u64; 2] {
    let to = chain
        .get(i + 1)
        .map_or(chain[i].end_ms, |next| next.start_ms);
    [chain[i].start_ms, to.max(chain[i].start_ms)]
}

/// The whole timeline: the first start to the last end.
pub fn bounds(chain: &[&Manifest]) -> [u64; 2] {
    let last = chain.last().expect("a chain has a timelapse");
    [chain[0].start_ms, last.end_ms.max(chain[0].start_ms)]
}

/// Who to credit at `t`: the source of the timelapse playing, if someone else collected it.
pub fn credit<'m>(chain: &[&'m Manifest], t: u64) -> Option<&'m Provenance> {
    chain[playing(chain, t)].source.as_ref()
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
            source,
        }
    }

    /// The older archive plays, credited, until the live timelapse starts, even where the
    /// two overlap or leave a gap; from then on the live one plays, with no credit.
    #[test]
    fn the_older_archive_plays_and_is_credited_until_the_live_timelapse_starts() {
        let archive = Provenance {
            name: "Wplace Daily Archives".into(),
            url: "https://wplace.eralyon.net".into(),
            maintainer: "Hugi-R".into(),
            maintainer_url: "https://github.com/Hugi-R/wplace-daily-archives".into(),
            note: String::new(),
        };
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
