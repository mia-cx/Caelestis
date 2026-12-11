import type { HistoryTemplate, Progress, ScopeHistory } from '@caelestis/shared'
import type { FinishEventModel } from '@caelestis/ui/elements'
import { completionEstimate } from '@caelestis/ui/progress-history'

/** A server template as the finish calendar places it. */
export interface FinishSource {
  readonly key: string
  readonly name: string
  readonly finished: boolean
  /** When it was marked finished, in Unix milliseconds, if the server recorded it. */
  readonly finishedAt: number | null
  readonly progress: Progress
  readonly template: HistoryTemplate
}

/** A template's saved history and the moment, in seconds, it was read. */
export interface ReadHistory {
  readonly history: ScopeHistory
  readonly loadedAt: number
}

const MS_PER_SECOND = 1_000

/**
 * Where a template sits on the finish calendar: a finished one on the moment it was marked
 * finished, any other where the panel's completion estimate reaches the finish. Null when there is
 * no such moment: finished without a recorded time, history not read yet, nothing left to paint,
 * or progress not moving forward.
 */
export const finishEvent = (
  source: FinishSource,
  read: ReadHistory | undefined,
  now: number,
  windowSeconds: number,
): FinishEventModel | null => {
  const { key, name } = source
  if (source.finished)
    return source.finishedAt === null ? null : { key, name, at: source.finishedAt, finished: true }
  if (read === undefined) return null
  const { to, remaining } = completionEstimate(
    read.history,
    { templates: [source.template], progress: source.progress },
    { loadedAt: read.loadedAt, now },
    windowSeconds,
  )
  return remaining === null
    ? null
    : { key, name, at: (to + remaining) * MS_PER_SECOND, finished: false }
}
