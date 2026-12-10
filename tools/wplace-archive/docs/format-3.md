# Timelapse format 3 and WebP captures

Format 3 stores each segment's keyframe as a WebP image (lossless at level 0, lossy on the
mips once the segment closes) and its events, at every level, as zstd-compressed deltas. The
archiver stores captured tiles as lossless WebP too, and after each publish it packs a cycle's
captures onto long-term storage and frees its hot volume.

Format 2 stays readable only to tell readers to re-encode: the encoder refuses to append to a
format 2 directory, as it does for a palette change.

## Segment

A segment file is:

1. `WPTS`, the version byte `3`, and the sample size in bytes (1 at level 0, 4 above).
2. The keyframe length as a little-endian `u32`, then the keyframe: a WebP image of the
   page's `PAGE × PAGE` samples at the segment's start.
   - Level 0 is lossless and stores real colours: palette index `i` is
     `manifest.palette[i]`, and index 0 (transparent) is `[0, 0, 0, 0]`. Decoding maps each
     pixel back to its index, and a colour outside the palette is an error.
   - Levels above 0 store RGBA samples (premultiplied, linear, sRGB-encoded bytes). A page's
     last segment, which the encoder resumes and appends to, keeps its keyframe lossless so
     it reads back byte for byte. Once a later segment follows it, the encoder re-encodes its
     keyframe lossy, alpha lossless. Mips are area averages of level 0, which stays exact, so
     they can always be rebuilt from it.
   - Decoding a lossy keyframe clamps each colour channel to what its alpha covers, so lossy
     noise never puts colour on transparent canvas.
   - Events are written against the exact states, so they stay sparse. On a lossy keyframe a
     sample reads back near its value until an event rewrites it exactly; error never
     accumulates.
   - A pyramid's top level stays lossless throughout: `wpa-merge` reads a shard's top pages
     back as its inputs.
3. A zstd frame holding the start time, the event count, then the events, encoded as in
   format 2: an event is its time since the previous one, its run count, then per run the
   samples skipped since the previous run, the run length in samples, and that many samples.
   Numbers are LEB128 varints and times Unix milliseconds.

**Writers** encode keyframes with libwebp, lossless, method 2, which measured 82–83% of the
PNG's size at 11–58 ms per 1000×1000 image. Closed mip keyframes are re-encoded lossy at
quality 85, method 4: a quarter to a third of lossless at levels 2–3 on busy Paris pages,
which made closed mip segments 23% smaller (12% at level 1, about 30% above). Quality barely
moves how close a mip comes back, since lossy WebP halves colour resolution. Writers compress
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

The archiver converts each tile it fetches to lossless WebP (method 2) before storing it.
The object keeps the name it has today, the blake3 hash of the fetched PNG, so unchanged
bodies are still recognised without converting them, and the journal is unchanged. The
encoder reads an object as WebP or PNG by its magic bytes, so stores written before this
still encode.

## Publish cycle

`publish.every` is 6 hours. Each publish:

1. Encodes the journal since the last publish into the timelapse directory.
2. Uploads what changed to R2 (or the configured `file://` directory).
3. Packs the captures the encode consumed into one `.tar` on long-term storage
   (`publish.pack`, a directory on the HDD pool): `<shard or "all">/<first seen_ms>-<last
   seen_ms>.tar` holding `revisions.jsonl` (exactly the journal lines packed) and one
   `objects/<hash>.webp` per distinct object they name. The pack is written through a temp
   file, synced and renamed before anything is deleted, and the store keeps the journal
   offset it has packed up to.
4. Frees the hot volume: deletes each packed object that no journal line after the packed
   offset names, and deletes each timelapse segment the upload record shows uploaded with its
   current checksum, except every page's last segment, which the next encode resumes. The
   object deletion runs inside the archiver's store, under the lock its writes take, so a
   capture can't reuse an object the prune is deleting.

The journal, learned state, activity counts and the timelapse's indexes and manifest stay on
the hot volume.
