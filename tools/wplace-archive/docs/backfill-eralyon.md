# The Eralyon timelapse

For the canvas before the archive started watching Wplace, `wpa-backfill`
builds a second timelapse from [Wplace Daily Archives](https://wplace.eralyon.net), the
near-daily snapshots of the whole canvas that Hugi-R collects and publishes
([source](https://github.com/Hugi-R/wplace-daily-archives); also u/EralyonDotnet on Reddit).
It runs from August 2025 to mid-November 2026, one snapshot about every day.

The pixels are the art of Wplace's players; Hugi-R collected the snapshots and shared the
archive with this project over torrent for this timelapse. The timelapse credits the archive
and its maintainer wherever it is shown:

- Its manifest carries the credit in `source` (`wpa_codec::manifest::Provenance`): the
  archive's name and home page, its maintainer and their page, and a one-line note. The
  archive's own timelapse leaves `source` out.
- The player plays it before the live timelapse, as one timeline. While it is on screen, the
  map's corner reads "Snapshots from Wplace Daily Archives by Hugi-R", each name linking to
  its page, and the timeline tints its span.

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

Each week is installed together, manifest last, then uploaded, and the uploaded segments are
deleted but each page's last. So:

- **Memory** holds a few pages per encoder thread and the week's tile list, whatever the
  archive's size. `RAYON_NUM_THREADS` caps the threads.
- **Disk** holds each page's last segment (at most about twice its keyframe), the indexes,
  and while a week installs, a second copy of the pages it changed. That is the same bound
  as a shard's hot volume, and it doesn't grow with the number of weeks.
- **Resuming:** `.backfill.json` in the work directory names the last week installed, and
  is installed with that week. A run that stops part-way through a week starts that week
  again from the pages the week before left, then uploads anything installed but not sent.

## Running it

```sh
R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
  wpa-backfill /archive /work \
    --bucket wplace-timelapse \
    --endpoint https://<account id>.r2.cloudflarestorage.com \
    --prefix eralyon
```

- `/archive` holds the week folders (or the `.db` files themselves), read-only.
- `/work` is the converter's own timelapse directory; keep it between runs to resume.
- A `file:///some/dir` endpoint writes to `/some/dir/<bucket>/<prefix>/` instead, needing
  no keys.

It prints one line per week. The service image ships the binary, and the chart runs it as a
one-off Job when `backfill.enabled` is set (see `chart/values.yaml`).
