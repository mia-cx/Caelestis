import {
  encodeIndexedPng,
  type LeaderboardResponse,
  millis,
  sha256Hex,
  TRANSPARENT_INDEX,
} from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { hashToken } from '../src/auth/tokens.js'
import { fetchCanvasTiles } from '../src/telemetry/fetcher.js'
import { authorized, createTestBackend } from './support/backend.js'

type Backend = Awaited<ReturnType<typeof createTestBackend>>

const _ = TRANSPARENT_INDEX

afterEach(() => vi.restoreAllMocks())

/** Every wanted colour against every colour the canvas had, then painted in colours 1 and 2. */
const CANVAS = [_, 1, 2, _, 1, 2, _, 1, 2, _, 1, 2, _, 1, 2, _, 1, 2]
const PAINTED = [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2]
const WANTED = [_, _, _, 1, 1, 1, 2, 2, 2, _, _, _, 1, 1, 1, 2, 2, 2]

const artwork = async (row: readonly number[], fields: Record<string, string>) => {
  const body = new FormData()
  const png = await encodeIndexedPng(row.length, 1, new Uint8Array(row))
  body.set('png', new File([new Uint8Array(png)], 'art.png'))
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  return { method: 'POST', body }
}

/** Artwork with its left edge at `left` on tile 0/0's first row. */
const create = async ({ app }: Backend, left: number, row: readonly number[]) => {
  const fields = { originX: String(left), originY: '0', season: '3', name: 'Art' }
  const response = await app.fetch(authorized('/admin/templates', await artwork(row, fields)))
  expect(response.status).toBe(201)
  return ((await response.json()) as { templateId: string }).templateId
}

