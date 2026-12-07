import type { ArchiveHistory, ProgressSample } from '@caelestis/shared'
import {
  combineArchiveBeforeNative,
  combineArchiveSamples,
  combineProgressSamples,
  firstNativeAt,
  readProgressTiers,
} from '@caelestis/ui/progress-history'
import { getArchiveHistory, getTemplateProgressHistory } from '#lib/api/client.js'
import type { StatsScope } from './stats-scope.svelte.js'

/** Current counts stream separately; saved history needs only a slow refresh. */
const REFRESH_SECONDS = 5 * 60

/** Bound per-folder fan-out so large folders load concurrently without saturating the backend. */
const ARCHIVE_CONCURRENCY = 6
const PROGRESS_TEMPLATE_CONCURRENCY = 4

const mapConcurrent = async <T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
  cancelled: () => boolean,
): Promise<readonly R[]> => {
  const results = new Array<R>(items.length)
  let next = 0
  // The first rejection settles the batch, so the other workers finish their reads and start no more.
  let failed = false
  const worker = async (): Promise<void> => {
    while (!failed && !cancelled()) {
      const index = next++
      if (index >= items.length) return
      const item = items[index]
      if (item === undefined) return
      try {
        results[index] = await run(item)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

/** Imported archive samples and saved canvas observations for a scope: the progress line. */
export class ProgressReads {
  archives = $state<readonly ArchiveHistory[] | null>(null)
  archiveError = $state<string | null>(null)
  samples = $state<readonly ProgressSample[] | null>(null)
  error = $state<string | null>(null)
  readonly contributionArchiveSamples = $derived(combineArchiveSamples(this.archives ?? []))
  /** When each template's native history begins, in scope order. */
  #nativeStarts = $state<readonly number[]>([])
  readonly archiveSamples = $derived.by(() =>
    combineArchiveBeforeNative(
      this.archives ?? [],
      this.#scope.templates.map((template) => template.progressWindow),
      this.#nativeStarts,
    ),
  )
  readonly #scope: StatsScope

  constructor(scope: StatsScope) {
    this.#scope = scope
    $effect(() => {
      const templates = scope.templates.map(({ id, version }) => ({ id, version }))
      let cancelled = false
      this.archives = null
      this.archiveError = null
      void mapConcurrent(
        templates,
        ARCHIVE_CONCURRENCY,
        (template) => getArchiveHistory(template.id, template.version),
        () => cancelled,
      )
        .then((results) => {
          if (!cancelled) this.archives = results
        })
        .catch(() => {
          if (cancelled) return
          this.archives = []
          this.archiveError = 'Imported progress history could not load.'
        })
      return () => {
        cancelled = true
      }
    })

    const to = $derived(
      scope.progressLive
        ? Math.floor(scope.progressTo / REFRESH_SECONDS) * REFRESH_SECONDS + 1
        : scope.progressTo,
    )
    let loadedScope: string | undefined
    $effect(() => {
      const templates = scope.templates
      const start = scope.progressFrom
      const end = to
      const key = templates
        .map(
          ({ id, version, progressWindow }) =>
            `${id}:${version}:${progressWindow?.start}:${progressWindow?.end}`,
        )
        .join(' ')
      if (loadedScope !== key) {
        loadedScope = key
        this.samples = null
        this.error = null
      }
      let cancelled = false
      void mapConcurrent(
        templates,
        PROGRESS_TEMPLATE_CONCURRENCY,
        (template) => {
          const notBefore = template.progressWindow?.start ?? undefined
          const from = Math.max(start, notBefore ?? 0)
          const until = Math.min(end, template.progressWindow?.end ?? Infinity)
          return from >= until
            ? Promise.resolve([])
            : readProgressTiers(
                async (tierFrom, tierTo) =>
                  (await getTemplateProgressHistory(template.id, tierFrom, tierTo, notBefore))
                    .samples,
                from,
                until,
              )
        },
        () => cancelled,
      )
        .then((histories) => {
          if (cancelled) return
          this.#nativeStarts = histories.map(firstNativeAt)
          this.samples = combineProgressSamples(
            histories,
            templates.map((template) => template.progressWindow),
          )
          this.error = null
        })
        .catch(() => {
          if (cancelled) return
          this.samples ??= []
          this.error = 'Saved progress history could not load.'
        })
      return () => {
        cancelled = true
      }
    })
  }
}
