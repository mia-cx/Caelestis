import type { ArchiveHistory, ArchiveProgressSample, BackfillBasis } from '../backfill.js'
import { inProgressWindow, type ProgressWindow } from '../manifest.js'
import { DAY_SECONDS } from '../time.js'
import { observedProgressIntervals, revisionKey } from './progress-history.js'

/** What combining reads from one template's imported history. */
export interface ArchiveProgress {
  readonly basis: Pick<BackfillBasis, 'versionId' | 'total'> | null
  readonly samples: ArchiveHistory['samples']
}

/** Sum only complete observations for the entire selected scope, preserving explicit gaps. */
export const combineArchiveSamples = (
  histories: readonly ArchiveProgress[],
  windows: readonly (ProgressWindow | undefined)[] = [],
): readonly ArchiveProgressSample[] => {
  if (
    histories.length === 0 ||
    (windows.length === 0 && histories.some((history) => history.basis === null))
  )
    return []
  const times = new Map<number, number>()
  const byHistory = histories.map(
    (history) =>
      new Map(
        history.samples.map((sample) => {
          times.set(sample.at, sample.snapshotId)
          return [sample.at, sample] as const
        }),
      ),
  )
  const lastCapture = Math.max(-Infinity, ...times.keys())
  for (const window of windows) {
    const end = window?.end
    if (
      end != null &&
      end < lastCapture &&
      !times.has(end) &&
      !histories.some((_, index) => inProgressWindow(end, windows[index]))
    ) {
      times.set(end, 0)
    }
  }
  return [...times]
    .sort(([a], [b]) => a - b)
    .map(([at, snapshotId]) => {
      const active = byHistory.flatMap((_, index) =>
        inProgressWindow(at, windows[index]) ? [index] : [],
      )
      const samples = active.map((index) => byHistory[index]?.get(at))
      const complete =
        samples.length > 0 &&
        samples.every((sample) => sample?.correct != null && sample.mismatched !== null)
      // A history may span artwork versions, so each sample carries the version it was scored
      // against and that version's total; the basis stands in where a scope has no sample here.
      const sampleOf = (index: number) => byHistory[index]?.get(at)
      return {
        at,
        snapshotId,
        total: active.reduce(
          (sum, index) => sum + (sampleOf(index)?.total ?? histories[index]?.basis?.total ?? 0),
          0,
        ),
        revision: revisionKey(
          histories.map((history, index) =>
            inProgressWindow(at, windows[index])
              ? (sampleOf(index)?.revision ?? history.basis?.versionId)
              : null,
          ),
        ),
        correct: complete ? samples.reduce((sum, sample) => sum + (sample?.correct ?? 0), 0) : null,
        mismatched: complete
          ? samples.reduce((sum, sample) => sum + (sample?.mismatched ?? 0), 0)
          : null,
      }
    })
}

/**
 * The scope's imported line, including gaps: each template contributes only inside its window and
 * until its own native history begins.
 */
export const combineArchiveBeforeNative = (
  histories: readonly ArchiveProgress[],
  windows: readonly (ProgressWindow | undefined)[],
  nativeStarts: readonly number[],
): readonly ArchiveProgressSample[] =>
  combineArchiveSamples(
    histories.map((history, index) => ({
      ...history,
      samples: history.samples.filter(
        (sample) =>
          sample.at < (nativeStarts[index] ?? Infinity) &&
          inProgressWindow(sample.at, windows[index]),
      ),
    })),
    windows.every((window) => window?.start == null && window?.end == null) ? [] : windows,
  )

/** Credit daily gains to the newer capture's UTC date; omit missed capture dates and live days. */
export const archiveContributionDays = (
  samples: readonly ArchiveProgressSample[],
  liveFrom: number,
): ReadonlyMap<number, number> => {
  const liveDay = Math.floor(liveFrom / DAY_SECONDS) * DAY_SECONDS
  const days = new Map<number, number>()
  const observed = samples.map((sample) => ({ ...sample, archive: true }))
  for (const interval of observedProgressIntervals(observed)) {
    const day = Math.floor(interval.to / DAY_SECONDS) * DAY_SECONDS
    if (!interval.dailyObservation || day >= liveDay) continue
    days.set(day, (days.get(day) ?? 0) + Math.max(0, interval.pixels))
  }
  return days
}
