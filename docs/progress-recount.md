# Historical progress accounting

The progress chart previously reconstructed old completion counts from today's total minus
reported correct placements. Those reports include repaints and omit unreported work. As today's
total changed, the reconstructed past moved too. Archive snapshots did not cause that drift.

Progress now comes from observations of the canvas, classified against a specific artwork version.
The backend stores correct, mismatched and blank counts by version, tile coordinate and canvas hash.
It compares each observation when it arrives and keeps the counts, not the canvas image.
Paint reports still supply placement pace and painter credits. They never set historical completion.

Folded tile history retains a representative observation within each bucket, not its exact capture time.
The chart dates those measurements at the bucket end. Missing measurements leave coverage unknown.
Archived progress remains tied to its own snapshot times. Both sources compare with the selected
artwork version, so changing artwork can deliberately change the comparison basis.

Backfill from Wplace Museum ends strictly before the first retained native observation for the version's tiles.
For folded history, the first bucket's start is the cutoff because its exact capture time is unknown.
Preview, running imports, and archive reads use this boundary. Previously imported overlaps remain
stored but are excluded from charts and playback. Native gaps are never filled by later archive snapshots.

## Recounts

The server recounts by itself. A progress read counts every observation that has no counts for the
artwork version it is compared with, and keeps what it found. It looks in this order:

1. **The canvas image an older server stored.** Servers stored one for each observation until
   [#1315](https://github.com/mia-cx/Caelestis/issues/1315). Those images stay and are never deleted.
2. **Wplace Museum's archive** (`src/telemetry/museum-recount.ts`), for season 0:
   - Since 10 December 2026 the museum has recorded every change, so the count comes from the tile at
     the end of the time the observation was saved under: the second for recent history, then the
     hour, 6 hours or day it folds to.
   - Before that there is about one snapshot a day. A count is used only when the snapshots either
     side of the observation, and any within its hour or day, give the same one. Otherwise it stays
     unknown, since it could be a day off.
   - Times the museum wasn't recording, or hasn't published yet, stay unknown. One read spends at
     most 4 seconds on the archive, and later reads carry on with the rest.

A recount never replaces a known count, and nothing deletes one, so counts survive the folding of
older history. An observation neither source can answer for leaves a gap in the chart. In another
season that is every observation without counts or a stored image.

Replacing artwork creates a new comparison basis. The server reads the canvas under the new artwork
from Wplace right away, so its progress starts with the replacement. Counts of different versions
are never substituted for each other.
