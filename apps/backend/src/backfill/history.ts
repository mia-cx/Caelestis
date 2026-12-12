import type { ArchiveHistory } from '@caelestis/shared'
import { Effect } from 'effect'
import { mergeD1Usage } from '../metrics/request-metrics.js'
import { BackfillService } from '../runtime/backend-runtime.js'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'
import { StorageError } from '../runtime/errors.js'
import { readVisibleVersion } from '../templates/use-cases.js'
import type { BackfillClients, BackfillReply } from './port.js'

const ARCHIVE_HISTORY_CACHE_TTL_MS = 60_000
const ARCHIVE_HISTORY_CACHE_MAX_ENTRIES = 512
const ARCHIVE_HISTORY_CACHE_MAX_BYTES = 16 * 1024 * 1024

const ARCHIVE_ROW_ESTIMATED_BYTES = 96
const ARCHIVE_MIN_REPLY_BYTES = 128

/** Counts the basis chunks too: every per-tile reply carries its own copy of them. */
const archiveReplyBytes = (reply: BackfillReply<ArchiveHistory>): number => {
  if (!reply.ok) return 0
  const { basis, areas = [], samples, frames } = reply.value
  const rows = samples.length + frames.length + areas.length + (basis?.chunks.length ?? 0)
  return Math.max(ARCHIVE_MIN_REPLY_BYTES, rows * ARCHIVE_ROW_ESTIMATED_BYTES)
}

/** Keyed by the import objects, so separate runtimes and tests never share cached replies. */
const caches = new WeakMap<BackfillClients, BoundedCache<Promise<BackfillReply<ArchiveHistory>>>>()

const cacheFor = (clients: BackfillClients) => {
  let cache = caches.get(clients)
  if (cache === undefined) {
    cache = new BoundedCache({
      maxEntries: ARCHIVE_HISTORY_CACHE_MAX_ENTRIES,
      maxBytes: ARCHIVE_HISTORY_CACHE_MAX_BYTES,
      ttlMs: ARCHIVE_HISTORY_CACHE_TTL_MS,
    })
    caches.set(clients, cache)
  }
  return cache
}

/**
 * A template's imported history at a version of it the caller may see, or at one tile. Replies
 * stay cached for a minute, so the archive route and scope reads share them.
 */
export const readVersionArchiveHistory = (
  templateId: string,
  version: string,
  tile?: { readonly x: number; readonly y: number },
) =>
  Effect.gen(function* () {
    const clients = yield* BackfillService
    const key = `${templateId}:${version}:${tile === undefined ? 'all' : `${tile.x}/${tile.y}`}`
    // An archive object that cannot answer at all, such as one that is itself overloaded, rejects
    // the call rather than replying with an error.
    return yield* Effect.tryPromise({
      try: () =>
        memoize(
          cacheFor(clients),
          key,
          async () => {
            const reply = await clients(templateId).history(version, tile)
            mergeD1Usage(reply.usage)
            return reply
          },
          archiveReplyBytes,
        ),
      catch: (cause) => new StorageError({ operation: 'readArchiveHistory', cause }),
    })
  })

/**
 * A template's imported history at one version, its current one when `versionId` is unset, or at
 * one tile. An unpublished template answers as though it did not exist.
 */
export const readArchiveHistory = (
  templateId: string,
  versionId: string | undefined,
  tile: { readonly x: number; readonly y: number } | undefined,
  includeUnpublished: boolean,
) =>
  readVisibleVersion(templateId, versionId, includeUnpublished).pipe(
    Effect.flatMap((version) => readVersionArchiveHistory(templateId, version, tile)),
  )
