import type { ArchiveProgressSample, ProgressSample, ProgressWindow } from '@caelestis/shared'
import { type ArchiveProgress, combineArchiveBeforeNative } from './archive-history.js'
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
  readonly archive: (template: HistoryTemplate) => Promise<ArchiveProgress>
  readonly progress: (template: HistoryTemplate, notBefore: number | undefined) => ReadProgress
}

/** One template in a scope and the server that keeps its history. */
export interface HistorySource {
  readonly template: HistoryTemplate
  readonly reads: HistoryReads
}

/** A scope's history before current counts are added: imported captures and saved observations. */
export interface ScopeHistory {
  readonly archive: readonly ArchiveProgressSample[]
  readonly observed: readonly ProgressSample[]
}

/** Templates read at once, so a large folder does not flood its server. */
const TEMPLATE_CONCURRENCY = 4

/** Identifies what a scope sums: equal keys read the same history. */
export const historyKey = (sources: readonly HistorySource[]): string =>
  sources
    .map(
      ({ template }) =>
        `${template.id}:${template.version}:${template.progressWindow?.start}:${template.progressWindow?.end}`,
    )
    .join(' ')

const readTemplate = async ({ template, reads }: HistorySource, to: number) => {
  const notBefore = template.progressWindow?.start ?? undefined
  const from = notBefore ?? 0
  const until = Math.min(to, template.progressWindow?.end ?? Infinity)
  const [archive, observed] = await Promise.all([
    reads.archive(template),
    from >= until ? [] : readProgressTiers(reads.progress(template, notBefore), from, until),
  ])
  return { archive, observed }
}

/**
 * Every template's imported and saved progress through `to`, summed for the scope. Each template
 * counts only inside its progress window, and its imported line hands over where its saved line
 * begins. An abort, or the first template that fails, starts no further templates.
 */
export const readScopeHistory = async (
  sources: readonly HistorySource[],
  to: number,
  signal?: AbortSignal,
): Promise<ScopeHistory> => {
  const reads = new Array<Awaited<ReturnType<typeof readTemplate>>>(sources.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let index = next++; index < sources.length; index = next++) {
      signal?.throwIfAborted()
      const source = sources[index]
      if (source === undefined) continue
      try {
        reads[index] = await readTemplate(source, to)
      } catch (error) {
        next = sources.length
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(TEMPLATE_CONCURRENCY, sources.length) }, worker))
  const windows = sources.map(({ template }) => template.progressWindow)
  const observed = reads.map((read) => read.observed)
  return {
    archive: combineArchiveBeforeNative(
      reads.map((read) => read.archive),
      windows,
      observed.map(firstNativeAt),
    ),
    observed: combineProgressSamples(observed, windows),
  }
}
