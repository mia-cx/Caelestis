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
  type ScopeProgressRead,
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
import { readTemplatesProgressHistory, type TemplateProgressRead } from './progress-history.js'
import { selectTileHistoryResolution } from './queries.js'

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

/**
 * A template's imported history at its current version, none when it has no archive, or the error
 * its archive object answered or failed with. The archive object logs the cause of an answered one.
 */
const readArchive = ({ id, version }: HistoryTemplate) =>
  readVersionArchiveHistory(id, version).pipe(
    Effect.map((reply): ArchiveProgress | StorageError =>
      reply.ok
        ? reply.value
        : reply.status === 404
          ? NO_ARCHIVE
          : new StorageError({ operation: 'readArchiveHistory', cause: reply.error }),
    ),
    Effect.catch((error) => Effect.succeed(error)),
  )

/** A tier's reads as `readTemplatesProgressHistory` takes them. */
const templateProgressRead = ({
  template,
  from,
  to,
  notBefore,
}: ScopeProgressRead<HistoryTemplate>): TemplateProgressRead => ({
  templateId: template.id,
  range: { fromSeconds: seconds(from), toSeconds: seconds(to) },
  notBefore: notBefore === undefined ? undefined : seconds(notBefore),
})

/**
 * The scope's saved-progress reads by tier: the lifetime reads, then the finer reads by the
 * resolution they read at. Each tier shares one set of database reads, so a large scope costs no
 * more round trips than one template.
 */
const progressTiers = (reads: readonly ScopeProgressRead<HistoryTemplate>[]) => {
  const tiers = new Map<number | 'lifetime', ScopeProgressRead<HistoryTemplate>[]>()
  for (const read of reads) {
    const key = read.lifetime
      ? 'lifetime'
      : selectTileHistoryResolution(templateProgressRead(read).range)
    const tier = tiers.get(key)
    if (tier === undefined) tiers.set(key, [read])
    else tier.push(read)
  }
  return [...tiers.values()]
}

/**
 * Every template's history, read with the scope's database work batched by tier. A tier fails on
 * its own, as each template's reads did, so `readScopeHistory` keeps the coarser tiers when a finer
 * one fails. Imported history comes from each template's own archive object; a template whose
 * object fails adds no imported history rather than failing the scope.
 */
const loadScopeHistory = (templates: readonly HistoryTemplate[], range: ScopeHistoryRange) =>
  Effect.gen(function* () {
    const tiers = progressTiers(scopeProgressReads(templates, range))
    const [progress, archives] = yield* Effect.all(
      [
        Effect.forEach(
          tiers,
          (reads) =>
            readTemplatesProgressHistory(reads.map(templateProgressRead)).pipe(
              Effect.map((histories) =>
                histories.map(
                  (history): readonly ProgressSample[] | StorageError => history.samples,
                ),
              ),
              Effect.catch((error) => Effect.succeed(reads.map(() => error))),
            ),
          { concurrency: 'unbounded' },
        ),
        Effect.forEach(templates, readArchive, { concurrency: ARCHIVE_CONCURRENCY }),
      ],
      { concurrency: 'unbounded' },
    )
    const samples = new Map<string, readonly ProgressSample[] | StorageError>()
    for (const [tier, reads] of tiers.entries())
      for (const [index, { template, from, to }] of reads.entries())
        samples.set(progressReadKey(template.id, from, to), progress[tier]?.[index] ?? [])
    const archiveOf = new Map(
      templates.map(({ id }, index) => {
        const archive = archives[index]
        return [id, archive instanceof StorageError || archive === undefined ? NO_ARCHIVE : archive]
      }),
    )
    const failed =
      progress.some((tier) => tier.some((read) => read instanceof StorageError)) ||
      archives.some((archive) => archive instanceof StorageError)
    return yield* Effect.tryPromise({
      try: () =>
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
                if (read instanceof StorageError) throw read
                return read
              },
          },
          range,
          { concurrency: templates.length },
        ).then((history) => {
          if (failed) partial.add(history)
          return history
        }),
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({ operation: 'readScopeHistory', cause }),
    })
  })

/**
 * Sums that fell back to coarser tiers because a finer one failed, or left out a template's
 * imported history because its archive object failed. They're never cached.
 */
const partial = new WeakSet<ScopeHistory>()

/** Whether `history` left something out, so whoever receives it should ask again next time. */
export const isPartialScope = (history: ScopeHistory): boolean => partial.has(history)

/** A sum's size in the cache, zero for a partial one, which the cache then drops. */
const cachedBytes = (history: ScopeHistory): number =>
  partial.has(history) ? 0 : scopeBytes(history)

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
          cachedBytes,
        ),
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({ operation: 'readScopeHistory', cause }),
    })
  })
