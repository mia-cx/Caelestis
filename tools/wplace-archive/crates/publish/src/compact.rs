//! Which packs an upload merges into the one it writes.
//!
//! Every upload writes one pack: the files that changed, and the live bytes of the packs it
//! merges, all in pack order. Merging keeps two things small:
//!
//! - **Pack count.** Packs are size-tiered: walking from the newest, a pack holding fewer
//!   live bytes than all the packs newer than it is merged with them. So each pack holds at
//!   least as much as everything after it, sizes at least double going back, and the count
//!   grows with the logarithm of the uploads. It never exceeds [`MAX_PACKS`].
//! - **Garbage**, the copies later packs superseded: mostly the open segments an upload sends
//!   again each time a page changes. Once the packs hold more than [`GARBAGE_LIMIT`] times
//!   their live bytes, the newest packs, where garbage gathers, are merged too, until what
//!   remains would hold at most [`GARBAGE_TARGET`] times.
//!
//! The merged packs are read once each, front to back ([`Sources`](crate::sink::Sources)).

use wpa_codec::pack::Pack;

/// The most packs a manifest reads from, the one an upload writes included.
pub(crate) const MAX_PACKS: usize = 16;
/// Stored bytes over live bytes that set off merging for garbage.
const GARBAGE_LIMIT: f64 = 2.0;
/// Stored bytes over live bytes a merge for garbage brings the packs down to.
const GARBAGE_TARGET: f64 = 1.5;

/// The index of the first of `packs` (oldest first) the next upload merges: all from there on.
/// `packs.len()` merges none.
pub(crate) fn plan(packs: &[Pack]) -> usize {
    let mut first = packs.len();
    let mut newer = 0;
    for (i, pack) in packs.iter().enumerate().rev() {
        if pack.live < newer {
            first = i;
        }
        newer += pack.live;
    }
    let (stored, live) = packs
        .iter()
        .fold((0, 0), |(s, l), p| (s + p.size, l + p.live));
    let after = |first: usize| {
        let merged = &packs[first..];
        stored - merged.iter().map(|p| p.size).sum::<u64>()
            + merged.iter().map(|p| p.live).sum::<u64>()
    };
    if stored as f64 > GARBAGE_LIMIT * live as f64 {
        while first > 0 && after(first) as f64 > GARBAGE_TARGET * live as f64 {
            first -= 1;
        }
    }
    first.min(MAX_PACKS - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packs(sizes: &[(u64, u64)]) -> Vec<Pack> {
        (0..)
            .zip(sizes)
            .map(|(pack, &(size, live))| Pack { pack, size, live })
            .collect()
    }

    #[test]
    fn a_pack_smaller_than_those_after_it_merges_with_them() {
        assert_eq!(
            plan(&packs(&[(100, 100), (40, 40), (30, 30)])),
            3,
            "each holds at least what follows"
        );
        assert_eq!(plan(&packs(&[(100, 100), (20, 20), (30, 30)])), 1);
        assert_eq!(
            plan(&packs(&[(100, 100), (50, 50), (30, 30), (30, 30)])),
            0,
            "the merge cascades"
        );
    }

    #[test]
    fn garbage_past_the_limit_merges_the_newest_packs_until_under_the_target() {
        // 300 stored, 120 live: merging the two newest leaves 100 + 10 + 10 = 120 ≤ 180.
        let mostly_garbage = packs(&[(100, 100), (100, 10), (100, 10)]);
        assert_eq!(plan(&mostly_garbage), 1);
        // The oldest is the garbage: only rewriting everything brings it down.
        assert_eq!(plan(&packs(&[(1000, 100), (60, 60), (30, 30)])), 0);
    }

    #[test]
    fn the_pack_count_stays_bounded() {
        // Halving sizes never merge on size, but there are too many of them.
        let sizes: Vec<(u64, u64)> = (0..20).map(|i| (1 << (40 - i), 1 << (40 - i))).collect();
        let first = plan(&packs(&sizes));
        assert_eq!(first + 1, MAX_PACKS, "the packs kept and the one written");
    }
}
