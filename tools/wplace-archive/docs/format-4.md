# Timelapse format 4: packs

Format 4 is how a timelapse is published to a bucket (R2, or a `file://` directory standing
in for one). The encoder's directories keep the layout of [format 3](format-3.md), a file per
page index and segment; packing happens when it uploads. The segments themselves are
format-3 segments, with every mip keyframe below the top level lossy where that is smaller, each published in
parts: its keyframe and events once, then the events each later upload adds (see
[Segments in parts](#segments-in-parts)).

A bucket of objects billed per write can't hold a file per segment: live changes touch nearly
every level-0 page between uploads, and sending each changed file as its own PUT cost about
100,000 writes per shard per upload. Format 4 puts a destination's bytes in immutable
*packs* of up to 32 MiB and keeps one small manifest that says where everything is, so an
upload costs a write per 32 MiB and one for the manifest, and a reader fetches byte ranges.

Readers reach the bucket through Cloudflare's CDN. A Range read into a pack it hasn't cached
waits while Cloudflare fills the pack from R2 up to that offset, at about 65 MB/s: a read
460 MB into a 500 MB pack took 7–8 s, one near the start 0.2 s, a cached one 0.03–0.6 s. At
32 MiB (`wpa_publish::MAX_PACK`) a cold read waits half a second at most.

## Destinations

A destination is one folder of the bucket with its own manifest and packs, holding one whole
timelapse, every level and its trends:

- The root, for the archive.
- A prefix such as `eralyon/`, for a timelapse published beside another.

### One archive from its shards

The archive splits the canvas into shards ([`wpa_pyramid::shard_of`]) only to spread the
downloading: each shard's archiver captures its tiles into its own store. `wpa-encoder`
encodes every shard's journal into that shard's own directory, pages at levels 0 to 6, the
shards at once and each on its own clock. Every page at level 6 or below belongs to exactly
one shard, so the shards share nothing. A shard's manifest's end is the latest capture it has
encoded, and a later encode never changes its levels above 0 at or before that end: a change
captured late lands there after the end.

One publish step then makes the archive, in the encoder's own directory:

- **One clock.** The archive's end is the earliest of the shards' ends, its start the latest
  of their starts, so the whole canvas shows one moment from the first frame to the last.
  Nothing after the end goes up at any level: a segment with later events goes up cut at the
  end (`wpa_codec::with_events_until`), and one that starts later waits for a later upload.
  Unwatched spans are every shard's, joined.
- **The levels above 6**, built from the shards' level-6 pages read from their directories up
  to the end, in the same order an unsharded encode replays changes in, so whatever order the
  shards encoded in, the archive at a given end is the same.
- **The trends**, each block the sum of the shards' blocks.

The upload then sends the one destination: the encoder's directory and every shard's pages.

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
{"pages": [{"x": 130, "y": 71, "segments": [[start_ms, end_ms, pack, offset, len, …], …]}, …]}
```

A page's segments come oldest first, as a format-3 `index.json` lists them, each with its
keyframe and last event times, then the location of each of its parts: three numbers per
part, so five numbers for a segment in one place. A page missing from its chunk, or a chunk
missing from the manifest, has no history.

Above level 0, a chunk leaves out each closed segment the next starts at the same time as.
A reader at a time plays the last segment starting at or before it, so playback never shows
one; leaving it out frees its bytes at the next merge. Level 0 names every segment.

### Segments in parts

A segment's parts, read in order and joined, are its bytes. The first part holds its header,
keyframe and first events frame; each later part holds one or more further zstd frames, each
an event count and that many more events, which play on from the events before them
(`wpa_codec`'s module docs). The encoder writes each segment as one frame; the uploader
publishes it whole once, then each upload that finds events added to it sends a frame of
those alone, as a part of its own. The keyframe, 30–99% of a segment's bytes and nearly all
of an open level-0 segment's, goes up once.

A part costs a reader a range, so a segment has at most 9 parts, its first and 8 frames
(`MAX_FRAMES` in `wpa_publish`). The upload that would add a ninth frame refills it instead:
the first part shrinks to the header and keyframe, where it is, and every event goes up again
as one frame. That resends at most the keyframe's bytes, since a segment fills once its
events weigh as much, and usually a few kilobytes. A merge writes the parts it copies back to
back as one range ([Compaction](#compaction)).

A **trend chunk** covers one period of one grain and lists its block files:

```json
{"files": {"<level>/<by>/<bx>.bin": [pack, offset, len], "<level>/<by>/<bx>.pixels.bin": …, …}}
```

Block files and the trend index keep their format-3 encoding (see `wpa_codec::trends`). A
block has a file per measure: `.bin` for changes, and from the day the encoder began counting
them, `.pixels.bin` for pixel changes and `.overpaints.bin` for overpaints.

The grains are `hour` (a UTC hour, keyed `2026-12-10T14`), `day`, `week`, `month` and `year`.
Hours hold changes only, only for the areas that changed in them, and only for the last 31
days: older hours are deleted, so they drop out of the manifest, and the days hold them. A
viewport's timeline reads the hours of the areas in view; further back, days. At the archive's
activity on 2026-12-11 (115,833 changes in 46,796 tiles, its day's change blocks 1.40 MB at
every level), an hour's blocks hold at most a row per tile-hour with changes, which is at most
one per change, so hours add at most about 4 MB a day (115,833 rows at level 0, about 2.5 times
that over all levels, 12 bytes a row), in the same packs as everything else: no more than one
more PUT an upload. Kept for 31 days that is at most about 130 MB, and 744 hours add about
35 KB to the manifest and 70 KB to the trend index.

Chunks are zstd-compressed JSON. Compressed, a chunk costs about 20 bytes per segment on
irregular times and offsets (a full level-0 chunk of 4,096 pages and 10,000 segments: 625 KB of
JSON, 208 KB compressed), and well under half that on the regular runs real packs hold. Each
part after a segment's first adds three numbers, about 10 bytes compressed, and only open
segments have more than one for long: merges join the rest. A binary encoding would save
perhaps a third more, at the price of a second format to version and debug; JSON stays
readable with `zstd -d | jq`, and every reader already has serde_json and a pure-Rust zstd
decoder.

## Pack order

Everything in a pack comes in one order:

1. Pages by level, then by the Morton index of the page. Morton order sorts by chunk first
   (a chunk is a power of two pages a side), so each chunk's pages are one run of the pack,
   and within it a square of neighbouring pages is at most a few runs. A page's segments
   follow each other by number, and the parts of a segment one upload writes into a pack
   (a whole copy, a frame, or parts a merge copied) lie together, in order.
2. After each chunk's pages, that chunk's new version, when it changed.
3. Trend files by path, each period's files followed by its chunk.
4. The trend index.

Every pack is in this order, and the packs one upload writes are its output cut into
consecutive runs, so any packs merge in one pass over each, front to back.

## Uploading

The uploader keeps a local copy of the destination's index in the encoder's own directory,
`.publish-<destination>/`: the manifest it last wrote, and a record per chunk and for the
trends holding the remote entries plus, for each file read from the directories, its size,
modification time and checksum as uploaded, and the end it was cut at if it was. For a
segment it also records what its copy holds: how many of the file's events, a checksum of
its keyframe time and those events, and the bytes of the copy's header and keyframe. It
knows where every segment is, the ones deleted locally once uploaded included, without
listing the bucket. Pages up to level 6 are read from their shard's directory, the rest from
its own.

An upload walks the chunks in pack order, and in each the pages the directories or the record
hold, up to the manifest's end. A file whose size, time and cut match its record isn't read.
A trend file whose checksum matches isn't sent, and one gone from the directory goes from the
destination. A segment file whose keyframe time and first events check as its copy's is that
segment with events added, the only way the encoder changes one: the upload sends a frame of
the events added up to the manifest's end, or nothing if there are none, whatever re-encoding
the file's keyframe went through. Any other segment goes up whole, its events up to the end.
Everything sent, and the new version of each chunk naming a change, goes into new packs in
pack order: a pack fills in memory and goes up in one PUT when the next thing wouldn't fit,
while the next fills, so two packs are in memory at most. Once every pack is up, the manifest
is written. A reader therefore never sees a manifest naming bytes that aren't there. An
upload with nothing new writes nothing.

An upload's bytes are then the history the archive gained since the last: new segments,
frames of events, and the chunks naming them. Three hourly uploads of the live archive, which
sent each changed segment again whole, sent about 15 GB while what the manifest names grew by
73 MB, or about 700 bytes for each of the 35,000 segments an upload changed. Sending frames,
an upload is that growth plus its changed chunks: tens of megabytes an hour, a few hundred a
6-hour publish.

A segment sent from levels 1 up to, not including, the pyramid's top goes up with its
keyframe re-encoded lossy where that is smaller, as the encoder re-encodes a closed one
(`wpa_codec::with_lossy_keyframe`); the directory keeps its lossless copy of each page's last
segment to append to, and its record keeps that copy's checksum. Level 0 stays a lossless
record, and the top level is one small page. The files are read, split into frames and
re-encoded in parallel, 32 at a time, and placed in pack order. Once uploaded, a segment
whose every event went up that isn't its page's last is deleted from its directory; one with
events after the end stays until they have gone up too.

A record written before segments went up in parts doesn't say what the copy holds. The
upload that meets one reads the file once: if its checksum is the record's, the copy is that
file as cut then, and the record learns it, sending nothing. A file changed since goes up
whole once, as does a copy of 8 frames with no header length recorded.

The records an upload changes are staged and marked with its upload number before the
manifest is written, and installed after. If the process dies between the two, the next
upload reads the remote manifest back: if it has the staged number, the records are installed;
otherwise they are dropped, and the retry numbers its packs from the same manifest, writing
over the packs no manifest named.

A directory without records for a destination that already has a manifest (a lost volume)
reads the manifest and its chunks back, then sends each of its own files once, since it can't
know which the bucket has. It matches what it reads back to the directory's segments by
keyframe time, the last of segments sharing one to the one named.

## Compaction

A destination holds as many packs as its bytes need: 60 GB is about 1,800, which costs a
reader nothing, since it fetches byte ranges. Each upload whose timelapse manifest changed
may merge earlier packs into the ones it writes, by three rules (`wpa_publish` `compact`):

- **Garbage.** A pack holding less than half its size live is merged, wherever it is, so the
  packs a manifest reads hold at most about twice their live bytes. Garbage is the chunks
  each upload replaces, the frames a refill replaces, segments sent again whole, and parts a
  merge copied.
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
packs need not be the newest. A segment's parts that follow each other in merged packs, and
the frame the upload adds after them, go into the new pack back to back as one part, so a
segment whose every part is in merged packs comes out in one range. A part in a pack not
merged stays where it is: copying it would read and send again what no merge asked for,
such as a keyframe beside a merged frame. The merged packs are retired: they stay in the
bucket while a manifest of the last two uploads names them, so a reader holding the previous
manifest keeps reading, and are deleted by the upload after, once its manifest is up. Deletes
are free on R2. A delete that fails never fails the upload: the pack stays listed in the
uploader's records and the next upload deletes it, whether or not it has anything new.

## Reading

A reader fetches `manifest.json`, then the chunks it needs, then segments, all by byte range.

**The player** (`wpa-player`) asks for the pages in view each frame. It fetches each chunk
once, then each page's segments; parts of segments asked for in the same frame that lie in
the same pack within 64 KiB of each other come in one Range request, and a segment decodes
once all its parts are in. A viewport of neighbouring pages costs the manifest, a request per
chunk in view, and a request per run of pages in pack order in each pack its segments' parts
are in: three for a 3×2 viewport inside one chunk whose segments are each in one place, and
one more for each upload whose frames they still hold apart, 8 at most. A pack missing on the
server means the manifest was replaced and its packs since deleted: the player fetches that
destination's manifest again, once.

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

## Rebuilding from a destination per shard

Before the archive was one destination, each shard uploaded its own, `shards/<k>/` (its
levels 0 to 6, manifest and trends), and a merge built the levels above and a root manifest
naming the shard count from those uploads. `rebuild = true` in the encoder's config
(`wpa_publish::Publisher::rebuild`) turns that into the archive once, on the encoder's next
start, before it encodes:

1. Each shard's level 0, the lossless record of every capture, is kept: its closed segments,
   which only its old destination holds, are read from there by byte range, its open ones
   from its directory. Every level above it is built again from level 0, one level-6 unit (one
   level-0 chunk) at a time, each installed with a note of how far the shard has got: the old
   mips counted a tile only from its first capture, often hours after the start, and the old
   merged levels fell out of step with the shards.
2. Each shard's trends are rolled up once more, which fills the hourly periods from the hourly
   counts its store keeps (a year of them).
3. The levels above 6, the manifest and the trends are built as every publish builds them.
4. The first upload numbers its packs past the old root manifest's number, so nothing it
   writes lands on an old object, and copies each closed level-0 segment from the old shard
   destinations into its packs. Its manifest replaces the old root manifest, which switches
   readers over at once; readers holding the old manifest still read the old packs.

A rebuild cut short carries on: after the last unit it finished, and an upload cut short is
retried from the same numbers. A rebuild that hasn't begun refuses to start when the root's
manifest names no shard count, as the one archive's never does: an encoder that lost its
directory, and with it the note that the rebuild finished, leaves the archive alone. Once done, it notes so in the encoder's directory
(`.rebuild.json`) and does nothing more. The old objects stay until someone deletes them:
everything under `shards/`, and the root packs numbered up to the old root manifest's number,
which the encoder prints.

## Requests

For an archive of about 1.4M local files whose 6-hourly uploads change about 106,000 files,
each about 700 bytes of new events:

| | Class A (writes, lists) | Class B (reads) |
| --- | --- | --- |
| Format 3, one upload | ~106,000 PUTs | 0 |
| Format 4, one upload | a PUT per 32 MiB sent, about 75 MB of frames plus the chunks naming them: under 10, then the manifest | 0 |
| Format 4, rewriting all of 60 GB live | about 1,800 more pack PUTs | one GET per merged pack |
| Format 4, a month of uploads every 6 hours | about 1,000 for the uploads, plus merges of about as many | a few hundred |
| The rebuild, once | a PUT per 32 MiB of the archive (about 2,000 for 65 GB), the manifest | each closed level-0 segment twice, by range: once to rebuild the levels above, once to copy it |

No upload lists the bucket or sends a pack in parts. Rewriting a whole destination never
happens in one upload: only packs mostly garbage, small, or over the limit (a budget at a
time) merge. R2 bills Class A operations at a few dollars per million, so the month's
uploads and merges cost cents.
The month's uploads and merges are estimates, not measurements: an upload's packs are its
frames and chunks, the chunks superseded by the next upload that changes them, so each
upload's bytes are copied a few times while its small packs climb the tiers.
