# Historical progress accounting

The progress chart previously reconstructed old completion counts from today's total minus
reported correct placements. Those reports include repaints and omit unreported work. As today's
total changed, the reconstructed past moved too. Archive snapshots did not cause that drift.

Progress now comes from saved canvas observations, classified against a specific artwork version.
The backend stores correct, mismatched and blank counts by version, tile coordinate and canvas hash.
Paint reports still supply placement pace and painter credits. They never set historical completion.

Folded tile history retains a representative image within each bucket, not its exact capture time.
The chart dates those measurements at the bucket end. Missing measurements leave coverage unknown.
Archived progress remains tied to its own snapshot times. Both sources compare with the selected
artwork version, so changing artwork can deliberately change the comparison basis.

Backfill from Wplace Museum ends strictly before the first retained native observation for the version's tiles.
For folded history, the first bucket's start is the cutoff because its exact capture time is unknown.
Preview, running imports, and archive reads use this boundary. Previously imported overlaps remain
stored but are excluded from charts and playback. Native gaps are never filled by later archive snapshots.

## Recount saved history

Build the shared decoder and generate a local repair plan for one published world template:

```sh
pnpm --filter @caelestis/shared build
node scripts/recount-progress.mjs \
  --site https://caelestis.mia.cx \
  --template 01a039fd-d400-77a3-ae3b-26e87596e81b \
  --output .scratch/progress-recount/box
```

The script reads every retained tile-history tier, downloads each distinct image, verifies its
SHA-256, and counts its pixels against the saved artwork chunk. It caches images locally and writes
`recount.json` and `recount.sql`. A failed download or invalid image stops plan generation.

Review those files before applying the SQL. The backend migration creating
`template_tile_measurements` must already be applied. Each statement checks the saved version's
chunk hash and can be run repeatedly. It changes only derived measurements; source images, live
status, placement counters, archive samples and painter credits remain intact.
Hashes that lost their final history or canvas reference after plan generation are skipped.

Deploying the chart without recounting legacy observations leaves gaps until their measurements
exist. New tile ingests record measurements automatically. The recount does not trigger a GIF build.

Replacing artwork creates a new comparison basis. Run the same recount command after a replacement
to classify retained images against that new version. Until then, older native counts remain unknown;
measurements from different artwork versions are never substituted. Automatic historical recounts
on artwork installation are outside this hotfix.

Where the server has no stored image for a season 0 observation, a progress read counts that tile from
Wplace Museum's archive (`src/telemetry/museum-recount.ts`) and keeps the count. It never replaces a
known count, and stored images come first.

- Since 10 December 2026 the museum has recorded every change, so the count comes from the tile at
  the end of the time the observation was saved under: the second for recent history, then the hour,
  6 hours or day it folds to.
- Before that there is about one snapshot a day. A count is used only when the snapshots either side
  of the observation, and any within its hour or day, give the same one. Otherwise it stays unknown, since it could be a day off.
- Times the museum wasn't recording, or hasn't published yet, stay unknown. One read spends at most
  4 seconds on the archive, and later reads carry on with the rest.

Blob garbage collection also removes measurements for reclaimed hashes once no retained history or
current canvas references them. Current and retained measurements survive folding and GC.
