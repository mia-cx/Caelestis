import {
  type ArchiveHistory,
  encodeIndexedPng,
  millis,
  type ScopeHistory,
  seconds,
  sha256Hex,
  type TemplateProgressHistoryResponse,
  TILE_SIZE,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relationalSqlStore } from '../src/adapters/relational-sql-store.js'
import type { SqlConnection, SqlStatement } from '../src/adapters/sql-connection.js'
import { type BackfillClients, localBackfillClient } from '../src/backfill/port.js'
import { MuseumArchive } from '../src/museum/archive.js'
import { seedTileObservation } from '../src/node/memory-stores.js'
import type { SqlStore } from '../src/ports/sql-store.js'
import type { NewTemplateRecord } from '../src/templates/store.js'
import { authorized, createTestBackend } from './support/backend.js'
import { type MuseumTimelapse, museumFetch, publishMuseum, tilePixels } from './support/museum.js'

const templateId = '01890f3e-7b2c-7abc-8def-012345678901'
const originalId = '01890f3e-7b2c-7abc-8def-012345678902'
const updatedId = '01890f3e-7b2c-7abc-8def-012345678903'
const start = 1_780_000_000
const tokenHash = 'a'.repeat(64)
afterEach(() => {
  vi.restoreAllMocks()
})

const version = (
  id: string,
  at: number,
  total: number,
  tiles: readonly number[],
): NewTemplateRecord => ({
  templateId,
  versionId: id,
  surface: WORLD_TEMPLATE_SURFACE,
  season: 3,
  nodeId: null,
  name: 'Artwork with history',
  createdWithToken: tokenHash,
  createdByUserId: null,
  createdAt: millis(at * 1_000),
  bbox: {
    minX: Math.min(...tiles) * 1_000,
    minY: 0,
    maxX: 1 + Math.max(...tiles) * 1_000,
    maxY: 1,
  },
  totalPixels: total,
  chunks: tiles.map((tileX) => ({ tileX, tileY: 0, hash: 'b'.repeat(64) })),
})

const observe = async (
  sql: SqlStore,
  versionId: string,
  tileX: number,
  at: number,
  correct: number,
  wrong: number,
) => {
  const hash = at.toString(16).padStart(62, '0') + tileX.toString(16).padStart(2, '0')
  await seedTileObservation(sql, {
    season: 3,
    tile: { x: tileX, y: 0 },
    hash,
    observedAt: millis(at * 1_000),
    reportedAt: seconds(at),
    reportedWithToken: tokenHash,
    reportedByUserId: 42,
  })
  await sql.writeTileMeasurements(versionId, { x: tileX, y: 0 }, [
    { hash, correct, wrong, blank: 0 },
  ])
  return hash
}

