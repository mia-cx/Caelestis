# The Eralyon timelapse

For the canvas before the archive started watching Wplace, `wpa-backfill`
builds a second timelapse from [Wplace Daily Archives](https://wplace.eralyon.net), the
near-daily snapshots of the whole canvas that Hugi-R collects and publishes
([source](https://github.com/Hugi-R/wplace-daily-archives); also u/EralyonDotnet on Reddit).
The weekly files run from August 2025 through December 8, 2026. Hugi-R's
[incrementals](https://huggingface.co/buckets/Hugi-R/wplace-archives/tree/incremental)
for December 9 and 10 add two more daily snapshots before the museum's own recording starts.

The pixels are the art of Wplace's players; Hugi-R collected the snapshots and shared the
weekly files with this project over torrent for this timelapse. The timelapse credits the archive
and its maintainer wherever it is shown:

- Its manifest carries the credit in `source` (`wpa_codec::manifest::Provenance`): the
  archive's name and home page, its maintainer and their page, and a one-line note. The
  archive's own timelapse leaves `source` out.
- The player plays it before the live timelapse, as one timeline. While it is on screen, the
  map's corner credits the historical snapshots by linking to the archive and its maintainer.
  The timeline tints the span they cover.

## Where it lives

It is published beside the live timelapse, in the same bucket under `eralyon/`, so the web
player reads it at `https://cdn.caelest.is/eralyon/`. The web player lists both sources, oldest
first (`apps/timelapse/src/routes/+page.svelte`); a source with no manifest yet is left out,
so the player works before the backfill is published. The desktop player takes them the
same way: `wpa-player <eralyon dir> <live dir>`.

## What the converter does

Eralyon keeps one SQLite file per week, `w<NN>_<hours>/w<NN>_<hours>.db`; its format is in
`bins/backfill/src/eralyon.rs`. `wpa-backfill` reads the weeks oldest first, takes each
tile at Wplace's own zoom (11) and ignores Eralyon's downsamples, rebuilds the tile at every
snapshot, and pushes those states into the encoder's pyramid at the snapshot hour. A
snapshot equal to the one before adds no event. Levels 1–11 are built from level 0 as for
the live timelapse, unsharded. A tile missing from a week keeps its last state.

The converter installs one 128×128-tile region at a time through level 6. It then builds
levels 7–11 from that week's lossless level-6 changes, commits the manifest and uploads
the whole week. The public timeline only advances once the week is complete.

- **Memory** holds a few pages per encoder thread and the week's tile list, whatever the
  archive's size. `RAYON_NUM_THREADS` caps the threads.
- **Disk** holds each page's latest segment, the indexes, and any segments closed since
  the last upload. Only the current region needs temporary copies of changed pages.
  After the regions finish, the upper levels use their own batch. The uploader removes
  older segments after each successful upload.
- **Uploads** reuse earlier packs in place. The saved index in `/work/.publish-*`
  locates the bytes of older snapshots, so the backfill never downloads packs.
  Superseded bytes stay in R2 until the whole pack falls out of use. Keep the
  index with the work directory. A fresh run checks the remote manifest before
  encoding its first week and again before publishing it. If the destination
  already has a manifest, restore the original work directory. Recovery may
  also check the remote manifest after an interrupted manifest upload.
- **Resuming** uses `.backfill.json` in the work directory. Each region commits its
  progress and activity counts with its pages. If the run stops, restart the same binary
  with the same weekly inputs. It skips completed regions and retries the interrupted
  one. While a week is pending, the local pages span two weeks. Only the backfill
  process may publish or prune them, once the upper levels and manifest have committed.
  At startup the converter finishes pending writes, then removes abandoned
  `*.encode-tmp` files under the work directory lock. A retry verifies the BLAKE3
  hash of completed regions by reading their compressed tiles without decoding
  them. A repaired tile in an unfinished region can be retried. If a completed
  region changed, restore the original week. Finish any partial week created
  before hashes were recorded with the binary that started it.

## Running it

```sh
R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
  wpa-backfill /archive /work \
    --bucket wplace-timelapse \
    --endpoint https://<account id>.r2.cloudflarestorage.com \
    --prefix eralyon
```

- `/archive` holds the week folders (or the `.db` files themselves), read-only.
  Download to a temporary name outside the scanned folders and rename to the
  final path once complete. SQLite assumes files stay unchanged while open.
- `/work` is the converter's own timelapse directory; keep it between runs to resume.
- A `file:///some/dir` endpoint writes to `/some/dir/<bucket>/<prefix>/` instead, needing
  no keys.

It prints one line per week. The service image ships the binary, and the chart runs it as a
one-off Job when `backfill.enabled` is set (see `chart/values.yaml`).
