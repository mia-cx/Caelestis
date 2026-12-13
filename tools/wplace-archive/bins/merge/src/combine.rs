//! The root manifest and trend index from the shards'.

use std::collections::BTreeMap;

use anyhow::ensure;
use wpa_codec::manifest::{Activity, FORMAT, Manifest, TileBounds};
use wpa_codec::pack;
use wpa_codec::trends::{self, Grain, Period, TrendIndex};

/// The manifest of the whole timelapse from its shards': the shared palette (an error if
/// they differ), the earliest start and latest end, the union of their tile bounds, their
/// activity summed bucket by bucket from the earliest start, and every span any shard
/// wasn't watching, since the canvas is incomplete there. A shard that has encoded nothing
/// yet is left out; `None` when all are. The result has no journal of its own, so its
/// `journal_offset` is 0.
///
/// A shard counts activity from its own start, so its buckets go to the root bucket each
/// starts in: off by less than one bucket when shards started a fraction of one apart.
pub fn manifest(shards: &[Manifest]) -> anyhow::Result<Option<Manifest>> {
    let shards: Vec<_> = shards
        .iter()
        .filter(|shard| shard.journal_offset > 0)
        .collect();
    let Some(first) = shards.first() else {
        return Ok(None);
    };
    let bucket_ms = first.activity.bucket_ms;
    for shard in &shards {
        ensure!(
            shard.format == pack::FORMAT,
            "a shard's timelapse is format {}, not {}",
            shard.format,
            pack::FORMAT
        );
        ensure!(
            shard.palette == first.palette,
            "the shards' palettes differ"
        );
        ensure!(
            shard.activity.bucket_ms == bucket_ms,
            "the shards' activity buckets differ"
        );
    }
    let start_ms = shards
        .iter()
        .map(|shard| shard.start_ms)
        .min()
        .expect("one shard");
    let end_ms = shards
        .iter()
        .map(|shard| shard.end_ms)
        .max()
        .expect("one shard");
    let union = |a: [u16; 2], b: [u16; 2]| [a[0].min(b[0]), a[1].max(b[1])];
    let tiles = shards.iter().fold(first.tiles, |tiles, shard| TileBounds {
        x: union(tiles.x, shard.tiles.x),
        y: union(tiles.y, shard.tiles.y),
    });

    let mut counts = Vec::new();
    for shard in &shards {
        let offset = ((shard.start_ms - start_ms) / bucket_ms) as usize;
        let end = offset + shard.activity.counts.len();
        if counts.len() < end {
            counts.resize(end, 0);
        }
        for (total, count) in counts[offset..end].iter_mut().zip(&shard.activity.counts) {
            *total += count;
        }
    }

    let mut spans: Vec<[u64; 2]> = shards
        .iter()
        .flat_map(|shard| shard.unwatched.iter().copied())
        .collect();
    spans.sort_unstable();
    let mut unwatched: Vec<[u64; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match unwatched.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].max(to),
            _ => unwatched.push([from, to]),
        }
    }

    Ok(Some(Manifest {
        format: FORMAT,
        palette: first.palette.clone(),
        start_ms,
        end_ms,
        tiles,
        activity: Activity { bucket_ms, counts },
        unwatched,
        journal_offset: 0,
        source: None,
    }))
}

/// The trend index of the whole canvas from its shards': every period any shard has, its
/// changes summed, and its watched time the least any shard watched (none for a shard
/// without the period). Changes cover the whole canvas only while every shard watched it,
/// so a rate of changes over watched time stays honest when one shard was down.
pub fn trend_index(shards: &[TrendIndex]) -> anyhow::Result<TrendIndex> {
    for shard in shards {
        ensure!(
            shard.format == trends::FORMAT,
            "a shard's trends are format {}, not {}",
            shard.format,
            trends::FORMAT
        );
    }
    // Pixel counts cover the whole canvas once every shard counts them.
    let pixels_from_ms = shards
        .iter()
        .map(|shard| shard.pixels_from_ms)
        .collect::<Option<Vec<_>>>();
    let mut merged = TrendIndex {
        pixels_from_ms: pixels_from_ms.and_then(|starts| starts.into_iter().max()),
        ..TrendIndex::default()
    };
    for grain in Grain::ALL {
        let mut periods = BTreeMap::<u64, Period>::new();
        for shard in shards {
            for period in shard.periods(grain) {
                let total = periods.entry(period.start_ms).or_insert_with(|| Period {
                    watched_secs: u64::MAX,
                    changes: 0,
                    pixels: 0,
                    overpaints: 0,
                    ..period.clone()
                });
                total.changes += period.changes;
                total.pixels += period.pixels;
                total.overpaints += period.overpaints;
            }
        }
        for (start_ms, total) in &mut periods {
            let watched = |shard: &TrendIndex| {
                let periods = shard.periods(grain);
                let at = periods.binary_search_by_key(start_ms, |period| period.start_ms);
                at.map_or(0, |at| periods[at].watched_secs)
            };
            total.watched_secs = shards.iter().map(watched).min().unwrap_or(0);
        }
        *merged.periods_mut(grain) = periods.into_values().collect();
    }
    Ok(merged)
}
