import {
  COUNTER_GRACE_SECONDS,
  millis,
  type PaintEvent,
  paletteIndexFromWplace,
  type Seconds,
  seconds,
  TILE_SIZE,
  TRANSPARENT_INDEX,
} from '@caelestis/shared'
import { Effect } from 'effect'
import { ingestTimings } from '../metrics/ingest-timing.js'
import type { BlobStore, CounterDelta, CounterStore } from '../ports/index.js'
import {
  BlobStoreService,
  CounterStoreService,
  SqlStoreService,
  StatusReadModelService,
} from '../runtime/backend-runtime.js'
import { type StorageError, storage } from '../runtime/errors.js'
import { bestEffort } from '../status-read-model/port.js'
import type { TemplateStore } from '../templates/store.js'
import type { TileBlobStore } from './blobs/store.js'
import { readDecodedCanvas, readTargetChunk } from './classification.js'
import { type PainterTelemetryBucket, painterBucketResolution } from './history/ladder.js'
import type { ContributionDelta, HistoryStore, MissedPixel, PaintMiss } from './history/store.js'
import { rescorePaintMisses } from './rescore.js'
import type { TileStore } from './tiles/store.js'

const SECONDS_PER_DAY = 86_400

/** Statements a paint may spend rescoring a template whose version changed while it was scored. */
const PAINT_RESCORE_STATEMENTS = 12

/** Pixels per stored miss row: about 130 kB of JSON, far below D1's 2 MB value limit. */
const MISSED_PIXELS_PER_ROW = 4_096

const dayOf = (timestamp: Seconds): Seconds =>
  seconds(Math.floor(timestamp / SECONDS_PER_DAY) * SECONDS_PER_DAY)

