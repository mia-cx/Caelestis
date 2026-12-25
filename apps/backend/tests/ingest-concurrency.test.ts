import {
  encodeIndexedPng,
  millis,
  seconds,
  sha256Hex,
  TRANSPARENT_INDEX,
  uuidV7,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { expect, it } from 'vitest'
import { MemoryBlobStore } from '../src/adapters/memory/memory-blob-store.js'
import { relationalSqlStore } from '../src/adapters/relational-sql-store.js'
import { openMemoryStores } from '../src/node/memory-stores.js'
import type { SqlStore } from '../src/ports/sql-store.js'
import { createBackendRuntime, makeBackendContext } from '../src/runtime/backend-runtime.js'
import { offerTiles, type TileMetadata, uploadTile } from '../src/telemetry/ingest.js'
import { RelationalTileStore } from '../src/telemetry/tiles/relational.js'

const seed = async (sql: SqlStore, blobs: MemoryBlobStore) => {
  const at = Math.floor(Date.now() / 1000) - 10
  const chunk = await encodeIndexedPng(2, 1, new Uint8Array([1, 1]))
  const chunkHash = await sha256Hex(chunk)
  await blobs.put('chunks', chunkHash, chunk)
  const row = await encodeIndexedPng(1000, 1, new Uint8Array(1000).fill(1))
  const rowHash = await sha256Hex(row)
  await blobs.put('chunks', rowHash, row)
  await sql.createTemplate({
    templateId: uuidV7(),
    versionId: uuidV7(),
    surface: WORLD_TEMPLATE_SURFACE,
    season: 3,
    nodeId: null,
    name: 'Concurrent ingest',
    createdWithToken: 'a'.repeat(64),
    createdByUserId: null,
    createdAt: millis(at * 1000),
    bbox: { minX: 0, minY: 0, maxX: 5002, maxY: 1 },
    totalPixels: 5_002,
    chunks: Array.from({ length: 6 }, (_, x) => ({
      tileX: x,
      tileY: 0,
      hash: x === 5 ? chunkHash : rowHash,
    })),
  })
  const pixels = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  pixels.set([1, 2])
  const bytes = await encodeIndexedPng(1000, 1000, pixels)
  const hash = await sha256Hex(bytes)
  const metadata = (reporter: number, x = 0): TileMetadata => ({
    season: 3,
    tile: { x, y: 0 },
    hash,
    observedAt: seconds(at + reporter),
    includeUnpublished: true,
    tokenHash: String(reporter).padStart(64, '0'),
    wplaceUserId: reporter,
    displayName: `Reporter ${reporter}`,
  })
  const history = (x = 0) =>
    sql.readTileHistory({
      season: 3,
      tile: { x, y: 0 },
      resolution: 0,
      fromSeconds: seconds(at),
      toSeconds: seconds(at + 10),
    })
  return { bytes, hash, metadata, history }
}

it('stores one mask for reporters who upload the same canvas at the same moment, and records both', async () => {
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  let maskWrites = 0
  class DelayedObjects extends MemoryBlobStore {
    override async put(...args: Parameters<MemoryBlobStore['put']>) {
      if (args[0] === 'derived') {
        maskWrites++
        entered.resolve()
        await gate.promise
      }
      return super.put(...args)
    }
  }
  const opened = await openMemoryStores()
  const pending: Promise<unknown>[] = []
  try {
    const { sql } = opened
    const blobs = new DelayedObjects()
    const { bytes, metadata, history } = await seed(sql, blobs)
    const runtime = createBackendRuntime(makeBackendContext(blobs, sql))
    pending.push(runtime.run(uploadTile(metadata(1), bytes)))
    pending.push(runtime.run(uploadTile(metadata(2), bytes)))
    await entered.promise
    // Neither report counts before the mask that explains it is stored.
    expect(await history()).toEqual([])
    gate.resolve()
    await Promise.all(pending)
    expect(maskWrites).toBe(1)
    expect(await history()).toHaveLength(2)
  } finally {
    gate.resolve()
    await Promise.allSettled(pending)
    await opened.close()
  }
})

it('settles started offers before reporting batch failure and never starts queued offers', async () => {
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const started = new Set<number>()
  let delaying = false
  class FailingTargets extends RelationalTileStore {
    override async listTelemetryTargets(
      ...args: Parameters<RelationalTileStore['listTelemetryTargets']>
    ) {
      if (delaying) {
        const x = args[1].x
        started.add(x)
        if (started.size === 4) entered.resolve()
        if (x === 0) throw new Error('targets unavailable')
        await gate.promise
      }
      return super.listTelemetryTargets(...args)
    }
  }
  const opened = await openMemoryStores({
    sql: (connection) => relationalSqlStore(connection, { tiles: FailingTargets }),
  })
  let batch: Promise<unknown> | undefined
  try {
    const { sql, blobs } = opened
    const { bytes, metadata, history } = await seed(sql, blobs)
    const runtime = createBackendRuntime(makeBackendContext(blobs, sql))
    // Every tile showed the offered canvas once and another since, so each offer enters ingestion.
    const tiles = [0, 1, 2, 3, 4, 5]
    for (const x of tiles) await runtime.run(uploadTile(metadata(1, x), bytes))
    const newerPixels = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
    newerPixels.set([2, 2])
    const newer = await encodeIndexedPng(1000, 1000, newerPixels)
    const newerHash = await sha256Hex(newer)
    for (const x of tiles)
      await runtime.run(uploadTile({ ...metadata(2, x), hash: newerHash }, newer))
    delaying = true
    let settled = false
    batch = runtime
      .run(
        offerTiles({
          season: 3,
          reporter: metadata(3),
          includeUnpublished: true,
          offers: Array.from({ length: 6 }, (_, x) => ({
            tile: `${x}/0`,
            sha256: metadata(3).hash,
            ts: metadata(3).observedAt,
          })),
        }),
      )
      .then(
        () => {
          throw new Error('Expected failed batch')
        },
        async (error: unknown) => {
          settled = true
          // The batch cannot return failure until every started observation has committed.
          for (const x of [1, 2, 3]) expect(await history(x)).toHaveLength(3)
          return error
        },
      )
    await entered.promise
    expect(settled).toBe(false)
    gate.resolve()
    expect(await batch).toMatchObject({ operation: 'offerTile' })
    expect([...started].sort()).toEqual([0, 1, 2, 3])
    for (const x of [4, 5]) expect(await history(x)).toHaveLength(2)
  } finally {
    gate.resolve()
    await Promise.allSettled(batch ? [batch] : [])
    await opened.close()
  }
})
