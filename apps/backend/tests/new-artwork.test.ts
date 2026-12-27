import {
  encodeIndexedPng,
  millis,
  sha256Hex,
  TRANSPARENT_INDEX,
  uuidV7,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { portableJobs } from '../src/server/jobs.js'
import { FETCHER_USER_ID, fetchNewArtwork } from '../src/telemetry/fetcher.js'
import { authorized, createTestBackend } from './support/backend.js'

type Backend = Awaited<ReturnType<typeof createTestBackend>>

const SEASON = 3
const _ = TRANSPARENT_INDEX

afterEach(() => vi.restoreAllMocks())

/** Wplace showing `row` at the start of every tile. */
const wplace = async (row: readonly number[]) => {
  const indices = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  indices.set(row)
  const bytes = await encodeIndexedPng(1000, 1000, indices)
  return { hash: await sha256Hex(bytes), answer: async () => new Response(new Uint8Array(bytes)) }
}

const artwork = async (width: number, row: readonly number[], fields: Record<string, string>) => {
  const pixels = new Uint8Array(width).fill(1)
  pixels.set(row)
  const body = new FormData()
  body.set('png', new File([new Uint8Array(await encodeIndexedPng(width, 1, pixels))], 'art.png'))
  for (const [name, value] of Object.entries({ originX: '0', originY: '0', ...fields }))
    body.set(name, value)
  return { method: 'POST', body }
}

const create = async (server: Backend, width: number, row: readonly number[]) => {
  const fields = { season: String(SEASON), name: 'Art' }
  const response = await server.app.fetch(
    authorized('/admin/templates', await artwork(width, row, fields)),
  )
  expect(response.status).toBe(201)
  return ((await response.json()) as { templateId: string }).templateId
}

const progress = async (server: Backend) =>
  (await server.sql.readTemplateStatuses(SEASON, true)).map(({ correct, wrong, blank }) => ({
    correct,
    wrong,
    blank,
  }))

it('shows new and changed artwork its progress before any painter reports the tile', async () => {
  const { answer, hash } = await wplace([1, 2, _])
  const server = await createTestBackend({ wplaceFetch: answer })
  const templateId = await create(server, 3, [1, 1, 1])
  await vi.waitFor(async () =>
    expect(await progress(server)).toEqual([{ correct: 1, wrong: 1, blank: 1 }]),
  )
  const response = await server.app.fetch(
    authorized(`/admin/templates/${templateId}/versions`, await artwork(3, [2, 2, 2], {})),
  )
  expect(response.status).toBe(201)
  await vi.waitFor(async () =>
    expect(await progress(server)).toEqual([{ correct: 1, wrong: 1, blank: 1 }]),
  )
  const { results } = await server.connection
    .prepare('SELECT sha256, reported_by_user_id FROM tile_history')
    .all()
  // One frame: the canvas didn't change between the two, only what it is compared with.
  expect(results).toEqual([{ sha256: hash, reported_by_user_id: FETCHER_USER_ID }])
})

it('reads at most 100 tiles as artwork is published, and the rest from the hourly job', async () => {
  const { answer } = await wplace([1])
  const asked = new Set<string>()
  let requests = 0
  let atOnce = 0
  let most = 0
  const wplaceFetch: typeof fetch = async (input) => {
    requests++
    asked.add(String(input))
    most = Math.max(most, ++atOnce)
    await new Promise((resolve) => setImmediate(resolve))
    atOnce--
    return answer()
  }
  const server = await createTestBackend({ wplaceFetch })
  const chunk = await encodeIndexedPng(1000, 1000, new Uint8Array(1_000_000).fill(1))
  const chunkHash = await sha256Hex(chunk)
  await server.blobs.put('chunks', chunkHash, chunk)
  const templateId = uuidV7()
  await server.sql.createTemplate({
    templateId,
    versionId: uuidV7(),
    surface: WORLD_TEMPLATE_SURFACE,
    season: SEASON,
    nodeId: null,
    name: 'Mosaic',
    createdWithToken: 'a'.repeat(64),
    createdByUserId: null,
    createdAt: millis(Date.now()),
    bbox: { minX: 0, minY: 0, maxX: 12_000, maxY: 10_000 },
    totalPixels: 120_000_000,
    chunks: Array.from({ length: 120 }, (_tile, at) => ({
      tileX: at % 12,
      tileY: Math.floor(at / 12),
      hash: chunkHash,
    })),
  })
  const published = await server.app.fetch(
    authorized(`/admin/templates/${templateId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ published: true }),
    }),
  )
  expect(published.status).toBe(200)
  const observed = async () =>
    (await server.connection.prepare('SELECT 1 FROM template_tile_statuses').all()).results.length
  await vi.waitFor(async () => expect(await observed()).toBe(100), { timeout: 10_000 })
  expect(most).toBeLessThanOrEqual(4)

  vi.stubGlobal('fetch', wplaceFetch)
  try {
    const jobs = portableJobs(server, { season: SEASON }, async () => {})
    await jobs.newArtwork()
    expect(await observed()).toBe(120)
    await jobs.newArtwork()
  } finally {
    vi.unstubAllGlobals()
  }
  // Every tile once, and none again once it has been read.
  expect([asked.size, requests]).toEqual([120, 120])
}, 15_000)

it('publishes all the same while Wplace is down, and catches up afterwards', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let down = true
  const { answer } = await wplace([1])
  const wplaceFetch: typeof fetch = async () => {
    if (down) throw new TypeError('fetch failed')
    return answer()
  }
  const server = await createTestBackend({ wplaceFetch })
  await create(server, 1, [])
  await vi.waitFor(() => expect(console.error).toHaveBeenCalled())
  expect(await progress(server)).toEqual([])
  down = false
  vi.stubGlobal('fetch', wplaceFetch)
  try {
    await portableJobs(server, { season: SEASON }, async () => {}).newArtwork()
  } finally {
    vi.unstubAllGlobals()
  }
  expect(await progress(server)).toEqual([{ correct: 1, wrong: 0, blank: 0 }])
})

it('counts artwork on tiles nobody has painted as blank, and asks for each once', async () => {
  let requests = 0
  const server = await createTestBackend({
    wplaceFetch: async () => {
      requests++
      return new Response('not found', { status: 404 })
    },
  })
  const templateId = await create(server, 3, [1, _, 1])
  await vi.waitFor(async () =>
    expect(await progress(server)).toEqual([{ correct: 0, wrong: 0, blank: 2 }]),
  )
  const response = await server.app.fetch(
    authorized(`/admin/templates/${templateId}/versions`, await artwork(3, [2, 2, 2], {})),
  )
  expect(response.status).toBe(201)
  await vi.waitFor(async () =>
    expect(await progress(server)).toEqual([{ correct: 0, wrong: 0, blank: 3 }]),
  )
  await fetchNewArtwork(server, { season: SEASON, fetchImpl: () => Promise.reject(new Error()) })
  expect(requests).toBe(2)
})

it('does not take a painted tile for blank when Wplace says it has none', async () => {
  const { answer } = await wplace([1])
  let painted = true
  const server = await createTestBackend({
    wplaceFetch: async () => (painted ? answer() : new Response(null, { status: 404 })),
  })
  await create(server, 1, [])
  await vi.waitFor(async () =>
    expect(await progress(server)).toEqual([{ correct: 1, wrong: 0, blank: 0 }]),
  )
  painted = false
  await create(server, 1, [])
  const report = await fetchNewArtwork(server, {
    season: SEASON,
    fetchImpl: async () => new Response(null, { status: 404 }),
  })
  expect(report).toBe(0)
  expect(await progress(server)).toEqual([{ correct: 1, wrong: 0, blank: 0 }])
})