const recordPaintPromise = async (
  ports: {
    readonly blobs: BlobStore
    readonly sql: HistoryStore & TemplateStore & TileStore & TileBlobStore
    readonly counters: CounterStore
  },
  event: PaintEvent,
  reporterTokenHash: string,
  includeUnpublished: boolean,
): Promise<'duplicate' | 'partial' | 'recorded'> => {
  const seenAt = millis(Date.now())
  const submitted = event.tiles.reduce((total, tile) => total + tile.pixels.x.length, 0)
  if (event.painted === null || event.painted !== submitted) {
    const application = await ports.sql.applyPaintEvent(
      event.eventId,
      event.wplaceUserId,
      event.displayName,
      seenAt,
      { counters: [], contributions: [] },
    )
    return application.applied ? 'partial' : 'duplicate'
  }

  const totals = new Map<string, { placed: number; correct: number; repairs: number }>()
  /** Each template's uncredited pixels, and the version that left them uncredited. */
  const missed = new Map<string, { versionId: string; pixels: MissedPixel[] }>()
  for (const paintedTile of event.tiles) {
    const tile = { x: paintedTile.x, y: paintedTile.y }
    const targets = (
      await ingestTimings.timed('paint', 'targets', () =>
        ports.sql.listTelemetryTargets(event.season, tile, includeUnpublished),
      )
    ).filter((target) => !target.finished)
    if (targets.length === 0) continue
    const previous = await ingestTimings.timed('paint', 'latestTile', async () => {
      const latest = await ports.sql.readLatestTile(event.season, tile)
      return latest === null ? null : await readDecodedCanvas(ports, latest.hash)
    })

    const classifyStartedAt = performance.now()
    for (const target of targets) {
      const chunk = await readTargetChunk(ports, target)
      if (chunk === null) continue
      const { rect, indices } = chunk
      const total = totals.get(target.templateId) ?? { placed: 0, correct: 0, repairs: 0 }
      const misses = missed.get(target.templateId) ?? { versionId: target.versionId, pixels: [] }
      for (let index = 0; index < paintedTile.pixels.x.length; index += 1) {
        const x = paintedTile.pixels.x[index] ?? -1
        const y = paintedTile.pixels.y[index] ?? -1
        if (
          x < rect.left ||
          x >= rect.left + rect.width ||
          y < rect.top ||
          y >= rect.top + rect.height
        )
          continue
        const wanted = indices[(y - rect.top) * rect.width + (x - rect.left)] ?? TRANSPARENT_INDEX
        const painted = paletteIndexFromWplace(paintedTile.pixels.colors[index] ?? 0)
        if (wanted === TRANSPARENT_INDEX) {
          // A hole in this version, which a later one may fill: kept, but no placement yet.
          if (painted !== TRANSPARENT_INDEX) misses.pixels.push([tile.x, tile.y, x, y, painted, 0])
          continue
        }
        total.placed++
        if (painted !== wanted) {
          misses.pixels.push([tile.x, tile.y, x, y, painted, 1])
          continue
        }
        total.correct++
        const before = previous?.[y * TILE_SIZE + x] ?? TRANSPARENT_INDEX
        if (before !== TRANSPARENT_INDEX && before !== wanted) total.repairs++
      }
      // A paint that placed nothing on this template's artwork is no activity on it.
      if (total.placed > 0) totals.set(target.templateId, total)
      if (misses.pixels.length > 0) missed.set(target.templateId, misses)
    }
    ingestTimings.record('paint', 'classify', performance.now() - classifyStartedAt)
  }

  const counters: CounterDelta[] = []
  const contributions: ContributionDelta[] = []
  const painterBuckets: PainterTelemetryBucket[] = []
  // The painter's bucket lands at whichever ladder tier its window has already reached, so a
  // report that arrives after the fold still reads at once instead of hiding under a coarser row.
  const painterResolution = painterBucketResolution(event.ts, seconds(Math.floor(seenAt / 1_000)))
  for (const [templateId, total] of totals) {
    counters.push({ templateId, occurredAt: event.ts, ...total })
    contributions.push({
      templateId,
      wplaceUserId: event.wplaceUserId,
      day: dayOf(event.ts),
      reportedWithToken: reporterTokenHash,
      reportedByUserId: event.wplaceUserId,
      ...total,
    })
    painterBuckets.push({
      templateId,
      wplaceUserId: event.wplaceUserId,
      resolution: painterResolution,
      bucketStart: seconds(Math.floor(event.ts / painterResolution) * painterResolution),
      ...total,
    })
  }
  // A paint dated ahead of its receipt would outlive the misses' retention, which counts from the
  // paint; the counters refuse such a paint too, so it keeps nothing to rescore.
  const future = event.ts > Math.floor(seenAt / 1_000) + COUNTER_GRACE_SECONDS
  const misses = (future ? [] : [...missed]).flatMap(
    ([templateId, { versionId, pixels }]): PaintMiss[] =>
      Array.from({ length: Math.ceil(pixels.length / MISSED_PIXELS_PER_ROW) }, (_, part) => ({
        templateId,
        eventId: event.eventId,
        part,
        versionId,
        wplaceUserId: event.wplaceUserId,
        reportedWithToken: reporterTokenHash,
        occurredAt: event.ts,
        painterResolution,
        pixels: pixels.slice(part * MISSED_PIXELS_PER_ROW, (part + 1) * MISSED_PIXELS_PER_ROW),
      })),
  )
  const application = await ingestTimings.timed('paint', 'apply', () =>
    ports.sql.applyPaintEvent(
      event.eventId,
      event.wplaceUserId,
      event.displayName,
      seenAt,
      { counters, contributions, painterBuckets },
      misses,
    ),
  )
  if (application.accounting === null) return 'duplicate'
  const accounting = application.accounting
  await ingestTimings.timed('paint', 'counters', () =>
    ports.counters.record(accounting.counters, event.eventId),
  )
  if (application.applied && misses.length > 0) {
    // A version published while this paint was scored may have rescored before these misses
    // existed. Rescoring here covers that; the gc job retries a rescore that fails.
    // The paint has spent much of its invocation's query budget already, so the rescore gets a
    // small share of what is left; what it cannot reach stays owed to the gc job.
    const budget = { left: PAINT_RESCORE_STATEMENTS }
    const heads = await ports.sql.readTemplateHeads([...missed.keys()])
    for (const { id, currentVersionId } of heads)
      if (currentVersionId !== null && currentVersionId !== missed.get(id)?.versionId)
        await bestEffort(() => rescorePaintMisses(ports, id, budget))
  }
  return application.applied ? 'recorded' : 'duplicate'
}

/**
 * Classify one fully accepted paint against server-owned template chunks and the tile's latest
 * canvas, applying counters and contributions retry-safely by event id.
 */
export const recordPaint = (
  event: PaintEvent,
  reporterTokenHash: string,
  includeUnpublished: boolean,
): Effect.Effect<
  'duplicate' | 'partial' | 'recorded',
  StorageError,
  BlobStoreService | CounterStoreService | SqlStoreService | StatusReadModelService
> =>
  Effect.gen(function* () {
    const blobs = yield* BlobStoreService
    const counters = yield* CounterStoreService
    const sql = yield* SqlStoreService
    const statusReadModel = yield* StatusReadModelService
    const result = yield* storage('recordPaint', () =>
      recordPaintPromise({ blobs, counters, sql }, event, reporterTokenHash, includeUnpublished),
    )
    if (result === 'recorded') {
      yield* Effect.promise(() =>
        bestEffort(() => statusReadModel.notifyDashboardChange(event.season)),
      )
    }
    return result
  })
