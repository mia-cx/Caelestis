import {
  type ArchiveProgress,
  type HistoryTemplate,
  historyKey,
  PROGRESS_HISTORY_STEP_SECONDS,
  type ProgressSample,
  readScopeHistory,
  type ScopeHistory,
  type ScopeHistoryRange,
  type ScopeHistoryRequest,
  scopeProgressReads,
  seconds,
} from '@caelestis/shared'
import { Context, Effect } from 'effect'
import { readVersionArchiveHistory } from '../backfill/history.js'
import {
  type BackfillService,
  type BlobStoreService,
  SqlStoreService,
} from '../runtime/backend-runtime.js'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'
import { StorageError, storage } from '../runtime/errors.js'
import { readTemplatesProgressHistory } from './progress-history.js'

type ScopeServices = SqlStoreService | BlobStoreService | BackfillService

/** Archive objects one scope read asks at once: enough to hide their latency, few enough to share. */
const ARCHIVE_CONCURRENCY = 16

/** A sum serves its request's history step; the next step asks for a later `to`. */
const SCOPE_CACHE_TTL_MS = PROGRESS_HISTORY_STEP_SECONDS * 1_000
const SCOPE_CACHE_MAX_ENTRIES = 128
const SCOPE_CACHE_MAX_BYTES = 16 * 1024 * 1024
const SAMPLE_ESTIMATED_BYTES = 96
const MIN_SCOPE_BYTES = 128

const NO_ARCHIVE: ArchiveProgress = { basis: null, samples: [] }
const EMPTY_SCOPE: ScopeHistory = { archive: [], observed: [], fullArchive: [] }

/** Keyed by store instance so separate runtimes and tests never share cached sums. */
const scopeCaches = new WeakMap<object, BoundedCache<Promise<ScopeHistory>>>()

const scopeCacheFor = (sql: object): BoundedCache<Promise<ScopeHistory>> => {
  let cache = scopeCaches.get(sql)
  if (cache === undefined) {
    cache = new BoundedCache({
      maxEntries: SCOPE_CACHE_MAX_ENTRIES,
      maxBytes: SCOPE_CACHE_MAX_BYTES,
      ttlMs: SCOPE_CACHE_TTL_MS,
    })
    scopeCaches.set(sql, cache)
  }
  return cache
}

const scopeBytes = ({ archive, observed, fullArchive }: ScopeHistory): number =>
  Math.max(
    MIN_SCOPE_BYTES,
    (archive.length + observed.length + fullArchive.length) * SAMPLE_ESTIMATED_BYTES,
  )

const progressReadKey = (id: string, from: number, to: number): string => `${id}:${from}:${to}`

/** A template's imported history at its current version, or none when it has no archive. */
const readArchive = ({ id, version }: HistoryTemplate) =>
  readVersionArchiveHistory(id, version).pipe(
    Effect.flatMap((reply) =>
      reply.ok
        ? Effect.succeed<ArchiveProgress>(reply.value)
        : reply.status === 404
          ? Effect.succeed(NO_ARCHIVE)
          : Effect.fail(new StorageError({ operation: 'readArchiveHistory', cause: reply.error })),
    ),
  )

/**
 * Every template's history, read with the scope's database work batched: the saved progress of
 * every template and tier shares one set of reads, so a large scope costs no more round trips than
 * one template. Imported history comes from each template's own archive object.
 */
const loadScopeHistory = (templates: readonly HistoryTemplate[], range: ScopeHistoryRange) =>
  Effect.gen(function* () {
    const progressReads = scopeProgressReads(templates, range)
    const [progress, archives] = yield* Effect.all(
      [
        readTemplatesProgressHistory(
          progressReads.map(({ template, from, to, notBefore }) => ({
            templateId: template.id,
            range: { fromSeconds: seconds(from), toSeconds: seconds(to) },
            notBefore: notBefore === undefined ? undefined : seconds(notBefore),
          })),
        ),
        Effect.forEach(templates, readArchive, { concurrency: ARCHIVE_CONCURRENCY }),
      ],
      { concurrency: 'unbounded' },
    )
    const samples = new Map<string, readonly ProgressSample[]>()
    for (const [index, { template, from, to }] of progressReads.entries())
      samples.set(progressReadKey(template.id, from, to), progress[index]?.samples ?? [])
    const archiveOf = new Map(templates.map(({ id }, index) => [id, archives[index] ?? NO_ARCHIVE]))
    return yield* Effect.promise(() =>
      readScopeHistory(
        templates,
        {
          archive: async ({ id }) => archiveOf.get(id) ?? NO_ARCHIVE,
          progress:
            ({ id }) =>
            async (from, to) => {
              const read = samples.get(progressReadKey(id, from, to))
              if (read === undefined)
                throw new Error(`unplanned progress read ${id} ${from}..${to}`)
              return read
            },
        },
        range,
        { concurrency: templates.length },
      ),
    )
  })

/**
 * A scope's imported and saved progress, summed exactly as clients summed each template's reads.
 * Each read checks which templates the caller may see now; a template the caller cannot see adds
 * nothing, as its 404 did for clients that read templates one by one. Reads of the same visible
 * templates, at the same versions and range, share one sum while the cache keeps it, so a client
 * that reads up to `progressHistoryCutoff` recomputes at most once per history step.
 */
export const readVisibleScopeHistory = (
  { templates, from, to }: ScopeHistoryRequest,
  includeUnpublished: boolean,
): Effect.Effect<ScopeHistory, StorageError, ScopeServices> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<ScopeServices>()
    const sql = Context.get(context, SqlStoreService)
    const heads = yield* storage('readTemplateHeads', () =>
      sql.readTemplateHeads(templates.map(({ id }) => id)),
    )
    const current = new Map(
      heads
        .filter(({ published }) => includeUnpublished || published)
        .map(({ id, currentVersionId }) => [id, currentVersionId]),
    )
    const visible = templates.flatMap((template): HistoryTemplate[] => {
      const version = current.get(template.id)
      return version == null ? [] : [{ ...template, version }]
    })
    if (visible.length === 0) return EMPTY_SCOPE
    return yield* Effect.tryPromise({
      try: () =>
        memoize(
          scopeCacheFor(sql),
          `${from}:${to}:${historyKey(visible)}`,
          () =>
            Effect.runPromise(
              Effect.provideContext(loadScopeHistory(visible, { from, to }), context),
            ),
          scopeBytes,
        ),
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({ operation: 'readScopeHistory', cause }),
    })
  })