describe('template lifetime progress', () => {
  const fixture = async () => {
    vi.spyOn(Date, 'now').mockReturnValue((start + 600) * 1_000)
    const backend = await createTestBackend({ openAccess: true })
    await backend.sql.createTemplate(version(originalId, start, 10, [0, 1]))
    await observe(backend.sql, originalId, 0, start + 30, 3, 2)
    const firstHash = await observe(backend.sql, originalId, 1, start + 30, 4, 1)
    await backend.sql.addTemplateVersion({
      ...version(updatedId, start + 180, 20, [1, 2]),
      createdAt: millis((start + 180) * 1_000 + 123),
    })
    // Even a later reclassification must not rewrite the counts recorded before replacement.
    await backend.sql.writeTileMeasurements(updatedId, { x: 1, y: 0 }, [
      { hash: firstHash, correct: 0, wrong: 10, blank: 0 },
    ])
    await observe(backend.sql, updatedId, 1, start + 210, 8, 2)
    await observe(backend.sql, updatedId, 2, start + 240, 9, 1)
    return backend
  }

  it('keeps prior artwork counts and totals, resets coverage after replacement, and follows moved tiles', async () => {
    const backend = await fixture()
    const response = await backend.app.fetch(
      authorized(`/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`),
    )
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({
      templateId,
      resolution: 0,
      samples: expect.arrayContaining([
        { at: start + 30, correct: 7, mismatched: 3, total: 10, revision: originalId },
        {
          at: start + 180,
          correct: null,
          mismatched: null,
          total: 20,
          revision: updatedId,
          boundary: true,
        },
        { at: start + 210, correct: null, mismatched: null, total: 20, revision: updatedId },
        { at: start + 240, correct: 17, mismatched: 3, total: 20, revision: updatedId },
      ]),
    })
  })

  it('keeps explicit version reads independent of the template lifetime', async () => {
    const backend = await fixture()
    const response = await backend.app.fetch(
      authorized(
        `/telemetry/progress/${templateId}?version=${updatedId}&from=${start}&to=${start + 600}`,
      ),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      versionId: updatedId,
      samples: expect.arrayContaining([
        { at: start + 30, correct: null, mismatched: null, total: 20 },
      ]),
    })
  })

  it('keeps known tile coverage when an artwork update reuses previously observed canvas tiles', async () => {
    vi.spyOn(Date, 'now').mockReturnValue((start + 600) * 1_000)
    const backend = await createTestBackend()
    await backend.sql.createTemplate(version(originalId, start, 10, [0, 1]))
    const left = await observe(backend.sql, originalId, 0, start + 30, 3, 2)
    const right = await observe(backend.sql, originalId, 1, start + 30, 4, 1)
    await backend.sql.addTemplateVersion(version(updatedId, start + 180, 20, [0, 1]))
    await backend.sql.writeTileMeasurements(updatedId, { x: 0, y: 0 }, [
      { hash: left, correct: 8, wrong: 2, blank: 0 },
    ])
    await backend.sql.writeTileMeasurements(updatedId, { x: 1, y: 0 }, [
      { hash: right, correct: 9, wrong: 1, blank: 0 },
    ])
    await observe(backend.sql, updatedId, 0, start + 210, 9, 1)

    const response = await backend.app.fetch(
      authorized(`/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`),
    )
    expect(response.status).toBe(200)
    const result = (await response.json()) as TemplateProgressHistoryResponse
    expect(result.samples).toContainEqual({
      at: start + 30,
      correct: 7,
      mismatched: 3,
      total: 10,
      revision: originalId,
    })
    expect(result.samples).toContainEqual({
      at: start + 180,
      correct: 17,
      mismatched: 3,
      total: 20,
      revision: updatedId,
      boundary: true,
    })
  })

  it.each([true, false])(
    'classifies uncached history only when its tile image is retained (%s)',
    async (retained) => {
      vi.spyOn(Date, 'now').mockReturnValue((start + 600) * 1_000)
      const backend = await createTestBackend()
      const canvas = await encodeIndexedPng(
        TILE_SIZE,
        TILE_SIZE,
        new Uint8Array(TILE_SIZE * TILE_SIZE).fill(retained ? 1 : 3),
      )
      const canvasHash = await sha256Hex(canvas)
      const chunk = await encodeIndexedPng(1, 1, new Uint8Array([2]))
      const chunkHash = await sha256Hex(chunk)
      if (retained) await backend.blobs.put('tiles', canvasHash, canvas)
      await backend.blobs.put('chunks', chunkHash, chunk)
      await backend.sql.createTemplate(version(originalId, start, 1, [0]))
      await seedTileObservation(backend.sql, {
        season: 3,
        tile: { x: 0, y: 0 },
        hash: canvasHash,
        observedAt: millis((start + 30) * 1_000),
        reportedAt: seconds(start + 30),
        reportedWithToken: tokenHash,
        reportedByUserId: 42,
      })
      await backend.sql.writeTileMeasurements(originalId, { x: 0, y: 0 }, [
        { hash: canvasHash, correct: 1, wrong: 0, blank: 0 },
      ])
      await backend.sql.addTemplateVersion({
        ...version(updatedId, start + 180, 1, [0]),
        chunks: [{ tileX: 0, tileY: 0, hash: chunkHash }],
      })
      const latest = await backend.sql.readLatestTile(3, { x: 0, y: 0 })
      const response = await backend.app.fetch(
        authorized(`/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`),
      )
      expect(response.status).toBe(200)
      expect(((await response.json()) as TemplateProgressHistoryResponse).samples).toContainEqual({
        at: start + 180,
        correct: retained ? 0 : null,
        mismatched: retained ? 1 : null,
        total: 1,
        revision: updatedId,
        boundary: true,
      })
      expect(await backend.sql.readLatestTile(3, { x: 0, y: 0 })).toEqual(latest)
    },
  )

  /** A template that wants colour 2, updated after a canvas image the server never stored. */
  const recountFixture = async (
    publish: () => Parameters<typeof publishMuseum>[0],
    canvasHash = 'c'.repeat(64),
  ) => {
    let now = (start + 600) * 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let files = await publishMuseum(publish())
    let down = false
    const { fetch, requests } = museumFetch(() => files)
    const backend = await createTestBackend({
      museum: new MuseumArchive('https://museum.test', async (input, init) =>
        down ? new Response(null, { status: 502 }) : fetch(input, init),
      ),
    })
    const chunk = await encodeIndexedPng(1, 1, new Uint8Array([2]))
    const chunkHash = await sha256Hex(chunk)
    await backend.blobs.put('chunks', chunkHash, chunk)
    await backend.sql.createTemplate({ ...version(originalId, start, 1, [0]), season: 0 })
    await seedTileObservation(backend.sql, {
      season: 0,
      tile: { x: 0, y: 0 },
      hash: canvasHash,
      observedAt: millis((start + 30) * 1_000),
      reportedAt: seconds(start + 30),
      reportedWithToken: tokenHash,
      reportedByUserId: 42,
    })
    await backend.sql.addTemplateVersion({
      ...version(updatedId, start + 180, 1, [0]),
      chunks: [{ tileX: 0, tileY: 0, hash: chunkHash }],
    })
    /** The updated artwork's count of the canvas seen before it. */
    const recount = async () => {
      const response = await backend.app.fetch(
        authorized(`/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`),
      )
      const { samples } = (await response.json()) as TemplateProgressHistoryResponse
      return samples.find(({ at }) => at === start + 180)?.correct
    }
    return {
      blobs: backend.blobs,
      recount,
      requests,
      /** Publish the archive again and let every cache expire. */
      republish: async () => {
        files = await publishMuseum(publish(), 2)
        now += 60 * 60_000
      },
      setDown: (value: boolean) => {
        down = value
      },
    }
  }
  const timelapse = (
    from: number,
    to: number,
    states: readonly (readonly [at: number, colour: number])[],
  ): MuseumTimelapse => {
    const [first, ...rest] = states.map(
      ([at, colour]) => [(start + at) * 1_000, tilePixels(1, { 0: colour })] as const,
    )
    return {
      startMs: (start + from) * 1_000,
      endMs: (start + to) * 1_000,
      tiles: first === undefined ? [] : [{ tile: { x: 0, y: 0 }, segments: [[first, ...rest]] }],
    }
  }
  const DAY = 86_400

  it('counts a canvas the server never stored from the archive, as it was when it was seen', async () => {
    let published = 10
    const { recount, requests, republish } = await recountFixture(() => ({
      dailyArchives: timelapse(-DAY, -DAY, []),
      recording: timelapse(-60, published, [
        [-60, 1],
        [20, 2],
        [40, 3],
      ]),
    }))
    // The archive hasn't been published up to that moment yet.
    expect(await recount()).toBeNull()
    published = 300
    await republish()
    expect(await recount()).toBe(1)

    // The count is kept, so another read doesn't ask the archive.
    await republish()
    const reads = requests.length
    expect(await recount()).toBe(1)
    expect(requests).toHaveLength(reads)
  })

  it.each([
    ['agree', 2, 1],
    ['differ', 3, null],
  ])('counts it from daily snapshots only when those either side %s', async (_, later, correct) => {
    const { recount } = await recountFixture(() => ({
      dailyArchives: timelapse(-DAY, DAY, [
        [-DAY, 2],
        [DAY, later],
      ]),
      recording: timelapse(2 * DAY, 3 * DAY, []),
    }))
    expect(await recount()).toBe(correct)
  })

  it('waits for a stored image that cannot be read now instead of keeping the count of another', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const canvas = await encodeIndexedPng(TILE_SIZE, TILE_SIZE, tilePixels(1, { 0: 2 }))
    const hash = await sha256Hex(canvas)
    const { blobs, recount, republish } = await recountFixture(
      () => ({
        dailyArchives: timelapse(-DAY, -DAY, []),
        recording: timelapse(-60, 300, [[-60, 3]]),
      }),
      hash,
    )
    await blobs.put('tiles', hash, canvas)
    const get = blobs.get.bind(blobs)
    const failing = vi.spyOn(blobs, 'get').mockImplementation(async (namespace, key) => {
      if (namespace === 'tiles') throw new Error('Storage is unavailable.')
      return get(namespace, key)
    })
    expect(await recount()).toBeNull()
    failing.mockRestore()
    await republish()
    expect(await recount()).toBe(1)
  })

  it('answers without the count while the archive is down, and with it afterwards', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { recount, republish, setDown } = await recountFixture(() => ({
      dailyArchives: timelapse(-DAY, -DAY, []),
      recording: timelapse(-60, 300, [[-60, 2]]),
    }))
    setDown(true)
    expect(await recount()).toBeNull()
    setDown(false)
    await republish()
    expect(await recount()).toBe(1)
  })

  it('preserves observations on each side of a replacement when daily history is selected and folded', async () => {
    const day = Math.floor(start / 86_400) * 86_400
    const now = day + 40 * 86_400
    vi.spyOn(Date, 'now').mockReturnValue(now * 1_000)
    const backend = await createTestBackend()
    await backend.sql.createTemplate(version(originalId, day, 10, [0]))
    const hash = await observe(backend.sql, originalId, 0, day + 600, 5, 5)
    await backend.sql.addTemplateVersion(version(updatedId, day + 1800, 10, [0]))
    await backend.sql.writeTileMeasurements(updatedId, { x: 0, y: 0 }, [
      { hash, correct: 1, wrong: 9, blank: 0 },
    ])
    const read = async (to = now) => {
      const response = await backend.app.fetch(
        authorized(`/telemetry/progress/${templateId}?from=${day}&to=${to}`),
      )
      expect(response.status).toBe(200)
      return response.json() as Promise<TemplateProgressHistoryResponse>
    }
    const assertHistory = (history: Awaited<ReturnType<typeof read>>) => {
      expect(history.resolution).toBe(86_400)
      expect(history.samples).toContainEqual(
        expect.objectContaining({ revision: originalId, correct: 5 }),
      )
      expect(
        history.samples.filter(
          (sample) => sample.revision === updatedId && sample.correct !== null,
        ),
      ).toEqual([
        {
          at: day + 1800,
          correct: 1,
          mismatched: 9,
          total: 10,
          revision: updatedId,
          boundary: true,
        },
      ])
    }
    assertHistory(await read(now))
    await backend.sql.foldTileHistory(3, { x: 0, y: 0 }, seconds(now))
    assertHistory(await read(now + 1))
  })

  it('caches repeated progress reads without bypassing publication visibility', async () => {
    const backend = await fixture()
    const readFrames = vi.spyOn(backend.sql, 'readTemplateProgress')
    const url = `/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`

    const first = await backend.app.fetch(authorized(url))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('private, max-age=300')
    expect(first.headers.get('vary')).toBe('Authorization')
    const firstBody = await first.json()
    const callsAfterFirst = readFrames.mock.calls.length
    expect(callsAfterFirst).toBeGreaterThan(0)

    const second = await backend.app.fetch(authorized(url))
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual(firstBody)
    expect(readFrames).toHaveBeenCalledTimes(callsAfterFirst)

    const anonymous = await backend.app.fetch(new Request(`https://backend.test/v1${url}`))
    expect(anonymous.status).toBe(404)
  })

  it('never shares a cached read between a capture window and the open range', async () => {
    const backend = await fixture()
    const range = `from=${start + 60}&to=${start + 150}`
    const read = async (query: string) => {
      const response = await backend.app.fetch(
        authorized(`/telemetry/progress/${templateId}?${query}`),
      )
      expect(response.status).toBe(200)
      return ((await response.json()) as TemplateProgressHistoryResponse).samples
    }
    const carried = expect.objectContaining({ at: start + 60, correct: 7 })

    expect(await read(range)).toContainEqual(carried)
    expect(await read(`${range}&notBefore=${start + 60}`)).not.toContainEqual(carried)
    expect(await read(range)).toContainEqual(carried)
  })

  it('preserves the publication boundary for the complete history', async () => {
    const backend = await fixture()
    const response = await backend.app.fetch(
      new Request(
        `https://backend.test/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`,
      ),
    )
    expect(response.status).toBe(404)
    await backend.sql.updateTemplate(
      templateId,
      { publishedAt: millis(start * 1_000) },
      millis(start * 1_000),
    )
    const published = await backend.app.fetch(
      new Request(
        `https://backend.test/v1/telemetry/progress/${templateId}?from=${start}&to=${start + 600}`,
      ),
    )
    expect(published.status).toBe(200)
    expect(await published.json()).toMatchObject({
      samples: expect.arrayContaining([expect.objectContaining({ at: start + 30, correct: 7 })]),
    })
  })

  it('keeps the final daily capture in a one-day historical range', async () => {
    const day = Math.floor(start / 86_400) * 86_400
    const end = day + 86_400
    const now = day + 40 * 86_400
    vi.spyOn(Date, 'now').mockReturnValue(now * 1_000)
    const backend = await createTestBackend()
    await backend.sql.createTemplate(version(originalId, day, 10, [0]))
    await observe(backend.sql, originalId, 0, day + 600, 5, 5)
    await backend.sql.foldTileHistory(3, { x: 0, y: 0 }, seconds(now))
    const response = await backend.app.fetch(
      authorized(`/telemetry/progress/${templateId}?from=${day}&to=${end}&notBefore=${day}`),
    )
    expect(response.status).toBe(200)
    const history = (await response.json()) as TemplateProgressHistoryResponse
    expect(history.resolution).toBe(86_400)
    expect(history.samples).toContainEqual(expect.objectContaining({ at: end - 1, correct: 5 }))
    const playback = await backend.app.fetch(
      authorized(`/telemetry/tiles/0/0/history?season=3&from=${day}&to=${end}`),
    )
    expect(playback.status).toBe(200)
    expect(await playback.json()).toMatchObject({
      frames: [{ bucketStart: day, at: end - 1 }],
    })
  })

  it('keeps detail up to the finish of a template that was frozen before', async () => {
    const day = Math.floor(start / 86_400) * 86_400
    const now = day + 40 * 86_400
    const clock = vi.spyOn(Date, 'now').mockReturnValue((day + 60) * 1_000)
    const backend = await createTestBackend()
    await backend.sql.createTemplate(version(originalId, day, 10, [0]))
    await observe(backend.sql, originalId, 0, day + 7_800, 5, 5)
    await observe(backend.sql, originalId, 0, day + 8_400, 7, 3)
    const mark = async (at: number, change: Record<string, boolean>) => {
      clock.mockReturnValue(at * 1_000)
      const response = await backend.app.fetch(
        authorized(`/admin/templates/${templateId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(change),
        }),
      )
      expect(response.status).toBe(200)
    }
    await mark(day + 60, { timelapseFrozen: true })
    await mark(day + 86_400, { finished: true })
    await backend.sql.foldTileHistory(3, { x: 0, y: 0 }, seconds(now))
    const playback = await backend.app.fetch(
      authorized(`/telemetry/tiles/0/0/history?season=3&from=${day}&to=${day + 86_400}`),
    )
    expect(((await playback.json()) as { frames: unknown[] }).frames).toHaveLength(2)
  })

  it.each([
    { resolution: 3_600, age: 3 * 86_400 },
    { resolution: 86_400, age: 40 * 86_400 },
  ])(
    'aligns capped and uncapped captures on the $resolution-second grid',
    async ({ resolution, age }) => {
      const day = Math.floor(start / 86_400) * 86_400
      const end = day + 86_400
      const now = day + age
      vi.spyOn(Date, 'now').mockReturnValue(now * 1_000)
      const backend = await createTestBackend()
      await backend.sql.createTemplate(version(originalId, day, 10, [0]))
      await observe(backend.sql, originalId, 0, end - 1, 7, 3)
      await backend.sql.foldTileHistory(3, { x: 0, y: 0 }, seconds(now))
      for (const to of [end, end + resolution]) {
        const response = await backend.app.fetch(
          authorized(`/telemetry/progress/${templateId}?from=${day}&to=${to}&notBefore=${day}`),
        )
        expect(response.status).toBe(200)
        const history = (await response.json()) as TemplateProgressHistoryResponse
        expect(history.resolution).toBe(resolution)
        expect(history.samples).toContainEqual(expect.objectContaining({ at: end - 1, correct: 7 }))
      }
    },
  )
})

describe('scope progress', () => {
  const secondId = '01890f3e-7b2c-7abc-8def-012345678904'
  const secondVersionId = '01890f3e-7b2c-7abc-8def-012345678905'

  /** The lifetime fixture's template beside a second one on tile 5, observed once. */
  const scopeFixture = async (
    options: { openAccess?: boolean; backfill?: BackfillClients } = {},
  ) => {
    vi.spyOn(Date, 'now').mockReturnValue((start + 600) * 1_000)
    const backend = await createTestBackend(options)
    await backend.sql.createTemplate(version(originalId, start, 10, [0, 1]))
    await observe(backend.sql, originalId, 0, start + 30, 3, 2)
    await observe(backend.sql, originalId, 1, start + 30, 4, 1)
    await backend.sql.addTemplateVersion({
      ...version(updatedId, start + 180, 20, [1, 2]),
      createdAt: millis((start + 180) * 1_000),
    })
    await observe(backend.sql, updatedId, 1, start + 210, 8, 2)
    await observe(backend.sql, updatedId, 2, start + 240, 9, 1)
    await backend.sql.createTemplate({
      ...version(secondVersionId, start, 4, [5]),
      templateId: secondId,
    })
    await observe(backend.sql, secondVersionId, 5, start + 60, 2, 1)
    return backend
  }

  const fetchScope = (
    backend: Awaited<ReturnType<typeof scopeFixture>>,
    templates: readonly { id: string; progressWindow?: { start: null; end: number } }[],
  ) =>
    backend.app.fetch(
      authorized('/v1/telemetry/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: 0, to: start + 600, templates }),
      }),
    )

  const readScope = async (
    backend: Awaited<ReturnType<typeof scopeFixture>>,
    templates: readonly { id: string; progressWindow?: { start: null; end: number } }[],
  ) => {
    const response = await fetchScope(backend, templates)
    expect(response.status).toBe(200)
    return (await response.json()) as ScopeHistory
  }

  it('sums a scope in one read and answers a repeat from the cache', async () => {
    const backend = await scopeFixture()
    const readFrames = vi.spyOn(backend.sql, 'readTemplateProgress')
    const scope = [{ id: templateId }, { id: secondId }]

    const first = await readScope(backend, scope)
    expect(first.observed).toContainEqual(
      expect.objectContaining({ at: start + 60, correct: 9, mismatched: 4, total: 14 }),
    )
    expect(first.observed).toContainEqual(
      expect.objectContaining({ at: start + 240, correct: 19, mismatched: 4, total: 24 }),
    )
    const replays = readFrames.mock.calls.length
    expect(replays).toBeGreaterThan(0)

    expect(await readScope(backend, scope)).toEqual(first)
    expect(readFrames).toHaveBeenCalledTimes(replays)
  })

  it('keeps the coarser tiers when only the finest tier fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scope = [{ id: templateId }, { id: secondId }]
    const readWithFinestTier = async (finest: 'empty' | 'failing') => {
      const backend = await scopeFixture()
      const read = backend.sql.readTemplateProgress.bind(backend.sql)
      let failures = 0
      vi.spyOn(backend.sql, 'readTemplateProgress').mockImplementation(async (queries) => {
        if (!queries.some(({ resolution }) => resolution === 0)) return read(queries)
        if (finest === 'empty') return queries.map(() => ({ frames: [], initial: [] }))
        failures++
        throw new Error('raw history unavailable')
      })
      return { history: await readScope(backend, scope), failures }
    }

    const empty = await readWithFinestTier('empty')
    const failing = await readWithFinestTier('failing')

    expect(failing.failures).toBeGreaterThan(0)
    expect(failing.history).toEqual(empty.history)
  })

  it('reads a scope again once a failed finest tier recovers, instead of keeping the fallback', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scope = [{ id: templateId }, { id: secondId }]
    const backend = await scopeFixture()
    const read = backend.sql.readTemplateProgress.bind(backend.sql)
    let finestDown = true
    vi.spyOn(backend.sql, 'readTemplateProgress').mockImplementation(async (queries) => {
      if (finestDown && queries.some(({ resolution }) => resolution === 0))
        throw new Error('raw history unavailable')
      return read(queries)
    })

    const fallback = await readScope(backend, scope)
    finestDown = false
    const recovered = await readScope(backend, scope)

    expect(recovered).not.toEqual(fallback)
    expect(await readScope(backend, scope)).toEqual(recovered)
  })

  it.each([
    ['answers with an error', 'reply'],
    ['cannot answer at all', 'reject'],
  ] as const)(
    'answers a scope without an archive object that %s, then reads it again',
    async (_, failure) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const scope = [{ id: templateId }, { id: secondId }]
      const archiveAt = start - 3_600
      let secondDown = true
      const archive = (id: string, versionId: string, total: number): ArchiveHistory => ({
        source: 'eralyon',
        basis: {
          templateId: id,
          versionId,
          name: 'Imported artwork',
          season: 3,
          bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
          total,
          chunks: [],
        },
        samples: [{ at: archiveAt, snapshotId: 1, correct: 1, mismatched: 0, total }],
        frames: [],
      })
      const backfill: BackfillClients = (id) => {
        const client = localBackfillClient({
          preview: () => Promise.reject(new Error('unused')),
          start: () => Promise.reject(new Error('unused')),
          job: async () => null,
          cancel: async () => null,
          history: async () => {
            if (id === templateId) return archive(id, updatedId, 20)
            if (secondDown) throw new Error('D1 DB is overloaded')
            return archive(id, secondVersionId, 4)
          },
        })
        // A Durable Object that is itself overloaded rejects the call instead of replying.
        return failure === 'reject' && id === secondId
          ? {
              ...client,
              history: (...args) =>
                secondDown ? Promise.reject(new Error('overloaded')) : client.history(...args),
            }
          : client
      }
      const backend = await scopeFixture({ backfill })

      const response = await fetchScope(backend, scope)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const fallback = (await response.json()) as ScopeHistory
      secondDown = false
      const recovered = await readScope(backend, scope)

      expect(fallback.observed).toEqual(recovered.observed)
      expect(fallback.fullArchive).toEqual([])
      expect(recovered.fullArchive).toContainEqual(
        expect.objectContaining({ at: archiveAt, correct: 2, total: 24 }),
      )
    },
  )

  it('answers a membership or window change on the next read', async () => {
    const backend = await scopeFixture()
    const both = await readScope(backend, [{ id: templateId }, { id: secondId }])
    expect(both.observed).toContainEqual(expect.objectContaining({ at: start + 240, correct: 19 }))

    const removed = await readScope(backend, [{ id: templateId }])
    expect(removed.observed).toContainEqual(
      expect.objectContaining({ at: start + 240, correct: 17, total: 20 }),
    )

    const closed = await readScope(backend, [
      { id: templateId },
      { id: secondId, progressWindow: { start: null, end: start + 100 } },
    ])
    expect(closed.observed).toContainEqual(
      expect.objectContaining({ at: start + 240, correct: 17, total: 20 }),
    )
  })

  it('counts an unpublished template as nothing for a reader, as its own read answers 404', async () => {
    const backend = await scopeFixture({ openAccess: true })
    const body = JSON.stringify({ from: 0, to: start + 600, templates: [{ id: secondId }] })
    const anonymous = await backend.app.fetch(
      new Request('https://backend.test/v1/telemetry/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
    )
    expect(anonymous.status).toBe(200)
    expect(await anonymous.json()).toEqual({ archive: [], observed: [], fullArchive: [] })
    const admin = await readScope(backend, [{ id: secondId }])
    expect(admin.observed).toContainEqual(expect.objectContaining({ at: start + 60, correct: 2 }))
  })

  it('drops a template from the next read once it is unpublished', async () => {
    const backend = await scopeFixture({ openAccess: true })
    const at = millis(start * 1_000)
    for (const id of [templateId, secondId])
      await backend.sql.updateTemplate(id, { publishedAt: at }, at)
    const readAnonymously = async () => {
      const response = await backend.app.fetch(
        new Request('https://backend.test/v1/telemetry/progress', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            from: 0,
            to: start + 600,
            templates: [{ id: templateId }, { id: secondId }],
          }),
        }),
      )
      expect(response.status).toBe(200)
      return ((await response.json()) as ScopeHistory).observed
    }
    expect(await readAnonymously()).toContainEqual(
      expect.objectContaining({ at: start + 240, correct: 19, total: 24 }),
    )

    await backend.sql.updateTemplate(secondId, { publishedAt: null }, at)

    expect(await readAnonymously()).toContainEqual(
      expect.objectContaining({ at: start + 240, correct: 17, total: 20 }),
    )
  })

  it('reads a large scope cold in as many database round trips as one template', async () => {
    vi.spyOn(Date, 'now').mockReturnValue((start + 600) * 1_000)
    let roundTrips = 0
    const backend = await createTestBackend({
      sql: (connection) =>
        relationalSqlStore(
          countRoundTrips(connection, () => {
            roundTrips++
          }),
        ),
    })
    const FOLDER_SIZE = 181
    const folder = Array.from({ length: FOLDER_SIZE }, (_, index) => ({
      id: `01890f3e-7b2c-7abc-8def-${index.toString(16).padStart(12, '0')}`,
      versionId: `01890f3e-7b2c-7abc-9def-${index.toString(16).padStart(12, '0')}`,
    }))
    for (const [tileX, { id, versionId }] of folder.entries()) {
      await backend.sql.createTemplate({ ...version(versionId, start, 4, [tileX]), templateId: id })
      await observe(backend.sql, versionId, tileX, start + 60, 2, 1)
    }
    const coldRead = async (templates: readonly { id: string }[]) => {
      roundTrips = 0
      const history = await readScope(backend, templates)
      return { roundTrips, history }
    }

    // The first request also looks up the caller's token.
    await readScope(backend, folder.slice(-1))
    const one = await coldRead(folder.slice(0, 1))
    const all = await coldRead(folder)

    expect(all.history.observed.at(-1)).toMatchObject({
      correct: 2 * FOLDER_SIZE,
      total: 4 * FOLDER_SIZE,
    })
    expect(all.roundTrips).toBe(one.roundTrips)
  }, /* Seeding 181 templates takes seconds when the suite shares the machine. */ 30_000)
})

/** `connection`, calling `count` once per database round trip: each statement run, or each batch. */
const countRoundTrips = (connection: SqlConnection, count: () => void): SqlConnection => {
  const unwrapped = new WeakMap<SqlStatement, SqlStatement>()
  const counted = (statement: SqlStatement): SqlStatement => {
    const wrapper: SqlStatement = {
      bind: (...values) => counted(statement.bind(...values)),
      run: () => {
        count()
        return statement.run()
      },
      all: () => {
        count()
        return statement.all()
      },
      first: () => {
        count()
        return statement.first()
      },
      raw: () => {
        count()
        return statement.raw()
      },
    }
    unwrapped.set(wrapper, statement)
    return wrapper
  }
  return {
    dialect: connection.dialect,
    prepare: (query) => counted(connection.prepare(query)),
    batch: (statements) => {
      count()
      return connection.batch(statements.map((statement) => unwrapped.get(statement) ?? statement))
    },
  }
}
