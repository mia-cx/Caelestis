import {
  decodePng,
  encodeIndexedPng,
  LIVE_TILE_SECONDS,
  liveTilePath,
  sha256Hex,
  type TileCoord,
} from '@caelestis/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { authorized, createTestBackend } from './support/backend.js'

const SEASON = 3
/** The artwork's own tile, and one its 16:9 view shows beside it. */
const COVERED = { x: 100, y: 100 }
const NEIGHBOUR = { x: 99, y: 100 }
const ELSEWHERE = { x: 100, y: 102 }

const wplace = vi.fn<typeof fetch>()
beforeEach(() => {
  wplace.mockReset()
  vi.stubGlobal('fetch', wplace)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const picture = (colour: number, size = 1000) =>
  encodeIndexedPng(size, size, new Uint8Array(size * size).fill(colour))
const png = (bytes: Uint8Array) => new Response(new Uint8Array(bytes))

/** An open server with one template, one column wide and nearly a tile tall. */
const open = async (published = true) => {
  const { app } = await createTestBackend({ openAccess: true })
  const body = new FormData()
  const art = await encodeIndexedPng(1, 900, new Uint8Array(900).fill(1))
  body.set('png', new File([new Uint8Array(art)], 'art.png'))
  for (const [name, value] of Object.entries({
    name: 'Art',
    season: String(SEASON),
    originX: String(COVERED.x * 1000),
    originY: String(COVERED.y * 1000 + 50),
  }))
    body.set(name, value)
  const created = await app.fetch(authorized('/admin/templates', { method: 'POST', body }))
  expect(created.status).toBe(201)
  const { templateId } = (await created.json()) as { templateId: string }
  const patched = await app.fetch(
    authorized(`/admin/templates/${templateId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ published }),
    }),
  )
  expect(patched.status).toBe(200)
  const path = (tile: TileCoord, version?: string) => `/v1/${liveTilePath(SEASON, tile, version)}`
  return {
    /** As anyone, without a credential. */
    read: async (tile: TileCoord, version?: string, headers: Record<string, string> = {}) =>
      app.fetch(new Request(`https://backend.test${path(tile, version)}`, { headers })),
    readAsAdmin: async (tile: TileCoord) => app.fetch(authorized(path(tile))),
  }
}

it("passes on the current picture of tiles in a template's view, and asks for no others", async () => {
  const server = await open()
  const bytes = await picture(1)
  wplace.mockImplementation(async () => png(bytes))
  for (const tile of [COVERED, NEIGHBOUR]) {
    const response = await server.read(tile)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  }
  expect(wplace.mock.calls.map(([url]) => String(url))).toEqual([
    'https://backend.wplace.live/files/s3/tiles/100/100.png',
    'https://backend.wplace.live/files/s3/tiles/99/100.png',
  ])
  expect((await server.read(ELSEWHERE)).status).toBe(404)
  expect(wplace).toHaveBeenCalledTimes(2)
})

it("shows a draft's tiles only to those who can see drafts", async () => {
  const server = await open(false)
  wplace.mockImplementation(async () => png(await picture(1)))
  expect((await server.read(COVERED)).status).toBe(404)
  expect(wplace).not.toHaveBeenCalled()
  expect((await server.readAsAdmin(COVERED)).status).toBe(200)
  expect((await server.readAsAdmin(ELSEWHERE)).status).toBe(404)
})

it('asks Wplace once per interval, however many viewers and versions ask', async () => {
  const server = await open()
  const [before, after] = [await picture(1), await picture(2)]
  const version = await sha256Hex(after)
  wplace.mockImplementationOnce(async () => png(before))
  wplace.mockImplementation(async () => png(after))

  const early = await Promise.all([
    server.read(COVERED),
    server.read(COVERED, version),
    server.read(COVERED, 'b'.repeat(64)),
  ])
  for (const response of early) {
    expect(response.headers.get('etag')).toBe(`"${await sha256Hex(before)}"`)
    expect(response.headers.get('cache-control')).toBe(`private, max-age=${LIVE_TILE_SECONDS}`)
  }
  expect(wplace).toHaveBeenCalledTimes(1)

  const later = Date.now() + LIVE_TILE_SECONDS * 1_000
  vi.spyOn(Date, 'now').mockImplementation(() => later)
  const exact = await server.read(COVERED, version)
  expect(new Uint8Array(await exact.arrayBuffer())).toEqual(after)
  // The very picture the URL names can never change.
  expect(exact.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  const unchanged = await server.read(COVERED, undefined, { 'if-none-match': `"${version}"` })
  expect(unchanged.status).toBe(304)
  expect(wplace).toHaveBeenCalledTimes(2)
})

it('shows a tile nobody has painted as a transparent one', async () => {
  const server = await open()
  wplace.mockImplementation(async () => new Response('Not Found', { status: 404 }))
  const response = await server.read(NEIGHBOUR)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe(`private, max-age=${LIVE_TILE_SECONDS}`)
  const { width, height, pixels } = await decodePng(new Uint8Array(await response.arrayBuffer()))
  expect([width, height]).toEqual([1000, 1000])
  expect(pixels.every((_, at) => at % 4 !== 3 || pixels[at] === 0)).toBe(true)
  await server.read(NEIGHBOUR)
  expect(wplace).toHaveBeenCalledTimes(1)
})

it.each<[string, () => Promise<Response>]>([
  ['refuses', async () => new Response('slow down', { status: 429 })],
  ['is down', () => Promise.reject(new TypeError('fetch failed'))],
  ['sends a page', async () => new Response('<html></html>')],
  ['sends another size', async () => png(await picture(1, 10))],
  ['sends too much', async () => new Response(new Uint8Array(8 * 1024 * 1024 + 1))],
])('answers 502 when Wplace %s, without asking again at once', async (_case, answer) => {
  const server = await open()
  wplace.mockImplementation(answer)
  const response = await server.read(COVERED)
  expect(response.status).toBe(502)
  expect(await response.json()).toEqual({ error: expect.stringContaining('Wplace') })
  expect((await server.read(COVERED)).status).toBe(502)
  expect(wplace).toHaveBeenCalledTimes(1)
})

it.each(['/canvas/2048/0?season=3', '/canvas/0/0', '/canvas/0/0?season=3&v=nope'])(
  'refuses %s',
  async (path) => {
    const { app } = await createTestBackend()
    expect((await app.fetch(authorized(path))).status).toBe(400)
  },
)
