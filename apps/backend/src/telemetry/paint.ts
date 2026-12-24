import {
  COUNTER_GRACE_SECONDS,
  decodeMismatchMask,
  millis,
  mismatchClassAt,
  type PaintEvent,
  paletteIndexFromWplace,
  seconds,
  TRANSPARENT_INDEX,
  tileKey,
  WRONG,
} from '@caelestis/shared'
import { Effect } from 'effect'
import { IDS_PER_STATEMENT } from '../db/d1-limits.js'
import { ingestTimings } from '../metrics/ingest-timing.js'
import type { BlobStore } from '../ports/index.js'
import {
  BlobStoreService,
  SqlStoreService,
  StatusReadModelService,
} from '../runtime/backend-runtime.js'
import { type StorageError, storage } from '../runtime/errors.js'
import { bestEffort } from '../status-read-model/port.js'
import type { TemplateStore } from '../templates/store.js'
import type { TileBlobStore } from './blobs/store.js'
import { readClassificationMask, readTargetChunk } from './classification.js'
import { type PainterTelemetryBucket, painterBucketResolution } from './history/ladder.js'
import type { HistoryStore, MissedPixel, PaintMiss } from './history/store.js'
import { rescorePaintMisses } from './rescore.js'
import type { PaintTarget, TileStore } from './tiles/store.js'

/** Statements a paint may spend rescoring a template whose version changed while it was scored. */
const PAINT_RESCORE_STATEMENTS = 12

/** Pixels per stored miss row: about 130 kB of JSON, far below D1's 2 MB value limit. */
const MISSED_PIXELS_PER_ROW = 4_096

/**
 * How many of a target's correctly painted pixels the tile's latest canvas shows in a wrong colour,
 * from the mismatch mask kept for that canvas. A canvas nobody reported yet, or one without a mask
 * or image, says nothing about what was there, so it counts no repairs.
 */
const countRepairs = async (
  ports: Parameters<typeof readClassificationMask>[0],
  target: PaintTarget,
  pixels: readonly { readonly x: number; readonly y: number }[],
): Promise<number> => {
  const { canvasHash, blobKey } = target
  if (canvasHash === null || pixels.length === 0) return 0
  const bytes = await ingestTimings.timed('paint', 'latestTile', () =>
    readClassificationMask(ports, target, canvasHash, blobKey),
  )
  const mask = bytes === null ? null : decodeMismatchMask(bytes)
  if (mask === null) {
    ingestTimings.count('repairs.unknown')
    return 0
  }
  return pixels.filter(({ x, y }) => mismatchClassAt(mask, x, y) === WRONG).length
}

