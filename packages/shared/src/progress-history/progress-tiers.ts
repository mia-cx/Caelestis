import { HOURLY_TILE_HISTORY_SECONDS, RAW_TILE_HISTORY_SECONDS } from '../history-retention.js'
import type { ProgressSample } from '../telemetry.js'
import { DAY_SECONDS, HOUR_SECONDS } from '../time.js'

/** One saved-progress read for a template: `/telemetry/progress/:templateId` over `[from, to)`. */
export type ReadProgress = (from: number, to: number) => Promise<readonly ProgressSample[]>

/**
 * The starts of the reads `readProgressTiers` makes over `[start, end)`, each ending at `end`: the
 * lifetime read first, then each finer tier it refines.
 */
export const progressTierStarts = (start: number, end: number): readonly number[] => [
  start,
  ...[
    // A day inside the hourly tier's retention, on its grid.
    Math.floor((end - HOURLY_TILE_HISTORY_SECONDS + DAY_SECONDS) / HOUR_SECONDS) * HOUR_SECONDS,
    // Inside the raw day by more than `end` can trail the server's clock.
    end - RAW_TILE_HISTORY_SECONDS + 10 * 60,
  ].filter((recentStart) => start < recentStart),
]

/**
 * A template's saved progress over `[start, end)`. A lifetime read can be daily. The server keeps
 * hourly measurements for a week and every measurement for a day, so short pace windows read those
 * finer tiers too. Those only refine the lifetime read, so one that fails leaves its span at the
 * coarser resolution; only a failed lifetime read fails the whole.
 */
export const readProgressTiers = async (
  read: ReadProgress,
  start: number,
  end: number,
): Promise<readonly ProgressSample[]> => {
  const [, ...recentStarts] = progressTierStarts(start, end)
  const [lifetime, ...recents] = await Promise.all([
    read(start, end),
    ...recentStarts.map((recentStart) =>
      read(recentStart, end).catch((error: unknown) => {
        console.warn('Finer progress history failed; using the coarser tier.', error)
        return []
      }),
    ),
  ])
  const samples = new Map(lifetime.map((sample) => [sample.at, sample]))
  for (const recent of recents) {
    let covered = false
    for (const sample of recent) {
      if (sample.correct !== null) covered = true
      // Only the leading unknowns lack the state carried by the lifetime read.
      if (covered) samples.set(sample.at, sample)
    }
  }
  return [...samples.values()].sort((a, b) => a.at - b.at)
}
