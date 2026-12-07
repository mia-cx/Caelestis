import type {
  ArchiveHistory,
  ArchiveProgressSample,
  ProgressSample,
  ProgressWindow,
} from '@caelestis/shared'
import { combineArchiveBeforeNative } from './archive-history.js'
import { combineProgressSamples, firstNativeAt } from './progress-history.js'
import { type ReadProgress, readProgressTiers } from './progress-tiers.js'

/** A published template whose progress a scope sums. */
export interface HistoryTemplate {
  readonly id: string
  readonly version: string
  readonly progressWindow?: ProgressWindow | undefined
}

/** How one server answers the two history reads for a template. */
export interface HistoryReads {
  readonly archive: (template: HistoryTemplate) => Promise<ArchiveHistory>
  readonly progress: (template: HistoryTemplate, notBefore: number | undefined) => ReadProgress
}

/** A scope's history before current counts are added: imported captures and saved observations. */
export interface ScopeHistory {
  readonly archive: readonly ArchiveProgressSample[]
  readonly observed: readonly ProgressSample[]
}

/**
 * Every template's imported and saved progress through `to`, summed for the scope. Each template
 * counts only inside its progress window, and its imported line hands over where its saved line
 * begins.
 */
export const readScopeHistory = async (
  templates: readonly HistoryTemplate[],
  reads: HistoryReads,
  to: number,
): Promise<ScopeHistory> => {
  const windows = templates.map((template) => template.progressWindow)
  const [archives, histories] = await Promise.all([
    Promise.all(templates.map(reads.archive)),
    Promise.all(
      templates.map((template) => {
        const notBefore = template.progressWindow?.start ?? undefined
        const until = Math.min(to, template.progressWindow?.end ?? Infinity)
        const from = notBefore ?? 0
        return from >= until
          ? []
          : readProgressTiers(reads.progress(template, notBefore), from, until)
      }),
    ),
  ])
  return {
    archive: combineArchiveBeforeNative(archives, windows, histories.map(firstNativeAt)),
    observed: combineProgressSamples(histories, windows),
  }
}
