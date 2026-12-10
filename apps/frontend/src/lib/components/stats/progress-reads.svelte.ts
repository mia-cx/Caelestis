import { historyKey, progressHistoryCutoff, type ScopeHistory } from '@caelestis/shared'
import { getScopeProgressHistory } from '#lib/api/client.js'
import type { StatsScope } from './stats-scope.svelte.js'

const EMPTY: ScopeHistory = { archive: [], observed: [], fullArchive: [] }

/**
 * Imported archive samples and saved canvas observations for a scope: the progress line. The server
 * sums the scope in one request; current counts stream separately, so a live scope reads again
 * only when its history step ends.
 */
export class ProgressReads {
  history = $state<ScopeHistory | null>(null)
  error = $state<string | null>(null)
  /** Saved observations, or null until the first read answers. */
  readonly samples = $derived(this.history?.observed ?? null)
  /** Imported captures, each template inside its window until its saved line begins. */
  readonly archiveSamples = $derived(this.history?.archive ?? [])
  /** Every imported capture, which credits imported contributions. */
  readonly contributionArchiveSamples = $derived(this.history?.fullArchive ?? [])

  constructor(scope: StatsScope) {
    const to = $derived(
      scope.progressLive ? progressHistoryCutoff(scope.progressTo) : scope.progressTo,
    )
    let loadedScope: string | undefined
    $effect(() => {
      const templates = scope.templates
      const range = { from: scope.progressFrom, to }
      const key = historyKey(templates)
      // A new step keeps the line it has; a new scope starts over.
      if (loadedScope !== key) {
        loadedScope = key
        this.history = null
        this.error = null
      }
      let cancelled = false
      getScopeProgressHistory(templates, range).then(
        (history) => {
          if (cancelled) return
          this.history = history
          this.error = null
        },
        () => {
          if (cancelled) return
          this.history ??= EMPTY
          this.error = 'Progress history could not load.'
        },
      )
      return () => {
        cancelled = true
      }
    })
  }
}
