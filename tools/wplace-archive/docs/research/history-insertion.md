# Inserting snapshots into Wplace Museum

The [Eralyon converter](../backfill-eralyon.md) appends weeks in order. Passing a July
snapshot to a writer already in September would date it in September.
[`SegmentWriter::push`](../../crates/codec/src/lib.rs) clamps earlier times to its last event.

**Start with a local merge by tile.** Keep every observation's source, original identifier,
time evidence and hash of its decoded level-0 palette indices. Group all sources for a tile
before encoding it. This lets several observations share one read and one rewrite.

## What the clocks tell us

Store the time we saw an image separately from when Wplace says the tile last changed.
Neither tells us when each individual pixel was painted. Keep the original precision in UTC.

| Source | Evidence to keep |
| --- | --- |
| [Hugi-R / Eralyon](https://wplace.eralyon.net) | Join the weekly database's `versions.original_file` to the original incremental file when possible. Keep the snapshot hour where that is all we have. Join the tile's HTTP `Last-Modified` by file, x and y. |
| [Samuel Scheit](https://github.com/samuelscheit/wplace-archive) | The [workflow](https://github.com/samuelscheit/wplace-archive/blob/3ed7d77bd9129a8ebf88e50cb6fbae8ae041f826/.github/workflows/map-selfhosted-linux.yml) names the release before the crawl. Use the original `11/x/y.png` tar entry's modification time as a file write observation after checking the release window and scan order. Ignore derived zooms. |
| [murolem](https://github.com/murolem/wplace-archives) via [bczhc](https://github.com/bczhc/wplace-diffs) | One collection. The compact [diff index](https://github.com/bczhc/wplace-tools/blob/c3e57e99031d7c8444c521449912dd7a7c7c2f11/src/diff.rs) has no tile clock. Keep the original crawl start and duration as an interval. An original tile timestamp can narrow it. |
| [Snowpity](https://archive.snowpity.lol/) | Keep the filename's Unix time as a regional observation. Split at the supplied tile origin and dimensions. Outside that rectangle there is no observation. |

Across 186 Hugi incremental indexes from June 3 through December 10, 2026, 11,639,038
rows covered 1,536,478 tiles. In snapshot order, 10,010,465 subsequent modification times
advanced and 92,095 repeated. None regressed. Some timestamps predate the snapshot by days.
Sampled Scheit native files were written 37–98 minutes after the release tag across seven
releases. The published release time can be later still.

For each tile, compare **decoded pixels** against both neighbours. A match with the preceding
state needs no event. A match with the following state gives evidence it was visible earlier.
Keep that evidence even if it costs no new image. A different state between two known states
needs an event and a fresh delta into the following state. Never deduplicate across an
intervening change. A missing tile supplies no evidence of an erase.

Check a modification time against the matched image and surrounding observations before
using it. If two different images have the same timestamp, the clocks disagree, or their
capture windows overlap without evidence of order, retain both for review and leave the
published sequence alone. Keep the museum's own recording from 2026-12-10 23:29:25 UTC.
The December 9 and 10 Hugi incrementals bridge the end of the weekly files to that cutoff.

## A level-0 trial on December 18, 2026

The trial sampled 36 native PNGs from Scheit's July 10, August 2, August 9 and September 20
releases. It favoured large PNGs, taking two per [index chunk](../format-4.md#chunks)
from 18 chunks. It compared each at its file time against Eralyon manifest upload 10669.
Thirty matched the previous state. Four matched the following state, including one across
a segment boundary. Two supplied an intermediate image.

For example, on July 10 Scheit saved tile (585, 788) at 13:10:50 UTC. The next Eralyon
image differed and carried a modification time of 22:45:19 that day. Both observations
fit in order. Tile (1506, 632) already matched the following Eralyon image at 14:11:16.
Its modification time was 03:28:59. Preserve those two distinct times.

The trial inserted at the observed file time and compared the six changed segments using
the codec at `b23445a5d`. Each count is the new segment payload needed if the old byte ranges
can be referenced directly.

| Bytes reused | New bytes |
| --- | ---: |
| None, re-encode all six segments | 531,585 |
| Existing lossless keyframes | 238,180 |
| Keyframes and complete earlier zstd frames | 139,179 |
| Also keep later frames once the clock and pixels agree again | 126,834 |

| Scheit release in 2026 | Tile (x, y) | Observed UTC | Whole segment | Replacement frames |
| --- | --- | --- | ---: | ---: |
| July 10 | 1506, 632 | 14:11:16 | 204,142 | 89,472 |
| July 10 | 1506, 637 | 14:11:16 | 121,106 | 2,663 |
| July 10 | 585, 788 | 13:10:50 | 106,790 | 9,029 |
| July 10 | 1506, 857 | 14:11:17 | 25,892 | 946 |
| August 2 | 650, 1238 | 04:03:19 | 10,391 | 1,550 |
| August 9 | 623, 1164 | 02:35:43 | 63,264 | 23,174 |

To reproduce the comparison, start with the original level-0 segment active at the
observation. Decode to the preceding event, insert the candidate and replay the original
states that follow. Compare against a fresh encode from the original keyframe. For the
last two rows, split at zstd frame boundaries. Keep the prefix ending before the insertion.
Use `Split::first_frame` when rewriting the first frame and `Split::frame` otherwise.
An untouched suffix applies correctly only if its preceding event still has the same
absolute time and full state. The decoder matched the reference at the original event
times, the insertion and one millisecond before it. The next independent keyframe stays
in place when the insertion falls between segments.

## What still needs measuring

These are write sizes for six level-0 segments. The trial excludes reads, index changes,
extra playback ranges, segment rotation, coarser levels, activity and retained pack space.
It used small public CDN samples. A full pass should use the local source files and saved
publication index. The index locates old bytes but cannot reconstruct pruned segments alone.

1. After week 100 publishes, preserve the work directory and its publication index. Inventory
   the original weeks, the two extra incrementals and the other downloads. Check file sizes,
   missing pieces and timestamp conflicts before committing any changes.
2. Compare sparse edits to a single chronological rebuild of a dense region. Include a busy
   area, a quiet one and a segment boundary. Measure source reads, CPU, peak disk, new bytes
   and range counts. Include the cost of regenerating unavailable segments from local weeks.
   The current publisher needs new logic to reference unchanged ranges around an interior edit.
3. Use exact level-0 states for changed tiles and recompute affected ancestors and activity.
   Published mip keyframes can be lossy. Compare every level against a clean rebuild, including
   the restoration after an insert and seeks in reverse. Exercise restart and size limits.
4. Validate a separate candidate manifest, source credits and every referenced range before
   switching readers. Keep the previous manifest and its packs available for rollback.
