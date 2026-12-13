# Timelapse format 4: packs

Format 4 is how a timelapse is published to a bucket (R2, or a `file://` directory standing
in for one). The encoder's own timelapse directory keeps the layout of
[format 3](format-3.md), a file per page index and segment; packing happens when it uploads.
The segments themselves are format-3 segments, with every mip keyframe below the
destination's top level lossy (see [Uploading](#uploading)).

A bucket of objects billed per write can't hold a file per segment: live changes touch nearly
every page of a shard between uploads, and sending each changed file as its own PUT cost about
100,000 writes per shard per upload. Format 4 puts a destination's bytes in immutable
*packs* of up to 32 MiB and keeps one small manifest that says where everything is, so an
upload costs a write per 32 MiB and one for the manifest, and a reader fetches byte ranges.

Readers reach the bucket through Cloudflare's CDN. A Range read into a pack it hasn't cached
waits while Cloudflare fills the pack from R2 up to that offset, at about 65 MB/s: a read
460 MB into a 500 MB pack took 7–8 s, one near the start 0.2 s, a cached one 0.03–0.6 s. At
32 MiB (`wpa_publish::MAX_PACK`) a cold read waits half a second at most.

## Destinations

A destination is one folder of the bucket with its own manifest and packs:

- `shards/<k>/` for shard `k` of a sharded archive: its pages at levels 0 to 6, its trends,
  and its manifest. The encoder uploads it.
- The root, for the merge: the pages above level 6, the root trends, and the root manifest,
  which names the shard count.
- A prefix such as `eralyon/`, for a timelapse published beside another; unsharded, it holds
  every level itself.

Each destination holds:

- `manifest.json`, the **manifest**.
- `packs/<n>.pack`, the **packs**, each at most 33,554,432 bytes (32 MiB). A pack is written once and
  never changed: an upload adds new ones. Packs and manifests share one sequence of numbers:
  an upload numbers its packs on from the last manifest's `upload`, and its manifest takes the
  last pack's number. A pack number a manifest has named never names other bytes, so the CDN
  can cache a pack for good.

## Manifest

The manifest is the timelapse's manifest (palette, times, tile bounds, activity, unwatched
spans; see `wpa_codec::manifest`) with `format: 4`, and beside those fields:

- `upload`: the manifest's number, greater than the last manifest's and no less than any pack
  it names. An upload that writes no pack takes the next number.
- `shards`: on the root of a sharded archive, the shard count. A page at level 6 or below is
  then in destination `shards/<k>/`, where `k` is the shard owning it
  (`wpa_pyramid::shard_of_page`): the level-6 page's Morton index, divided into `shards` equal
  runs.
- `packs`: the packs this manifest reads, each `{pack, size, live}`, where `live` counts the
  bytes this manifest still names. The rest of the pack is garbage, copies later packs
  superseded.
- `retired`: packs earlier manifests read and this one doesn't, each with the upload that
  retired it. They stay in the bucket for readers still holding an older manifest.
- `chunks`: each index chunk's location, by key `<level>/<y>/<x>`.
- `trends`: each trend period's chunk location, by `<grain>/<period>`.
- `trend_index`: the location of `trends/index.json`.

A **location** is `[pack, offset, len]`: `len` bytes from byte `offset` of `packs/<pack>.pack`.

The manifest grows with the chunks and trend periods, not the pages: a whole canvas has about
1,400 chunks, a year of trends about 430 periods. It stays tens of kilobytes.

## Chunks

An **index chunk** covers 64×64 pages of one level: chunk `(x, y)` of level `n` holds pages
`(64x … 64x + 63, 64y … 64y + 63)`. Levels with fewer than 64 pages a side are one chunk. At
level 0 a chunk is exactly a shard's unit, so shards never share a chunk below level 6.

A chunk lists each page in it with history, in pack order:

```json
{"pages": [{"x": 130, "y": 71, "segments": [[start_ms, end_ms, pack, offset, len], …]}, …]}
```

A page's segments come oldest first, as a format-3 `index.json` lists them, each with its
location. A page missing from its chunk, or a chunk missing from the manifest, has no history.

A **trend chunk** covers one period of one grain and lists its block files:

```json
{"files": {"<level>/<by>/<bx>.bin": [pack, offset, len], "<level>/<by>/<bx>.pixels.bin": …, …}}
```

