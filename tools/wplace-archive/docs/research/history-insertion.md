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

## All levels on December 19, 2026

**Append the two Hugi days with the weekly writer. For interior edits, first build a
clean reference.** Retaining identical segments and keyframes reduced new packed bytes
from 17,382,184 to 3,336,244 across four small trials. It cost 144 extra segment ranges
and still required the clean build. Reuse saves writes here. It has yet to save encoding time.

The final Eralyon week published through December 8 at 02:00 UTC. We checked 68 weekly
databases with 452 snapshots, 421 Scheit parts, 12,470 Snowpity images, 29 bczhc parts
and the two Hugi incrementals against the local inventory. The bczhc diffs also needed
the [initial snapshot](https://github.com/bczhc/wplace-diffs/releases), verified separately.
File sizes alone establish neither the completeness of a crawl nor the validity of its pixels.

| Sample | Candidates | Repeat | Earlier match | Other new state | Held for review |
| --- | ---: | ---: | ---: | ---: | ---: |
| Same 36 Scheit files as above | 36 | 30 | 4 | 2 | 0 |
| Snowpity, nine Miku images, July 9–11, 2026, 12 tiles each | 108 | 97 | 1 | 10 | 0 |
| murolem, seven tiles in the first five August 2025 crawls | 35 | 21 | 0 | 7 | 7 |
| Hugi, six tiles on December 9–10 | 8 | 0 | 0 | 8 | 0 |

The seven held images came from the initial crawl. Its interval overlaps the first
Eralyon hour and its pixels differ. All 28 following bczhc tile checksums passed.
The 36 Scheit PNGs and file times matched the downloaded tar parts. Archive entry order
doesn't establish the time. Even in coordinate order, neighbouring files can differ
by a second in the opposite direction.

Eralyon's hour-zero records supply a starting image. Treating them as captures would
invent observations on January 1, 2025. All 61 sampled seeds matched the preceding
week's final pixels, and all 63 available following seeds matched the sampled endings.
Only a tile's opening seed can initialize playback. Later seeds stay in the audit alone.
The trials anchor seeds at the preceding week's last hour without assigning a new
modification time. Each sample has its own clock and transparent surroundings. The upper
levels therefore measure the cost of these isolated samples, not the global map.

### Cost in bytes

| Sample | Clean packs + manifest | Reuse unchanged segments | Also reuse keyframes | New level 0 | New levels 1–11 | New index + manifest | Segment ranges, clean → reuse |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Scheit | 5,463,020 | 1,048,131 | 92,698 | 20,648 | 60,931 | 11,119 | 246 → 301 |
| Snowpity | 2,680,212 | 1,426,919 | 86,233 | 23,060 | 59,888 | 3,285 | 29 → 46 |
| murolem | 8,150,356 | 4,389,681 | 3,106,261 | 956,123 | 2,143,686 | 6,452 | 105 → 148 |
| Hugi | 1,088,596 | 1,088,662 | 51,052 | 11,690 | 35,768 | 3,594 | 29 → 58 |

The last three byte columns break down the keyframe option. The counters below cover
the clean merged run at `7c6c0f197` from normalized inputs through verification, including the audit,
work files, hourly activity, packing and playback. Reads and writes are Linux process
I/O counters (`rchar` and `wchar`), including cached reads. CPU seconds sum all threads.

| Sample | Source payload read | Process reads | Process writes | Audit file | CPU seconds | Wall seconds | Directory after run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Scheit | 5,476,625 | 29,447,984 | 12,823,256 | 35,540 | 15.52 | 4.81 | 16,326,656 |
| Snowpity | 43,866,408 | 17,495,112 | 7,014,482 | 35,937 | 3.24 | 1.79 | 7,499,776 |
| murolem | 766,144,142 | 36,870,448 | 20,094,162 | 24,427 | 7.45 | 3.28 | 17,989,632 |
| Hugi | 1,259,396 | 8,199,027 | 2,500,583 | 10,208 | 2.06 | 1.01 | 3,055,616 |

Source payload counts the sampled weekly blobs plus the PNGs, or the seed tarball
and four extracted diff files. It excludes staging, metadata scans, container overhead
and the separate neighbouring-week audit (14,044,962 compressed bytes). Building the
four baseline archives from normalized files took another 28.24 CPU seconds.
The reuse comparison then read both packed versions in full, including 17,340,594
baseline bytes. Retaining their four packs keeps 17,327,618 bytes on disk, including
3,280,432 superseded bytes with keyframe reuse. No production pack reads were needed.

### Repeating the trial

The [offline example](../../bins/backfill/examples/insertion/main.rs) operates on
bounded samples. Supply JSON lines with `x`, `y`, `source` (`eralyon`, `carry`,
`hugi`, `murolem`, `scheit` or `snowpity`), `original`, inclusive UTC bounds
`at_ms` and `until_ms`, optional `modified_ms` and `state`. The latter is the
lowercase BLAKE3 hex digest of one million native palette indices in row order.
Place their zstd-compressed bytes in `states/<digest>` beside the input. Preserve the
original filename and tile coordinates even for identical images.

```sh
export RAYON_NUM_THREADS=4 TOKIO_WORKER_THREADS=2
for mode in baseline merged reference; do
  cargo run --release --locked -p wpa-backfill --example insertion -- sample.jsonl "$mode" "$mode"
done
diff -qr merged/packed reference/packed
```

Each output directory must be new. The trial uses the end of a murolem crawl and the
start of every other timestamp unit. It checks all pairs per tile before deduplicating,
so keep input windows small. Inspect `audit.jsonl` for holds and source evidence.
The packed trial omits the single collection credit. Never publish these fixtures.
The reference replays repeats as well. All four pairs produced byte-identical packs
and manifests. Native playback matched in both directions and a millisecond before
each transition.

For the two reuse columns, a separate local experiment compared the same page and
segment number in the baseline and merged packs. Keep an identical segment by range.
For the second variant, also keep an identical header plus WebP keyframe and store the
new zstd payload as a second range. Reuse unchanged index chunks. Recompress changed
chunks at zstd level 19, write a new manifest and reopen every range. The concatenated
bytes and times matched the clean build at every level. This measures a possible
layout. The current publisher cannot splice interior edits this way.

### December handoff

Both incrementals together contained 110,576 images across 80,735 tiles. Of the 29,841
tiles present on both days, 791 had identical pixels. Every modification time matched
its incremental index. None was later than the filename's UTC time or regressed across
the December 8–10 indexes. The converter keeps snapshot hours 16970 and 16994. An
independent PNG decode matched every native pixel after replay through the weekly
reader. The December 11 snapshot overlaps the museum's own recording.

## What still needs measuring

The full pass should use the local source files and saved
publication index. The index locates old bytes but cannot reconstruct pruned segments alone.

1. Compare sparse edits to a single chronological rebuild of a complete region. Include a busy
   area, a quiet one and a segment boundary. Measure source reads, CPU, peak disk, new bytes
   and range counts. Include the cost of regenerating unavailable segments from local weeks.
   The current publisher needs new logic to reference unchanged ranges around an interior edit.
2. Use exact level-0 states for changed tiles and recompute affected ancestors and activity.
   Published mip keyframes can be lossy. Compare every level against a clean rebuild, including
   the restoration after an insert and seeks in reverse. Exercise restart and size limits.
3. Validate a separate candidate manifest, source credits and every referenced range before
   switching readers. Keep the previous manifest and its packs available for rollback.
