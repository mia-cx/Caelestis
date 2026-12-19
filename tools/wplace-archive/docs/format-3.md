# Timelapse format 3 and captures

Format 3 stores each segment's keyframe as a WebP image (lossless at level 0, lossy on the
mips once the segment closes, where that is smaller) and its events, at every level, as zstd-compressed deltas. The
archiver keeps captured tiles as the PNGs Wplace serves, and deletes them once encoded.

Format 2 stays readable only to tell readers to re-encode: the encoder refuses to append to a
format 2 directory, as it does for a palette change.

Format 3 is the timelapse directory the encoder writes, a file per page index and segment.
A bucket holds the same segments packed, as [format 4](format-4.md).

## Segment

A segment file is:

1. `WPTS`, the version byte `3`, and the sample size in bytes (1 at level 0, 4 above).
2. The keyframe length as a little-endian `u32`, then the keyframe: a WebP image of the
   page's `PAGE × PAGE` samples at the segment's start.
   - Level 0 is lossless and stores real colours: palette index `i` is
     `manifest.palette[i]`, and index 0 (transparent) is `[0, 0, 0, 0]`. Decoding maps each
     pixel back to its index, and a colour outside the palette is an error.
   - Levels above 0 store RGBA samples (premultiplied, linear, sRGB-encoded bytes). A page's
     last segment, which the encoder resumes and appends to, keeps its keyframe lossless in
     the encoder's directory so it reads back byte for byte. Once a later segment follows it,
     the encoder re-encodes its keyframe lossy, alpha lossless, unless lossy coding would
     store it in more bytes, as it does a sparse page (one painted sample: 98 bytes lossless,
     2,040 lossy); then the lossless keyframe stays. The choice depends only on the keyframe,
     so the same segment always comes out the same. The uploader publishes the last segment
     with its keyframe re-encoded the same way ([format 4](format-4.md)), so readers fetch
     the smaller of the two for every mip keyframe: with days of history, nearly every page
     is in its last segment. Mips are area averages of level 0, which stays exact, so they
     can always be rebuilt from it.
   - Decoding a lossy keyframe clamps each colour channel to what its alpha covers, so lossy
     noise never puts colour on transparent canvas.
   - Events are written against the exact states, so they stay sparse. On a lossy keyframe a
     sample reads back near its value until an event rewrites it exactly; error never
     accumulates.
   - The top level a directory is encoded to stays lossless throughout: a shard's level 6,
     which the publisher reads back to build the levels above, and the pyramid's top.
   - In the museum's own recording, a mip counts each tile from the start of the opening
     scan. Level 0 records the actual capture time, and readers draw its first keyframe
     from the start to match the mips. In historical collections (`source` present), each
     page stays transparent until its first snapshot at every level. A live run places nothing above
     level 0 at or before the end the last run reached, so a change captured late lands there
     just after that end, and those levels up to a directory's end never change again.
   - A page above level 0 takes one state per time: every change its children made at that
     time is reduced in first. Readers seek by time, so a state between two changes at one
     time could never be shown. Level 0 records every capture as it came.
3. A zstd frame holding the start time, the event count, then the events, encoded as in
   format 2: an event is its time since the previous one, its run count, then per run the
   samples skipped since the previous run, the run length in samples, and that many samples.
   Numbers are LEB128 varints and times Unix milliseconds.
4. Any number of further zstd frames, each holding an event count and that many more events,
   encoded the same way; the first event of each counts its time from the last event before
   it. The encoder writes one frame. A segment published in parts ([format 4](format-4.md))
   gains a frame per upload that adds events to it, and reads as if one frame held them all.

**Writers** encode keyframes with libwebp, lossless, method 2, which measured 82–83% of the
PNG's size at 11–58 ms per 1000×1000 image. Mip keyframes are re-encoded lossy at quality
85, method 2: about a third of lossless on the busiest level 1–4 pages of the live archive,
in 56 ms a keyframe plus 13 ms to decode the lossless one (method 4 took 95 ms for 34%
rather than 35%). Quality barely moves how close a mip comes back, since lossy WebP halves
colour resolution. Writers compress
the events with C zstd at a level the encoder can afford. **Readers** decode the keyframe with `image-webp` and the events
with `ruzstd`, both pure Rust, so the player decodes the same way natively and in wasm.

**Cutting segments:** a segment is full once its events, compressed, weigh as much as its
keyframe as written (lossless). That bounds a seek to about twice the keyframe's bytes, and one keyframe
decode, whatever the page's activity. A writer may measure the compressed size only when the
raw events first outgrow the stored keyframe and then at doubling raw sizes, rather than
compressing on every push.

Nothing else in the directory changes: `manifest.json` (with `format: 3`), `index.json` and
the segment paths keep their format 2 layout.

## Captures

The archiver stores each tile it fetches exactly as Wplace serves it, a PNG, named by its
blake3 hash. A capture lives only until the next encode (see below), so converting it to a
smaller format would cost CPU for no lasting saving.

## Publish cycle

Level 0 is a lossless record of every change, so the timelapse is the archive: captures are
not kept once encoded.

1. Every `encode_every` (5 minutes) `wpa-encoder` encodes each shard's journal since its last
   encode, at most `max_revisions` lines of it, into the shard's timelapse directory, the
   shards at once, reading each store without its lock. A store with more left encodes again
   at once. The shard's manifest's end is the latest capture encoded.
2. Every minute each archiver reads its shard's manifest's `journal_offset` and, once it has moved,
   deletes each capture that no journal line from that offset on names. The deletion runs
   inside the archiver's store, under the lock its writes take, so a capture can't reuse an
   object the prune is deleting. It also drops the journal lines the activity counts have
   consumed too (`wpa_store::journal` describes the layout); the offset is logical, so the
   next encode resumes on the shortened journal.
3. Every `every` (6 hours) the encoder publishes the archive up to the earliest shard's end:
   it builds the levels above 6 and the archive's manifest and trends in its own directory,
   uploads what changed to R2 (or the configured `file://` directory) as packs
   ([format 4](format-4.md)): a new segment whole, and of a segment uploaded before, only the
   events added since. It then deletes each segment its upload records show uploaded with
   every event, as it is now, except every page's last segment, which the next encode
   resumes. A publish that fails is tried again `encode_every` later, then after twice as
   long each further time, never more than `every`, while encodes go on; the wait counts from
   when the failed publish ended. The encoder's directory records when the next publish is due
   and how many have failed since the last success (`.publish-due`), so a restarted encoder
   keeps both the schedule and a failed publish's wait.

The hot volume holds minutes of captures, an hour or two of journal, the last 393 days of
hourly activity counts, and each page's last segment. Learned state and the timelapse's
indexes, manifest and trends stay on it too.