Block files and the trend index keep their format-3 encoding (see `wpa_codec::trends`). A
block has a file per measure: `.bin` for changes, and from the day the encoder began counting
them, `.pixels.bin` for pixel changes and `.overpaints.bin` for overpaints.

Chunks are zstd-compressed JSON. Compressed, a chunk costs about 20 bytes per segment on
irregular times and offsets (a full level-0 chunk of 4,096 pages and 10,000 segments: 625 KB of
JSON, 208 KB compressed), and well under half that on the regular runs real packs hold. A
binary encoding would save perhaps a third more, at the price of a second format to version
and debug; JSON stays readable with `zstd -d | jq`, and every reader already has serde_json
and a pure-Rust zstd decoder.

## Pack order

Everything in a pack comes in one order:

1. Pages by level, then by the Morton index of the page. Morton order sorts by chunk first
   (a chunk is a power of two pages a side), so each chunk's pages are one run of the pack,
   and within it a square of neighbouring pages is at most a few runs. A page's segments
   follow each other by number.
2. After each chunk's pages, that chunk's new version, when it changed.
3. Trend files by path, each period's files followed by its chunk.
4. The trend index.

Every pack is in this order, and the packs one upload writes are its output cut into
consecutive runs, so any packs merge in one pass over each, front to back.

## Uploading

The uploader keeps a local copy of the destination's index in the timelapse directory,
`.publish-<destination>/`: the manifest it last wrote, and a record per chunk and for the
trends holding the remote entries plus, for each file read from the directory, its size,
modification time and checksum as uploaded. It knows where every segment is, the ones deleted
locally once uploaded included, without listing the bucket.

An upload walks the chunks in pack order, and in each the pages the directory or the record
holds. A file whose size and time match its record isn't read; one whose checksum matches
isn't sent. Everything that changed, and the new version of each chunk naming a change, goes
into new packs in pack order: a pack fills in memory and goes up in one PUT when the next
thing wouldn't fit, while the next fills, so two packs are in memory at most. Once every pack
is up, the manifest is written. A reader therefore never sees a manifest naming bytes that
aren't there. An upload with nothing new writes nothing.

A segment sent from levels 1 up to, not including, the destination's top level (6 for a
shard, the pyramid's top otherwise) goes up with its keyframe re-encoded lossy, as the
encoder re-encodes a closed one (`wpa_codec::with_lossy_keyframe`); the directory keeps its
lossless copy of each page's last segment to append to, and its record keeps that copy's
checksum. Level 0 stays a lossless record, and the top level stays lossless for `wpa-merge`,
which reads a shard's top pages back from the bucket. The files are read and re-encoded in
parallel, 32 at a time, and placed in pack order.

The records an upload changes are staged and marked with its upload number before the
manifest is written, and installed after. If the process dies between the two, the next
upload reads the remote manifest back: if it has the staged number, the records are installed;
otherwise they are dropped, and the retry numbers its packs from the same manifest, writing
over the packs no manifest named.

A directory without records for a destination that already has a manifest (a migrated
bucket, a lost volume) reads the manifest and its chunks back, then sends each of its own
files once, since it can't know which the bucket has.

## Compaction

A destination holds as many packs as its bytes need: 60 GB is about 1,800, which costs a
reader nothing, since it fetches byte ranges. Each upload whose timelapse manifest changed
may merge earlier packs into the ones it writes, by three rules (`wpa_publish` `compact`):

- **Garbage.** A pack holding less than half its size live is merged, wherever it is, so the
  packs a manifest reads hold at most about twice their live bytes. Most garbage is the open
  segments each upload sends again.
- **Over the limit.** A pack larger than the limit, as written while the limit was 500 MB, is
  merged, and so rewritten into packs within it: oldest first, up to 4 GB of them an upload
  (always at least one). Encodes and uploads take turns, so rewriting a whole 60 GB shard at
  once would stall encoding for tens of minutes while captures pile up; at 4 GB a time it
  converts in 15 uploads.
- **Small packs.** Every upload ends in a pack smaller than the rest. Among the packs with
  less than half the limit live, going from the newest back, one holding fewer live bytes
  than all of those newer than it merges with them. Each small pack kept then holds at least
  as much as the small packs after it, so they stay few, and a merge that fills a pack takes
  it out of the tiers.

