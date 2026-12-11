import {
  archiveCountsFor,
  HOUR_SECONDS,
  type HistoryTemplate,
  inProgressWindow,
  mergeObservedProgress,
  type ObservedProgressSample,
  observedProgressIntervals,
  type Progress,
  revisionKey,
  type ScopeHistory,
} from '@caelestis/shared'

/** Average signed progress within each artwork revision; null uses the full elapsed lifetime. */
export const completionPace = (
  samples: readonly ObservedProgressSample[],
  to: number,
  windowSeconds: number | null,
): { correct: number; hours: number } | null => {
  if (windowSeconds === null) {
    const known = samples.filter(
      (sample): sample is ObservedProgressSample & { correct: number } =>
        sample.correct !== null && sample.at <= to,
    )
    const first = known[0]
    if (first === undefined || first.at >= to) return null
    const pixels = known.reduce((total, sample, index) => {
      const before = known[index - 1]
      return before === undefined || before.revision !== sample.revision
        ? total
        : total + sample.correct - before.correct
    }, 0)
    const hours = (to - first.at) / HOUR_SECONDS
    return { correct: pixels / hours, hours }
  }
  const from = to - windowSeconds
  let hours = 0
  let correct = 0
  for (const interval of observedProgressIntervals(samples)) {
    const duration = interval.to - interval.from
    if (interval.to > to) continue
    if (duration > windowSeconds && !(interval.dailyObservation && archiveCountsFor(windowSeconds)))
      continue
    const covered = interval.to - Math.max(interval.from, from)
    if (covered <= 0) continue
    hours += covered / HOUR_SECONDS
    correct += (interval.pixels * covered) / duration
  }
  return hours > 0 ? { correct: correct / hours, hours } : null
}

/** A scope's observed progress and when it finishes at its pace. */
export interface CompletionEstimate {
  /** Saved history, with the current counts as the newest observation when they are complete. */
  readonly samples: readonly ObservedProgressSample[]
  /** The newest moment the samples cover. */
  readonly to: number
  /** Seconds from `to` until every pixel is correct; null when done or not moving forward. */
  readonly remaining: number | null
}

/**
 * The completion estimate the progress graph shows: the pace over `windowSeconds` carried
 * forward from `to` until the scope's remaining pixels are correct. Current counts join the
 * history only when they cover every pixel and each template is inside its progress window.
 */
export const completionEstimate = (
  history: ScopeHistory,
  scope: { readonly templates: readonly HistoryTemplate[]; readonly progress: Progress },
  times: { readonly loadedAt: number; readonly now: number },
  windowSeconds: number,
): CompletionEstimate => {
  const { templates, progress } = scope
  const at = Math.max(times.loadedAt, times.now)
  const current =
    progress.known >= progress.total &&
    templates.every((template) => inProgressWindow(at, template.progressWindow))
      ? {
          at,
          correct: progress.completed,
          mismatched: progress.mismatched,
          total: progress.total,
          revision: revisionKey(templates.map((template) => template.version)),
        }
      : undefined
  const samples = mergeObservedProgress(history.archive, history.observed, current)
  const to = current?.at ?? times.loadedAt
  const left = progress.total - progress.completed
  const rate = completionPace(samples, to, windowSeconds)
  const remaining =
    rate === null || rate.correct <= 0 || left <= 0 ? null : (left / rate.correct) * HOUR_SECONDS
  return { samples, to, remaining }
}
