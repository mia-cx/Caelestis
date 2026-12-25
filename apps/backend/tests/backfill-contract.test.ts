import {
  type ArchiveSnapshot,
  encodeIndexedPng,
  millis,
  seconds,
  TILE_SIZE,
  type TileCoord,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { MemoryBlobStore } from '../src/adapters/memory/memory-blob-store.js'
import { TemplateBackfill } from '../src/backfill/import.js'
import { type ArchiveSource, UnreadableTileError } from '../src/backfill/port.js'
import { MuseumArchive } from '../src/museum/archive.js'
import { openMemoryDatabase, seedTileObservation } from '../src/node/memory-stores.js'
import { MemoryBackfillStorage } from '../src/testing.js'
import { museumFetch, publishMuseum, snapshotMs, tilePixels } from './support/museum.js'

const templateId = '01890f3e-7b2c-7abc-8def-012345678901'
const versionId = '01890f3e-7b2c-7abc-8def-012345678902'
const template = { kind: 'template', id: templateId } as const
const chunkHash = 'a'.repeat(64)
const snapshot = { id: 1, at: 100 } satisfies ArchiveSnapshot

/** An importer over one template: `width` correct pixels of colour 1, across a tile border if 2. */
const createImporter = async (
  archive: ArchiveSource,
  now: () => number = () => 200_000,
  width: 1 | 2 = 1,
) => {
  const { sql } = openMemoryDatabase()
  const blobs = new MemoryBlobStore()
  await blobs.put('chunks', chunkHash, await encodeIndexedPng(1, 1, new Uint8Array([1])))
  await sql.createTemplate({
    templateId,
    versionId,
    surface: WORLD_TEMPLATE_SURFACE,
    season: 0,
    nodeId: null,
    name: 'Archive mural',
    createdWithToken: 'b'.repeat(64),
    createdByUserId: null,
    createdAt: millis(1),
    bbox:
      width === 1
        ? { minX: 0, minY: 0, maxX: 1, maxY: 1 }
        : { minX: 999, minY: 0, maxX: 1_001, maxY: 1 },
    totalPixels: width,
    chunks: Array.from({ length: width }, (_, x) => ({ tileX: x, tileY: 0, hash: chunkHash })),
  })
  const storage = new MemoryBackfillStorage()
  return {
    importer: new TemplateBackfill(storage, sql, blobs, archive, now),
    storage,
    sql,
    blobs,
  }
}

const nextVersionId = '01890f3e-7b2c-7abc-8def-012345678903'

/** The version an update from the canvas adds: the same tile, `width` pixels wide. */
const addNextVersion = (sql: Awaited<ReturnType<typeof createImporter>>['sql'], width: number) =>
  sql.addTemplateVersion({
    templateId,
    versionId: nextVersionId,
    surface: WORLD_TEMPLATE_SURFACE,
    createdWithToken: 'b'.repeat(64),
    createdByUserId: null,
    createdAt: millis(2),
    bbox: { minX: 0, minY: 0, maxX: width, maxY: 1 },
    totalPixels: width,
    chunks: [{ tileX: 0, tileY: 0, hash: chunkHash }],
  })

describe('template backfill contract', () => {
  it('does not start archive work after cancellation', async () => {
    let reads = 0
    const { importer } = await createImporter({
      snapshots: async () => [snapshot],
      tile: async () => {
        reads++
        return new Uint8Array(1_000_000).fill(1)
      },
    })

    await importer.start(template, [versionId], snapshot.id)
    await importer.cancel()
    await importer.step()

    expect(reads).toBe(0)
    expect(await importer.job()).toMatchObject({ status: 'cancelled', completed: 0 })
  })

  it('resumes persisted progress without fetching or crediting completed snapshots again', async () => {
    const reads: string[] = []
    const archive: ArchiveSource = {
      snapshots: async () => [snapshot, { id: 2, at: 150 }],
      tile: async (id, tile) => {
        reads.push(`${id}:${tile.x}/${tile.y}`)
        return new Uint8Array(1_000_000).fill(id)
      },
    }
    const { importer, storage, sql, blobs } = await createImporter(archive, undefined, 2)
    const job = await importer.start(template, [versionId], snapshot.id)
    await importer.step()
    expect(await importer.job()).toMatchObject({ status: 'running', completed: 2 })

    const resumed = new TemplateBackfill(storage, sql, blobs, archive, () => 200_000)
    await resumed.step()
    await resumed.step()
    expect(reads).toEqual(['1:0/0', '2:0/0', '1:1/0', '2:1/0'])
    expect(await resumed.job()).toMatchObject({
      status: 'completed',
      imported: job.total,
      failed: 0,
    })
    expect((await resumed.history(versionId)).samples).toMatchObject([
      { snapshotId: 1, correct: 2, mismatched: 0, total: 2 },
      { snapshotId: 2, correct: 0, mismatched: 2, total: 2 },
    ])
    // Counts and nothing else: no image, and nothing for each tile read.
    expect((await blobs.list('archives', { limit: 10 })).keys).toEqual([])
    expect([...(await storage.list({ prefix: '' })).keys()].sort()).toEqual([
      `basis:${versionId}`,
      'job',
      'plan',
      `sample:${versionId}:0000000001`,
      `sample:${versionId}:0000000002`,
    ])
    // Importing again finds every snapshot counted.
    await resumed.start(template, [versionId], snapshot.id)
    await resumed.step()
    expect(reads).toHaveLength(job.total)
    expect(await resumed.job()).toMatchObject({ status: 'completed', skipped: job.total })
  })

  it('downloads each tile once for a run of snapshots', async () => {
    const week = 24 * 7 * 20
    const states = (colour: number) =>
      [
        [snapshotMs(week), tilePixels(colour)],
        [snapshotMs(week + 24), tilePixels(colour, { 0: 1 })],
      ] as const
    const files = await publishMuseum({
      dailyArchives: {
        startMs: snapshotMs(week),
        endMs: snapshotMs(week + 24),
        tiles: [0, 1].map((x) => ({ tile: { x, y: 0 }, segments: [states(x + 5)] })),
      },
      recording: { startMs: snapshotMs(week + 48), endMs: snapshotMs(week + 48), tiles: [] },
    })
    const { fetch, requests } = museumFetch(() => files)
    const { importer } = await createImporter(
      new MuseumArchive('https://museum.test', fetch),
      () => snapshotMs(week + 72),
      2,
    )
    const job = await importer.start(template, [versionId], week)
    for (let step = 0; step < job.total; step++) await importer.step()
    // The recording has one watched hour, and saw neither tile in it.
    expect(await importer.job()).toMatchObject({ status: 'completed', imported: 4, skipped: 2 })
    expect((await importer.history(versionId)).samples).toMatchObject([
      { snapshotId: week, correct: 0 },
      // The right half's one pixel is at the tile's start, the left half's at its end.
      { snapshotId: week + 24, correct: 1 },
      { snapshotId: week + 48, correct: null },
    ])
    // Two parts for each tile's one segment, and the index they share.
    expect(requests.filter((path) => path.includes('/packs/'))).toHaveLength(2 * 2 + 1)
  })

  it('reads the other tiles while one waits out an outage, then fills in its progress', async () => {
    let now = 200_000
    let down = true
    const reads: string[] = []
    const { importer, storage } = await createImporter(
      {
        snapshots: async () => [snapshot, { id: 2, at: 150 }],
        tile: async (id, tile) => {
          reads.push(`${id}:${tile.x}/${tile.y}`)
          if (down && id === 1 && tile.x === 0 && tile.y === 0) throw new Error('HTTP 502')
          return new Uint8Array(1_000_000).fill(1)
        },
      },
      () => now,
      2,
    )
    const job = await importer.start(template, [versionId], snapshot.id)
    for (let step = 0; step < job.total; step++) await importer.step()
    expect(new Set(reads).size).toBe(job.total)
    expect(await importer.job()).toMatchObject({
      status: 'running',
      completed: job.total - 1,
      failed: 0,
      error: null,
    })
    expect((await importer.history(versionId)).samples).toMatchObject([
      { snapshotId: 1, correct: null },
      { snapshotId: 2, correct: 2 },
    ])

    // Nothing is left to read before the tile's next try, whose wakeup is set.
    await importer.step()
    expect(reads).toHaveLength(job.total)
    down = false
    now = (await storage.getAlarm()) ?? 0
    await importer.step()
    expect(await importer.job()).toMatchObject({ status: 'completed', imported: job.total })
    expect((await importer.history(versionId)).samples).toMatchObject([
      { snapshotId: 1, correct: 2 },
      { snapshotId: 2, correct: 2 },
    ])
  })

  it.each([
    ['keeps failing', () => new Error('HTTP 502'), 4],
    ['can never read', () => new UnreadableTileError('Damaged.'), 1],
  ])('fails a tile that %s, and a second import reads only that one', async (_, failure, tries) => {
    let now = 200_000
    let broken = true
    const reads: string[] = []
    const { importer, storage } = await createImporter(
      {
        snapshots: async () => [snapshot],
        tile: async (_id, tile) => {
          reads.push(`${tile.x}/${tile.y}`)
          if (broken && tile.x === 0 && tile.y === 0) throw failure()
          return new Uint8Array(1_000_000).fill(1)
        },
      },
      () => now,
    )
    const run = async () => {
      while ((await importer.job())?.status === 'running') {
        await importer.step()
        now = (await storage.getAlarm()) ?? now
      }
    }
    const job = await importer.start(template, [versionId], snapshot.id)
    await run()
    expect(reads.filter((read) => read === '0/0')).toHaveLength(tries)
    expect(await importer.job()).toMatchObject({
      status: 'failed',
      imported: job.total - 1,
      failed: 1,
      error: failure().message,
    })

    broken = false
    reads.length = 0
    await importer.start(template, [versionId], snapshot.id)
    await run()
    expect(reads).toEqual(['0/0'])
    expect(await importer.job()).toMatchObject({ status: 'completed', failed: 0 })
    expect((await importer.history(versionId)).samples).toMatchObject([{ correct: 1 }])
  })

  it('waits for the archive instead of trying every tile against an outage', async () => {
    const reads = new Set<string>()
    const { importer } = await createImporter({
      snapshots: async () => Array.from({ length: 100 }, (_, id) => ({ id, at: id })),
      tile: async (id, tile) => {
        reads.add(`${id}:${tile.x}/${tile.y}`)
        throw new Error('HTTP 502')
      },
    })
    await importer.start(template, [versionId], 0)
    for (let step = 0; step < 100; step++) await importer.step()
    expect(reads.size).toBeLessThan(100)
    expect(await importer.job()).toMatchObject({ status: 'running', completed: 0, failed: 0 })
  })

  it('fills in snapshots whose tile answers again before the others in their run are read', async () => {
    let now = 200_000
    let down = true
    let reads = 0
    const { importer, storage } = await createImporter(
      {
        snapshots: async () => Array.from({ length: 60 }, (_, id) => ({ id, at: id })),
        tile: async () => {
          reads++
          if (down) throw new Error('HTTP 502')
          return new Uint8Array(1_000_000).fill(1)
        },
      },
      () => now,
    )
    const run = async () => {
      while ((await importer.job())?.status === 'running') {
        await importer.step()
        now = (await storage.getAlarm()) ?? now
      }
    }
    await importer.start(template, [versionId], 0)
    // So many wait that the import stops short of its last snapshots.
    for (let step = 0; step < 4; step++) await importer.step()
    expect(reads).toBeLessThan(60)
    down = false
    await run()
    expect(await importer.job()).toMatchObject({ status: 'completed', imported: 60, to: 59 })
    const { samples } = await importer.history(versionId)
    expect(samples.map(({ correct }) => correct)).toEqual(Array.from({ length: 60 }, () => 1))

    // Another import finds nothing left to read, and covers the same days.
    reads = 0
    await importer.start(template, [versionId], 0)
    await run()
    expect(reads).toBe(0)
    expect(await importer.job()).toMatchObject({ status: 'completed', from: 0, to: 59 })
  })

  it('keeps what a wakeup did before the archive turned slow', async () => {
    let now = 200_000
    let reads = 0
    const { importer } = await createImporter(
      {
        snapshots: async () => Array.from({ length: 10 }, (_, id) => ({ id, at: id })),
        tile: async () => {
          reads++
          if (reads < 3) return new Uint8Array(1_000_000).fill(1)
          now += 20_000
          throw new Error('The operation timed out.')
        },
      },
      () => now,
    )
    await importer.start(template, [versionId], 0)
    await importer.step()
    // A second slow read would outlast the 30 seconds a wakeup has.
    expect(reads).toBe(3)
    expect(await importer.job()).toMatchObject({ status: 'running', completed: 2 })
  })

  it('keeps the samples of snapshots every tile has seen when a job stops part-way through a week', async () => {
    const { importer } = await createImporter(
      {
        snapshots: async () => Array.from({ length: 30 }, (_, id) => ({ id, at: id })),
        tile: async () => new Uint8Array(1_000_000).fill(1),
      },
      undefined,
      2,
    )
    await importer.start(template, [versionId], 0)
    // A wakeup reads a day of one tile: 24 and 6 of the first tile, then 24 of the second.
    for (let step = 0; step < 3; step++) await importer.step()
    await importer.cancel()
    const { samples } = await importer.history(versionId)
    expect(samples.map(({ snapshotId }) => snapshotId)).toEqual(
      Array.from({ length: 24 }, (_, id) => id),
    )
    expect(samples.every(({ correct }) => correct === 2)).toBe(true)
  })

  it('finishes earlier snapshots on every tile when native history starts part-way through a week', async () => {
    const archive: ArchiveSource = {
      snapshots: async () => [snapshot, { id: 2, at: 150 }],
      tile: async (id) => new Uint8Array(1_000_000).fill(id),
    }
    const { importer, sql } = await createImporter(archive, undefined, 2)
    await importer.start(template, [versionId], snapshot.id)
    await importer.step()
    // A reporter's delayed upload lands between the two snapshots.
    await seedTileObservation(sql, {
      season: 0,
      tile: { x: 0, y: 0 },
      hash: 'c'.repeat(64),
      observedAt: millis(150_000),
      reportedAt: seconds(150),
      reportedWithToken: 'd'.repeat(64),
      reportedByUserId: 42,
    })
    await importer.step()
    const done = await importer.job()
    expect(done).toMatchObject({ status: 'completed', imported: 3, skipped: 1 })
    expect((await importer.history(versionId)).samples).toMatchObject([
      { snapshotId: 1, correct: 2, mismatched: 0 },
    ])
  })

  it('takes over an import the previous release was running', async () => {
    const snapshots = [snapshot, { id: 2, at: 150 }, { id: 200, at: 160 }]
    const reads: string[] = []
    const { importer, storage, blobs } = await createImporter(
      {
        snapshots: async () => snapshots,
        tile: async (id, tile) => {
          reads.push(`${id}:${tile.x}/${tile.y}`)
          return new Uint8Array(1_000_000).fill(id === 2 ? 2 : 1)
        },
      },
      undefined,
      2,
    )
    const job = await importer.start(template, [versionId], snapshot.id)
    if (!('basis' in job)) throw new Error('Expected a template import')
    // It read the canvas around the artwork as well, a tile at a time, and stored each tile's
    // counts and image. The first week is over but for one tile that waits for another try.
    const tiles = [2_047, 0, 1, 2].map((x) => ({ x, y: 0 }))
    await storage.put('plan', {
      jobId: job.id,
      snapshots,
      tiles,
      weekly: true,
      bases: [job.basis],
    })
    await storage.put('job', {
      summary: { ...job, total: 12, completed: 8, imported: 6, skipped: 1, failed: 1 },
      runs: { [versionId]: { first: 2, correct: [0], mismatched: [0], incomplete: [false] } },
      reached: 160,
      reachedStep: 9,
      waiting: [{ step: 4, tries: 1, due: 300_000 }],
    })
    const frame = { at: 150, snapshotId: 2, hash: 'e'.repeat(64), correct: 0, mismatched: 1 }
    await blobs.put('archives', frame.hash, new Uint8Array([1]))
    await storage.put(`tile:${versionId}:0/0:0000000002`, frame)
    await storage.put(`sample:${versionId}:0000000001`, {
      at: 100,
      snapshotId: 1,
      correct: null,
      mismatched: null,
      total: 2,
    })
    await storage.put(`sample:${versionId}:0000000002`, {
      at: 150,
      snapshotId: 2,
      correct: 0,
      mismatched: 2,
      total: 2,
    })

    while ((await importer.job())?.status === 'running') await importer.step()
    const done = await importer.job()
    expect(done).toMatchObject({ status: 'completed', completed: 12, failed: 0 })
    expect((done?.imported ?? 0) + (done?.skipped ?? 0)).toBe(12)
    // The snapshot it had counted isn't read again.
    expect(reads).toEqual(['1:0/0', '1:1/0', '200:0/0', '200:1/0'])
    expect((await importer.history(versionId)).samples).toMatchObject([
      { snapshotId: 1, correct: 2, mismatched: 0 },
      { snapshotId: 2, correct: 0, mismatched: 2 },
      { snapshotId: 200, correct: 2, mismatched: 0 },
    ])
    // The images it stored stay, and dashboards that play them still can.
    expect((await importer.history(versionId, { x: 0, y: 0 })).frames).toEqual([
      { at: 150, snapshotId: 2, hash: frame.hash },
    ])
    expect(await blobs.get('archives', frame.hash)).not.toBeNull()
  })

  it('refuses an import too large to finish in a day, saying what to do', async () => {
    const { importer, sql } = await createImporter({
      snapshots: async () => Array.from({ length: 12_501 }, (_, id) => ({ id, at: 1 })),
      tile: async () => null,
    })
    await sql.addTemplateVersion({
      templateId,
      versionId: nextVersionId,
      surface: WORLD_TEMPLATE_SURFACE,
      createdWithToken: 'b'.repeat(64),
      createdByUserId: null,
      createdAt: millis(2),
      bbox: { minX: 0, minY: 0, maxX: 20_000, maxY: 20_000 },
      totalPixels: 400_000_000,
      chunks: Array.from({ length: 400 }, (_, at) => ({
        tileX: at % 20,
        tileY: Math.floor(at / 20),
        hash: chunkHash,
      })),
    })
    await expect(importer.start(template, [nextVersionId], 0)).rejects.toThrow(
      'This would read 5,000,400 tiles, more than the 5,000,000 one import may. Pick a later day.',
    )
    expect(await importer.job()).toBeNull()
  })

  it('finishes a job persisted with its plan inline, as before plans had their own key', async () => {
    const archive: ArchiveSource = {
      snapshots: async () => [snapshot, { id: 2, at: 150 }],
      tile: async (id) => new Uint8Array(1_000_000).fill(id),
    }
    const { importer, storage, sql, blobs } = await createImporter(archive)
    const job = await importer.start(template, [versionId], snapshot.id)
    const plan = await storage.get<{ snapshots: unknown; tiles: unknown }>('plan')
    const progress = await storage.get<Record<string, unknown>>('job')
    await storage.delete(['plan'])
    const { reachedStep: _reached, sums: _sums, ...released } = progress ?? {}
    await storage.put('job', { ...released, snapshots: plan?.snapshots, tiles: plan?.tiles })

    const resumed = new TemplateBackfill(storage, sql, blobs, archive, () => 200_000)
    for (let step = 0; step < job.total; step++) await resumed.step()
    expect(await resumed.job()).toMatchObject({ status: 'completed', imported: job.total })
    expect((await resumed.history(versionId)).samples).toHaveLength(2)
  })

  it('keeps imported history readable through a later version of the template', async () => {
    const archive: ArchiveSource = {
      snapshots: async () => [snapshot],
      tile: async () => new Uint8Array(1_000_000).fill(1),
    }
    const { importer, sql } = await createImporter(archive)
    const job = await importer.start(template, [versionId], snapshot.id)
    for (let step = 0; step < job.total; step++) await importer.step()
    // Updating the template from the canvas adds a version that no backfill has scored.
    await addNextVersion(sql, 2)

    const earlier = {
      basis: { versionId, total: 1 },
      samples: [{ snapshotId: snapshot.id, correct: 1, mismatched: 0, total: 1 }],
    }
    expect(await importer.history(nextVersionId)).toMatchObject(earlier)

    // A backfill of the new version that stops before importing anything leaves the earlier one shown.
    await importer.start(template, [nextVersionId], snapshot.id)
    await importer.cancel()
    expect(await importer.history(nextVersionId)).toMatchObject(earlier)
  })

  it('names the area of every import a version reads, so a moved artwork keeps its old tiles', async () => {
    const { importer, sql } = await createImporter({
      snapshots: async () => [snapshot],
      tile: async () => new Uint8Array(1_000_000).fill(1),
    })
    const first = await importer.start(template, [versionId], snapshot.id)
    for (let step = 0; step < first.total; step++) await importer.step()
    await addNextVersion(sql, 2)
    const second = await importer.start(template, [nextVersionId], snapshot.id)
    for (let step = 0; step < second.total; step++) await importer.step()

    const earlier = { minX: 0, minY: 0, maxX: 1, maxY: 1 }
    expect((await importer.history(nextVersionId)).areas).toEqual([
      earlier,
      { minX: 0, minY: 0, maxX: 2, maxY: 1 },
    ])
    expect((await importer.history(versionId, { x: 0, y: 0 })).areas).toEqual([earlier])
  })

  it('keeps the earlier import at every snapshot a newer one has not reached', async () => {
    const { importer, sql } = await createImporter(
      {
        snapshots: async () => Array.from({ length: 30 }, (_, id) => ({ id, at: id })),
        tile: async () => new Uint8Array(1_000_000).fill(1),
      },
      undefined,
    )
    await importer.start(template, [versionId], 0)
    for (let step = 0; step < 2; step++) await importer.step()
    await addNextVersion(sql, 1)
    // A second import on the new version stops after its first day.
    await importer.start(template, [nextVersionId], 0)
    await importer.step()
    await importer.cancel()

    const { samples } = await importer.history(nextVersionId)
    expect(samples.map(({ snapshotId }) => snapshotId)).toEqual(
      Array.from({ length: 30 }, (_, id) => id),
    )
    expect(samples.filter(({ revision }) => revision === nextVersionId)).toHaveLength(24)
  })

  it('names the artwork version each merged sample was scored against', async () => {
    const { importer, sql } = await createImporter({
      snapshots: async () => [snapshot, { id: 2, at: 150 }],
      tile: async () => new Uint8Array(1_000_000).fill(1),
    })
    const first = await importer.start(template, [versionId], snapshot.id)
    for (let step = 0; step < first.total; step++) await importer.step()
    // The artwork grows, and a reimport scores it from the second snapshot on.
    await addNextVersion(sql, 2)
    const second = await importer.start(template, [nextVersionId], 2)
    for (let step = 0; step < second.total; step++) await importer.step()

    const { samples } = await importer.history(nextVersionId)
    expect(
      samples.map(({ snapshotId, total, revision }) => ({ snapshotId, total, revision })),
    ).toEqual([
      { snapshotId: 1, total: 1, revision: versionId },
      { snapshotId: 2, total: 2, revision: nextVersionId },
    ])
  })

  it('records an unavailable archive tile as incomplete instead of inventing progress', async () => {
    const { importer } = await createImporter({
      snapshots: async () => [snapshot],
      tile: async (_snapshotId: number, _tile: TileCoord) => null,
    })

    const job = await importer.start(template, [versionId], snapshot.id)
    for (let step = 0; step < job.total; step += 1) await importer.step()

    expect(await importer.job()).toMatchObject({
      status: 'completed',
      skipped: job.total,
      failed: 0,
    })
    expect(await importer.history(versionId)).toMatchObject({
      samples: [{ snapshotId: snapshot.id, correct: null, mismatched: null }],
    })
  })
})

describe('folder backfill contract', () => {
  it('reads each archive tile once for a folder and stops each template at its own native history', async () => {
    const { sql } = openMemoryDatabase()
    const blobs = new MemoryBlobStore()
    const nodeId = '01890f3e-7b2c-7abc-8def-0123456789a0'
    await sql.insertNode({
      id: nodeId,
      surface: WORLD_TEMPLATE_SURFACE,
      season: 0,
      parentId: null,
      slug: 'murals',
      name: 'Murals',
      description: null,
      createdAt: millis(1),
    })
    // Neighbouring one-pixel templates on adjacent tiles: archive colour 1 matches the first,
    // colour 2 the second.
    const templates = [
      { x: 0, colour: 1, suffix: '1' },
      { x: 1_000, colour: 2, suffix: '2' },
    ] as const
    for (const { x, colour, suffix } of templates) {
      const hash = suffix.repeat(64)
      await blobs.put('chunks', hash, await encodeIndexedPng(1, 1, new Uint8Array([colour])))
      await sql.createTemplate({
        templateId: `01890f3e-7b2c-7abc-8def-01234567890${suffix}`,
        versionId: `01890f3e-7b2c-7abc-8def-01234567891${suffix}`,
        surface: WORLD_TEMPLATE_SURFACE,
        season: 0,
        nodeId,
        name: `Mural ${suffix}`,
        createdWithToken: 'b'.repeat(64),
        createdByUserId: null,
        createdAt: millis(1),
        bbox: { minX: x, minY: 0, maxX: x + 1, maxY: 1 },
        totalPixels: 1,
        chunks: [{ tileX: x / TILE_SIZE, tileY: 0, hash }],
      })
    }
    // The first template's native history starts at the second snapshot.
    await seedTileObservation(sql, {
      season: 0,
      tile: { x: 0, y: 0 },
      hash: 'c'.repeat(64),
      observedAt: millis(150_000),
      reportedAt: seconds(150),
      reportedWithToken: 'd'.repeat(64),
      reportedByUserId: 42,
    })
    const reads: string[] = []
    const archive: ArchiveSource = {
      snapshots: async () => [snapshot, { id: 2, at: 150 }],
      tile: async (id, tile) => {
        reads.push(`${id}:${tile.x}/${tile.y}`)
        return new Uint8Array(1_000_000).fill(id)
      },
    }
    // Every import object is real; a folder's reaches each template's through its sink.
    const objects = new Map<string, TemplateBackfill>()
    const object = (name: string): TemplateBackfill => {
      const existing = objects.get(name)
      if (existing !== undefined) return existing
      const created = new TemplateBackfill(
        new MemoryBackfillStorage(),
        sql,
        blobs,
        archive,
        () => 200_000,
        (id) => ({
          get: (key) => object(id).readState(key),
          put: (entries) => object(id).writeState(entries),
        }),
      )
      objects.set(name, created)
      return created
    }
    const folder = object(`folder:${nodeId}`)
    const subject = { kind: 'folder', id: nodeId } as const

    const preview = await folder.preview(subject)
    if (!('bases' in preview)) throw new Error('A folder preview lists its templates.')
    expect(preview.bases.map((basis) => basis.name).sort()).toEqual(['Mural 1', 'Mural 2'])
    const job = await folder.start(
      subject,
      preview.bases.map((basis) => basis.versionId),
      snapshot.id,
    )
    for (let step = 0; step < job.total && (await folder.job())?.status === 'running'; step++)
      await folder.step()

    const done = await folder.job()
    expect(done).toMatchObject({ status: 'completed', failed: 0, to: 150 })
    expect((done?.imported ?? 0) + (done?.skipped ?? 0)).toBe(done?.total)
    expect(new Set(reads).size).toBe(reads.length)
    // The second snapshot reads only the tiles of the template still importing.
    expect(reads.filter((read) => read.startsWith('1:'))).toHaveLength(preview.tileCount)
    expect(reads.filter((read) => read.startsWith('2:')).length).toBeLessThan(preview.tileCount)
    const [first, second] = templates.map((template) =>
      object(`01890f3e-7b2c-7abc-8def-01234567890${template.suffix}`).history(
        `01890f3e-7b2c-7abc-8def-01234567891${template.suffix}`,
      ),
    )
    expect(await first).toMatchObject({
      basis: { name: 'Mural 1' },
      samples: [{ snapshotId: 1, correct: 1, mismatched: 0 }],
    })
    expect(await second).toMatchObject({
      basis: { name: 'Mural 2' },
      samples: [
        { snapshotId: 1, correct: 0, mismatched: 1 },
        { snapshotId: 2, correct: 1, mismatched: 0 },
      ],
    })
  })
})