Merging reads each merged pack once, front to back, in one whole-object GET, skipping the
garbage, and copies its live bytes into the new packs in pack order. The upload copies what
its index names in each merged pack, which is the newest copy of everything, so the merged
packs need not be the newest. They are retired: they stay in the bucket while a manifest of
the last two uploads names them, so a reader holding the previous manifest keeps reading, and
are deleted by the upload after. Deletes are free on R2.

## Reading

A reader fetches `manifest.json`, then the chunks it needs, then segments, all by byte range.
On the root of a sharded archive it fetches `shards/<k>/manifest.json` for the shards whose
pages it needs below level 7.

**The player** (`wpa-player`) asks for the pages in view each frame. It fetches each chunk
once, then each page's segments; segments asked for in the same frame that lie in the same
pack within 64 KiB of each other come in one Range request. A viewport of neighbouring pages
in one pack costs the manifest, a request per chunk in view, and a request per run of pages in
pack order: three for a 3×2 viewport inside one chunk. A pack missing on the server means the
manifest was replaced and its packs since deleted: the player fetches that destination's
manifest again, once.

It keeps up to 32 requests in flight, so a few slow cold reads never hold up a whole view.
Each frame it ranks what it wants: the finer level in view from the centre out, then the
coarser level it blends towards, then the segments the playhead enters next within a lead of
two seconds of viewing plus the measured fetch time at the current speed (paused, the
segments either side of the playhead). Only the finer level is drawn now: the rest starts
once all of it has, into at most half the slots. Queued fetches no longer wanted, for a page
panned out of view, a level zoomed past or a lead the speed no longer needs, are dropped
unstarted, and levels above the view stand in only with what is already loaded.

On the web, segments decode in module workers running the same wasm (WebP and zstd), and
the page's thread only parses the events, 8 MiB of segments a frame at most, and writes
pages to the GPU, 4 MiB of whole pages a frame at most, so pages landing together spread over
frames. Natively they decode on the loader's threads.

The player still plays a format-3 directory, a file per request, for local development.

**The merge** (`wpa-merge`) reads each shard's manifest (the shard count comes from its
config), then only the level-6 chunk if it moved, the level-6 segments whose locations
changed, and the trend chunks and files whose locations changed. A location changes when a
shard sends a file again or a compaction moves it; a moved segment is replayed from where the
last merge stopped in it. It uploads the root as any destination.

## Migrating from format 3

`wpa-migrate` moves a format-3 bucket over (`wpa_publish::Migration`): every shard's
destination and the root with `--shards`, or the timelapse under `--prefix`. The format-3
objects are the only copy of closed segments, so it reads every one of them. It lists the
bucket once and keeps the listing, writes each destination in pack order as packs of at most
32 MiB (`--pack-size` in MiB makes them smaller, never larger), cut between pages,
reads each pack back and checks every byte against what it read, and keeps its progress in
its state directory: the packs done, the chunks they complete, and the pages of the chunk the
last one ends in. A run that stops resumes after the last pack it finished. A destination's manifest goes up once all its packs are, shards before
the root, so readers see format 3 until then. `--delete-format-3` deletes the format-3 objects
once every destination is migrated; without it they stay.

After migrating, the encoder and the merge take their destinations over: their first upload
reads the destination's index back and sends their local files once.

## Requests

For a shard of about 1.4M local files whose 6-hourly uploads change about 106,000 files
(5 GB):

| | Class A (writes, lists) | Class B (reads) |
| --- | --- | --- |
| Format 3, one upload | ~106,000 PUTs | 0 |
| Format 4, one upload | 151: 150 packs (149 full, the rest), the manifest | 0 |
| Format 4, rewriting all of 60 GB live | about 1,800 more pack PUTs | one GET per merged pack |
| Format 4, a month of uploads every 6 hours | about 18,000 for the uploads, plus merges: about 36,000 | a few thousand |
| Merge, one run (format 3) | listings of the level-6 pages and every shard file, and a PUT per changed root file | every changed file |
| Merge, one run (format 4) | a PUT per pack (one for a run's few changes), the manifest | a manifest per shard, then the chunks and files that moved |

No upload lists the bucket or sends a pack in parts. Rewriting a whole destination never
happens in one upload: only packs mostly garbage, small, or over the limit (a budget at a
time) merge. R2 bills Class A operations at a few dollars per million, so the month's
uploads and merges cost cents per shard.
The month's merges are an estimate, not a measurement: each upload's packs are mostly the open
segments the next upload supersedes, so their closed segments are copied about once more, and
small packs a few times while they climb the tiers, about as many bytes again as the uploads
send.
