import type { ArchiveProgressSample } from '../backfill.js'
import type { ProgressWindow } from '../manifest.js'
import type { ProgressSample } from '../telemetry.js'
import {
  type ArchiveProgress,
  combineArchiveBeforeNative,
  combineArchiveSamples,
} from './archive-history.js'
import { combineProgressSamples, firstNativeAt } from './progress-history.js'
import { progressTierStarts, type ReadProgress, readProgressTiers } from './progress-tiers.js'

/** A template whose progress a scope sums, counted only inside its effective progress window. */
export interface ScopeTemplate {
  readonly id: string
  readonly progressWindow?: ProgressWindow | undefined
}

/** A scope template as a client holds it: a new version means its history must be read again. */
export interface HistoryTemplate extends ScopeTemplate {
  readonly version: string
}

/** How one server answers the two history reads for a template. */
export interface TemplateHistoryReads<Template extends ScopeTemplate = ScopeTemplate> {
  readonly archive: (template: Template) => Promise<ArchiveProgress>
  readonly progress: (template: Template, notBefore: number | undefined) => ReadProgress
}

/**
 * A scope's history before current counts are added, as `POST /telemetry/progress` serves it.
 * `archive` and `observed` draw the progress line; `fullArchive` credits imported contributions.
 */
export interface ScopeHistory {
  /** Imported captures, each template inside its window until its saved line begins. */
  readonly archive: readonly ArchiveProgressSample[]
  /** Saved observations at every retained tier, each template inside its window. */
  readonly observed: readonly ProgressSample[]
  /** Every imported capture, ignoring windows and the handover to saved history. */
  readonly fullArchive: readonly ArchiveProgressSample[]
}

/** How finely saved history is read: reads inside one step share the server's cached sum. */
export const PROGRESS_HISTORY_STEP_SECONDS = 5 * 60

/** The exclusive end a read of saved history up to `now` uses: the last step boundary, inclusive. */
export const progressHistoryCutoff = (now: number): number =>
  Math.floor(now / PROGRESS_HISTORY_STEP_SECONDS) * PROGRESS_HISTORY_STEP_SECONDS + 1

/** Identifies what a scope sums: equal keys read the same history. Versions count when present. */
export const historyKey = (templates: readonly (ScopeTemplate & { version?: string })[]): string =>
  templates
    .map(
      (template) =>
        `${template.id}:${template.version ?? ''}:${template.progressWindow?.start}:${template.progressWindow?.end}`,
    )
    .join(' ')

export interface ScopeHistoryRange {
  /** No template's history starts before this; 0 reads each from its creation. */
  readonly from: number
  /** Exclusive end. */
  readonly to: number
}

/** The body of `POST /telemetry/progress`: the templates a scope sums, and over when. */
export interface ScopeHistoryRequest extends ScopeHistoryRange {
  readonly templates: readonly ScopeTemplate[]
}

/** The request for a scope's history; versions stay with the client, the server reads current ones. */
export const scopeHistoryRequest = (
  templates: readonly ScopeTemplate[],
  range: ScopeHistoryRange,
): ScopeHistoryRequest => ({
  from: range.from,
  to: range.to,
  templates: templates.map(({ id, progressWindow }) =>
    progressWindow === undefined ? { id } : { id, progressWindow },
  ),
})

/** The span of a template's saved progress a scope read covers: inside the range and its window. */
const progressSpan = (template: ScopeTemplate, range: ScopeHistoryRange) => {
  const notBefore = template.progressWindow?.start ?? undefined
  return {
    notBefore,
    from: Math.max(range.from, notBefore ?? 0),
    until: Math.min(range.to, template.progressWindow?.end ?? Infinity),
  }
}

/** One saved-progress read `readScopeHistory` makes: `reads.progress(template, notBefore)(from, to)`. */
export interface ScopeProgressRead<Template extends ScopeTemplate = ScopeTemplate> {
  readonly template: Template
  readonly notBefore: number | undefined
  readonly from: number
  readonly to: number
  /** The read the finer tiers refine: only its failure fails the template, see `readProgressTiers`. */
  readonly lifetime: boolean
}

/** Every saved-progress read `readScopeHistory` makes over the range, so a server can load them together. */
export const scopeProgressReads = <Template extends ScopeTemplate>(
  templates: readonly Template[],
  range: ScopeHistoryRange,
): readonly ScopeProgressRead<Template>[] =>
  templates.flatMap((template) => {
    const { notBefore, from, until } = progressSpan(template, range)
    if (from >= until) return []
    return progressTierStarts(from, until).map((start, tier) => ({
      template,
      notBefore,
      from: start,
      to: until,
      lifetime: tier === 0,
    }))
  })

const readTemplate = async <Template extends ScopeTemplate>(
  template: Template,
  reads: TemplateHistoryReads<Template>,
  range: ScopeHistoryRange,
) => {
  const { notBefore, from, until } = progressSpan(template, range)
  const [archive, observed] = await Promise.all([
    reads.archive(template),
    from >= until ? [] : readProgressTiers(reads.progress(template, notBefore), from, until),
  ])
  return { archive, observed }
}

/**
 * Every template's imported and saved progress over the range, summed for the scope. Each template
 * counts only inside its progress window, and its imported line hands over where its saved line
 * begins. At most `concurrency` templates read at once. An abort, or the first template that fails,
 * starts no further templates.
 */
export const readScopeHistory = async <Template extends ScopeTemplate>(
  templates: readonly Template[],
  reads: TemplateHistoryReads<Template>,
  range: ScopeHistoryRange,
  { concurrency, signal }: { readonly concurrency: number; readonly signal?: AbortSignal },
): Promise<ScopeHistory> => {
  const results = new Array<Awaited<ReturnType<typeof readTemplate>>>(templates.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let index = next++; index < templates.length; index = next++) {
      signal?.throwIfAborted()
      const template = templates[index]
      if (template === undefined) continue
      try {
        results[index] = await readTemplate(template, reads, range)
      } catch (error) {
        next = templates.length
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, templates.length) }, worker))
  const windows = templates.map((template) => template.progressWindow)
  const archives = results.map((result) => result.archive)
  const observed = results.map((result) => result.observed)
  return {
    archive: combineArchiveBeforeNative(archives, windows, observed.map(firstNativeAt)),
    observed: combineProgressSamples(observed, windows),
    fullArchive: combineArchiveSamples(archives),
  }
}
