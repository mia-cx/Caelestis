import {
  type ArchiveProgress,
  historyKey,
  PROGRESS_HISTORY_STEP_SECONDS,
  readScopeHistory,
  type ScopeHistory,
  type ScopeHistoryRequest,
  seconds,
  type TemplateHistoryReads,
} from '@caelestis/shared'
import { Context, Effect } from 'effect'
import { readArchiveHistory } from '../backfill/history.js'
import {
  type BackfillService,
  type BlobStoreService,
  SqlStoreService,
} from '../runtime/backend-runtime.js'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'
import { StorageError } from '../runtime/errors.js'
import { readVisibleProgressHistory } from './progress-history.js'

type ScopeServices = SqlStoreService | BlobStoreService | BackfillService

/** Templates one scope read replays at once: enough to hide storage latency, few enough to share. */
const SCOPE_TEMPLATE_CONCURRENCY = 16

/** A sum serves its request's history step; the next step asks for a later `to`. */
const SCOPE_CACHE_TTL_MS = PROGRESS_HISTORY_STEP_SECONDS * 1_000
const SCOPE_CACHE_MAX_ENTRIES = 128
const SCOPE_CACHE_MAX_BYTES = 16 * 1024 * 1024
const SAMPLE_ESTIMATED_BYTES = 96
const MIN_SCOPE_BYTES = 128

const NO_ARCHIVE: ArchiveProgress = { basis: null, samples: [] }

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

/**
 * Each template's history as its own routes serve it, in process. A template the caller cannot see
 * adds nothing, as its 404 did for clients that read templates one by one.
 */
const templateReads = (
  context: Context.Context<ScopeServices>,
  includeUnpublished: boolean,
): TemplateHistoryReads => {
  const run = <A, E>(effect: Effect.Effect<A, E, ScopeServices>): Promise<A> =>
    Effect.runPromise(Effect.provideContext(effect, context))
  return {
    archive: ({ id }) =>
      run(
        readArchiveHistory(id, undefined, undefined, includeUnpublished).pipe(
          Effect.flatMap((reply) =>
            reply.ok
              ? Effect.succeed<ArchiveProgress>(reply.value)
              : reply.status === 404
                ? Effect.succeed(NO_ARCHIVE)
                : Effect.fail(
                    new StorageError({ operation: 'readArchiveHistory', cause: reply.error }),
                  ),
          ),
          Effect.catchTag('NotFoundError', () => Effect.succeed(NO_ARCHIVE)),
        ),
      ),
    progress:
      ({ id }, notBefore) =>
      (from, to) =>
        run(
          readVisibleProgressHistory(
            id,
            undefined,
            { fromSeconds: seconds(from), toSeconds: seconds(to) },
            includeUnpublished,
            notBefore === undefined ? undefined : seconds(notBefore),
          ).pipe(
            Effect.map((response) => response.samples),
            Effect.catchTag('NotFoundError', () => Effect.succeed([])),
          ),
        ),
  }
}

/**
 * A scope's imported and saved progress, summed exactly as clients summed each template's reads.
 * Concurrent and repeated reads of one scope and range share one sum while the cache keeps it, so
 * a client that reads up to `progressHistoryCutoff` recomputes at most once per history step.
 */
export const readVisibleScopeHistory = (
  { templates, from, to }: ScopeHistoryRequest,
  includeUnpublished: boolean,
): Effect.Effect<ScopeHistory, StorageError, ScopeServices> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<ScopeServices>()
    const key = `${includeUnpublished}:${from}:${to}:${historyKey(templates)}`
    return yield* Effect.tryPromise({
      try: () =>
        memoize(
          scopeCacheFor(Context.get(context, SqlStoreService)),
          key,
          () =>
            readScopeHistory(
              templates,
              templateReads(context, includeUnpublished),
              { from, to },
              { concurrency: SCOPE_TEMPLATE_CONCURRENCY },
            ),
          scopeBytes,
        ),
      catch: (cause) =>
        cause instanceof StorageError
          ? cause
          : new StorageError({ operation: 'readScopeHistory', cause }),
    })
  })