const recordPaintPromise = async (
  ports: {
    readonly blobs: BlobStore
    readonly sql: HistoryStore & TemplateStore & TileStore & TileBlobStore
  },
  event: PaintEvent,
  reporterTokenHash: string,
  includeUnpublished: boolean,
): Promise<'duplicate' | 'partial' | 'recorded'> => {
  const seenAt = millis(Date.now())
  const submitted = event.tiles.reduce((total, tile) => total + tile.pixels.x.length, 0)
  const now = seconds(Math.floor(seenAt / 1_000))
  if (event.painted !== submitted || event.ts > now + COUNTER_GRACE_SECONDS) {
    const applied = await ports.sql.applyPaintEvent(
      event.eventId,
      event.wplaceUserId,
      event.displayName,
      seenAt,
      { reporterTokenHash, painterBuckets: [] },
    )
    return applied ? 'partial' : 'duplicate'
  }

  const totals = new Map<string, { placed: number; correct: number; repairs: number }>()
  /** Each template's uncredited pixels, and the version that left them uncredited. */
  const missed = new Map<string, { versionId: string; pixels: MissedPixel[] }>()
  const artwork = await ingestTimings.timed('paint', 'targets', () =>
    ports.sql.listPaintTargets(event.season, event.tiles, includeUnpublished),
  )
  const byTile = new Map<string, PaintTarget[]>()
  for (const target of artwork) {
    const key = tileKey({ x: target.tileX, y: target.tileY })
    const targets = byTile.get(key) ?? []
    targets.push(target)
    byTile.set(key, targets)
  }
  for (const paintedTile of event.tiles) {
    const targets = byTile.get(tileKey(paintedTile)) ?? []
    const classifyStartedAt = performance.now()
    for (const target of targets) {
      const chunk = await readTargetChunk(ports, target)
      if (chunk === null) continue
      const { rect, indices } = chunk
      const total = totals.get(target.templateId) ?? { placed: 0, correct: 0, repairs: 0 }
      const misses = missed.get(target.templateId) ?? { versionId: target.versionId, pixels: [] }
      const placedRight: { readonly x: number; readonly y: number }[] = []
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
          if (painted !== TRANSPARENT_INDEX)
            misses.pixels.push([paintedTile.x, paintedTile.y, x, y, painted, 0])
          continue
        }
        total.placed++
        if (painted !== wanted) {
          misses.pixels.push([paintedTile.x, paintedTile.y, x, y, painted, 1])
          continue
        }
        placedRight.push({ x, y })
      }
      total.correct += placedRight.length
      total.repairs += await countRepairs(ports, target, placedRight)
      // A paint that placed nothing on this template's artwork is no activity on it.
      if (total.placed > 0) totals.set(target.templateId, total)
      if (misses.pixels.length > 0) missed.set(target.templateId, misses)
    }
    ingestTimings.record('paint', 'classify', performance.now() - classifyStartedAt)
  }

  const painterBuckets: PainterTelemetryBucket[] = []
  const painterResolution = await ports.sql.paintResolution(
    event.ts,
    painterBucketResolution(event.ts, now),
  )
  for (const [templateId, total] of totals) {
    painterBuckets.push({
      templateId,
      wplaceUserId: event.wplaceUserId,
      resolution: painterResolution,
      bucketStart: seconds(Math.floor(event.ts / painterResolution) * painterResolution),
      ...total,
    })
  }
  const misses = [...missed].flatMap(([templateId, { versionId, pixels }]): PaintMiss[] =>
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
  const applied = await ingestTimings.timed('paint', 'apply', () =>
    ports.sql.applyPaintEvent(
      event.eventId,
      event.wplaceUserId,
      event.displayName,
      seenAt,
      { reporterTokenHash, occurredAt: event.ts, painterBuckets },
      misses,
    ),
  )
  if (!applied) return 'duplicate'
  if (misses.length > 0) {
    // A version published while this paint was scored may have rescored before these misses
    // existed. Rescoring here covers that; the hourly job retries a rescore that fails.
    // The paint has spent much of its invocation's query budget already, so the rescore gets a
    // small share of what is left; what it cannot reach stays owed to the hourly job.
    const budget = { left: PAINT_RESCORE_STATEMENTS }
    const heads = await ports.sql.readTemplateHeads([...missed.keys()].slice(0, IDS_PER_STATEMENT))
    for (const { id, currentVersionId } of heads)
      if (currentVersionId !== null && currentVersionId !== missed.get(id)?.versionId)
        await bestEffort(() => rescorePaintMisses(ports, id, budget))
  }
  return 'recorded'
}

/**
 * Classify one fully accepted paint against server-owned template chunks and the tile's latest
 * canvas, crediting each painter once by event id.
 */
export const recordPaint = (
  event: PaintEvent,
  reporterTokenHash: string,
  includeUnpublished: boolean,
): Effect.Effect<
  'duplicate' | 'partial' | 'recorded',
  StorageError,
  BlobStoreService | SqlStoreService | StatusReadModelService
> =>
  Effect.gen(function* () {
    const blobs = yield* BlobStoreService
    const sql = yield* SqlStoreService
    const statusReadModel = yield* StatusReadModelService
    const result = yield* storage('recordPaint', () =>
      recordPaintPromise({ blobs, sql }, event, reporterTokenHash, includeUnpublished),
    )
    if (result === 'recorded') {
      yield* Effect.promise(() =>
        bestEffort(() => statusReadModel.notifyDashboardChange(event.season)),
      )
    }
    return result
  })
