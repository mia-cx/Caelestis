//! Which packs an upload merges into the ones it writes.
//!
//! An upload writes the files that changed and the live bytes of the packs it merges, all in
//! pack order, cut into packs of at most [`MAX_PACK`](crate::sink::MAX_PACK). A destination of
//! 60 GB is then about 1,800 packs, which costs nothing, since a reader fetches byte ranges.
//! Three rules select packs for merging:
//!
//! - **Garbage**, the copies later packs superseded: the index chunks each upload replaces,
//!   the frames a segment's refill replaces, segments sent again whole, and parts a merge
//!   copied. A pack holding less than half its size live is rewritten, so the packs a manifest
//!   reads hold at most about twice their live bytes.
//! - **Packs over the limit**, as written before the limit was lowered, are rewritten within
//!   it, oldest first, up to [`OVERSIZED_PER_UPLOAD`] bytes an upload.
//! - **Small packs** are size-tiered within runs that can pack tighter in order. A small
//!   pack holding fewer live bytes than all the newer small ones in its run merges with them.
//!
//! The merged packs may be any of the destination's, not only the newest: the upload copies
//! what its index names in each, which is the newest copy of everything, and leaves the rest.
//! Each merged pack streams in page order ([`Sources`](crate::sink::Sources)).

use wpa_codec::pack::Pack;

/// The most bytes of packs over the limit one upload rewrites, though always at least one
/// pack. Lowering the limit puts every pack over it at once, and rewriting a shard's 60 GB in
/// one upload would stall every store's encodes, which take turns with the uploads, for tens
/// of minutes while captures pile up on the hot volume. 4 GB is about a minute's reading, and
/// converts a 60 GB shard in 15 uploads.
const OVERSIZED_PER_UPLOAD: u64 = 4_000_000_000;

/// The pack numbers of `packs` (oldest first) the next upload merges, when packs hold at most
/// `max` bytes.
pub(crate) fn plan(packs: &[Pack], max: u64) -> Vec<u64> {
    // Estimate packing in order before filtering out full packs. Moving data also
    // rewrites the indexes naming it. Skipping a large intervening index can make
    // two small packs look mergeable when the same three packs would come back.
    let runs = packs.chunk_by(|a, b| a.live + b.live <= max);
    let mut oversized = 0;
    let mut merged = Vec::new();
    for run in runs {
        let mut first = run.len();
        let mut newer = 0;
        for (i, pack) in run.iter().enumerate().rev() {
            if pack.live >= max / 2 {
                continue;
            }
            if pack.live < newer {
                first = i;
            }
            newer += pack.live;
        }
        for (i, pack) in run.iter().enumerate() {
            if pack.live * 2 < pack.size || (i >= first && pack.live < max / 2) {
                merged.push(pack.pack);
            } else if pack.size > max
                && (oversized == 0 || oversized + pack.size <= OVERSIZED_PER_UPLOAD)
            {
                oversized += pack.size;
                merged.push(pack.pack);
            }
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAX: u64 = 1000;

    fn packs(sizes: &[(u64, u64)]) -> Vec<Pack> {
        (1..)
            .zip(sizes)
            .map(|(pack, &(size, live))| Pack { pack, size, live })
            .collect()
    }

    #[test]
    fn a_small_pack_smaller_than_the_small_ones_after_it_merges_with_them() {
        assert_eq!(
            plan(&packs(&[(100, 100), (40, 40), (30, 30)]), MAX),
            [0; 0],
            "each holds at least what follows"
        );
        assert_eq!(plan(&packs(&[(100, 100), (20, 20), (30, 30)]), MAX), [2, 3]);
        assert_eq!(
            plan(&packs(&[(100, 100), (50, 50), (30, 30), (30, 30)]), MAX),
            [1, 2, 3, 4],
            "the merge cascades"
        );
    }

    #[test]
    fn full_packs_stay_out_of_the_tiers() {
        // Full packs between and before the small ones never merge on size.
        let sizes = [(990, 990), (200, 200), (980, 980), (40, 40), (50, 50)];
        assert_eq!(plan(&packs(&sizes), MAX), [4, 5]);
        let full: Vec<(u64, u64)> = (0..120).map(|_| (990, 990)).collect();
        assert_eq!(
            plan(&packs(&full), MAX),
            [0; 0],
            "a hundred full packs are fine"
        );
    }

    #[test]
    fn a_pack_mostly_garbage_or_over_the_limit_is_rewritten_wherever_it_is() {
        let sizes = [
            (990, 400),
            (990, 990),
            (16_000, 16_000),
            (990, 600),
            (300, 300),
        ];
        assert_eq!(plan(&packs(&sizes), MAX), [1, 3]);
    }

    /// Lowering the limit under a 60 GB destination rewrites it a few GB an upload, oldest
    /// first, so no upload stalls the encodes; a pack larger than the budget still goes.
    #[test]
    fn packs_over_the_limit_are_rewritten_a_budget_at_a_time() {
        const OLD: (u64, u64) = (500_000_000, 500_000_000);
        let mut sizes = vec![OLD; 120];
        sizes.push((20 << 20, 20 << 20));
        assert_eq!(plan(&packs(&sizes), 32 << 20), (1..=8).collect::<Vec<_>>());
        assert_eq!(
            plan(&packs(&[(5_000_000_000, 5_000_000_000)]), 32 << 20),
            [1]
        );
    }
}