const publish = async ({ app }: Backend, templateId: string) => {
  const response = await app.fetch(
    authorized(`/admin/templates/${templateId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ published: true }),
    }),
  )
  expect(response.status).toBe(200)
}

/** Report tile 0/0 with `row` as its first pixels. */
const reportTile = async (
  { app }: Backend,
  row: readonly number[],
  headers: Record<string, string> = {},
) => {
  const indices = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  indices.set(row)
  const canvas = await encodeIndexedPng(1000, 1000, indices)
  const response = await app.fetch(
    authorized(`/telemetry/tiles/0/0/${await sha256Hex(canvas)}`, {
      method: 'PUT',
      body: new Uint8Array(canvas),
      headers: {
        'x-caelestis-season': '3',
        'x-caelestis-observed-at': String(Math.floor(Date.now() / 1_000)),
        'x-caelestis-wplace-user-id': '42',
        'x-caelestis-display-name': 'Reporter',
        ...headers,
      },
    }),
  )
  expect(response.ok).toBe(true)
}

const paint = async ({ app }: Backend, row: readonly number[]) => {
  const response = await app.fetch(
    authorized('/telemetry/paints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventId: '01890f3e-7b2c-7abc-8def-0123456789a1',
        wplaceUserId: 7,
        displayName: 'Painter',
        season: 3,
        ts: Math.floor(Date.now() / 1_000),
        // Wplace numbers colours from 1; 0 is transparent.
        tiles: [
          {
            x: 0,
            y: 0,
            pixels: {
              x: row.map((_colour, x) => x),
              y: row.map(() => 0),
              colors: row.map((colour) => colour + 1),
            },
          },
        ],
        painted: row.length,
      }),
    }),
  )
  expect(response.status).toBe(200)
}

const credit = async ({ app }: Backend, templateId: string) => {
  const response = await app.fetch(
    authorized(`/telemetry/leaderboard?season=3&templateIds=${templateId}`),
  )
  const { entries } = (await response.json()) as LeaderboardResponse
  return entries.map(({ placed, correct, repairs }) => ({ placed, correct, repairs }))
}

let jumps = 0
/**
 * Move past the few minutes the server keeps images and masks in memory. Tests share that memory, so
 * each jump lands past the last one's too.
 */
const forgetMemory = () => {
  const later = Date.now() + ++jumps * 10 * 60_000
  vi.spyOn(Date, 'now').mockImplementation(() => later)
}

/** Remove what the server remembers of a tile's image, in memory and stored. */
const forgetImages = async ({ blobs }: Backend) => {
  forgetMemory()
  const { keys } = await blobs.list('tiles', { limit: 10 })
  expect(keys.length).toBeGreaterThan(0)
  await blobs.delete('tiles', keys)
}

it.each(['with', 'without'])(
  'counts the same repairs on every template of a tile %s its stored image',
  async (image) => {
    const server = await createTestBackend()
    const whole = await create(server, 0, WANTED)
    // Overlaps the last three pixels, wanting 1 where the other wants 2.
    const overlapping = await create(server, WANTED.length - 3, [1, 1, 1])
    const overlappingPaint = await create(server, WANTED.length - 3, [_, 2, 2])
    await reportTile(server, CANVAS)
    if (image === 'without') await forgetImages(server)
    await paint(server, PAINTED)
    // Repaired: 1 over a 2 where 1 is wanted, and 2 over a 1 where 2 is wanted.
    expect(await credit(server, whole)).toEqual([{ placed: 12, correct: 6, repairs: 2 }])
    expect(await credit(server, overlapping)).toEqual([{ placed: 3, correct: 0, repairs: 0 }])
    expect(await credit(server, overlappingPaint)).toEqual([{ placed: 2, correct: 2, repairs: 1 }])
  },
)

it.each([
  { image: 'with', repairs: 1 },
  { image: 'without', repairs: 0 },
])(
  'credits a paint $image a stored image when its mask cannot be read',
  async ({ image, repairs }) => {
    const server = await createTestBackend()
    const templateId = await create(server, 0, [1, 1])
    await reportTile(server, [2, _])
    if (image === 'without') await forgetImages(server)
    else forgetMemory()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const get = server.blobs.get.bind(server.blobs)
    vi.spyOn(server.blobs, 'get').mockImplementation(async (namespace, key) => {
      if (namespace === 'derived') throw new Error('truncated object')
      return get(namespace, key)
    })
    await paint(server, [1, 1])
    expect(await credit(server, templateId)).toEqual([{ placed: 2, correct: 2, repairs }])
    expect(logged).toHaveBeenCalled()
  },
)

it.each([
  { image: 'with', repairs: 1 },
  { image: 'without', repairs: 0 },
])(
  'counts $repairs repairs on artwork newer than its tile $image a stored image',
  async ({ image, repairs }) => {
    const server = await createTestBackend()
    const templateId = await create(server, 0, [2, 2])
    await reportTile(server, [2, _])
    const update = await artwork([1, 1], { originX: '0', originY: '0' })
    const response = await server.app.fetch(
      authorized(`/admin/templates/${templateId}/versions`, update),
    )
    expect(response.status).toBe(201)
    if (image === 'without') await forgetImages(server)
    await paint(server, [1, 1])
    expect(await credit(server, templateId)).toEqual([{ placed: 2, correct: 2, repairs }])
  },
)

it("counts repairs of a draft on a tile last reported by someone who can't see it", async () => {
  const server = await createTestBackend()
  const shown = await create(server, 0, [1, 1])
  await publish(server, shown)
  const draft = await create(server, 0, [3, 3])
  await server.sql.insertAccessToken({
    tokenHash: await hashToken('PAINTER'),
    label: 'painter',
    scope: 'report',
    createdWithToken: 'a'.repeat(64),
    createdAt: millis(1),
  })
  await reportTile(server, [2, _], { authorization: 'Bearer PAINTER' })
  // The draft shows no progress for it, to administrators either.
  const statuses = await server.sql.readTemplateStatuses(3, true)
  expect(statuses.map(({ templateId }) => templateId)).toEqual([shown])
  await forgetImages(server)
  await paint(server, [3, 3])
  expect(await credit(server, draft)).toEqual([{ placed: 2, correct: 2, repairs: 1 }])
})

it("counts repairs on every template of a tile the server's own scan recorded, however many", async () => {
  const server = await createTestBackend()
  const templates: string[] = []
  for (let count = 0; count < 70; count++) templates.push(await create(server, 0, [1, 1]))
  const indices = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  indices.set([2, _])
  const canvas = await encodeIndexedPng(1000, 1000, indices)
  await fetchCanvasTiles(server, {
    season: 3,
    fetchImpl: async () => new Response(new Uint8Array(canvas)),
  })
  await forgetImages(server)
  await paint(server, [1, 1])
  for (const templateId of templates)
    expect(await credit(server, templateId)).toEqual([{ placed: 2, correct: 2, repairs: 1 }])
})

it('stores a mask again when the stored one turns out damaged', async () => {
  const server = await createTestBackend()
  await create(server, 0, [1, 1])
  await reportTile(server, [2, _])
  const { keys } = await server.blobs.list('derived', { limit: 10 })
  const [mask] = keys
  if (keys.length !== 1 || mask === undefined) throw new Error('expected one stored mask')
  const stored = await server.blobs.get('derived', mask)
  await server.blobs.put('derived', mask, new Uint8Array([1]))
  forgetMemory()
  await paint(server, [1, 1])
  expect(await server.blobs.get('derived', mask)).toEqual(stored)
})
