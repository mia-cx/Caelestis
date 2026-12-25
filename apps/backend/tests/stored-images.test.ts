import { encodeIndexedPng, sha256Hex, TRANSPARENT_INDEX } from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { portableJobs } from '../src/server/jobs.js'
import { authorized, createTestBackend } from './support/backend.js'
import { forgetMemory } from './support/memory.js'

/** Servers stored an image of every canvas observation until #1315. Theirs stay, and serve. */

type Backend = Awaited<ReturnType<typeof createTestBackend>>

const SEASON = 3

afterEach(() => vi.restoreAllMocks())

const canvas = async (row: readonly number[]) => {
  const indices = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  indices.set(row)
  const bytes = await encodeIndexedPng(1000, 1000, indices)
  return { bytes, hash: await sha256Hex(bytes) }
}

/** One-pixel artwork at the start of tile `x`/0. */
const create = async ({ app }: Backend, x: number, colour: number) => {
  const body = new FormData()
  const png = await encodeIndexedPng(1, 1, new Uint8Array([colour]))
  body.set('png', new File([new Uint8Array(png)], 'art.png'))
  const fields = { season: String(SEASON), name: 'Art', originX: String(x * 1000), originY: '0' }
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  const response = await app.fetch(authorized('/admin/templates', { method: 'POST', body }))
  expect(response.status).toBe(201)
  return (await response.json()) as { templateId: string; chunks: { hash: string }[] }
}

const now = () => Math.floor(Date.now() / 1000)

const upload = async ({ app }: Backend, x: number, image: Awaited<ReturnType<typeof canvas>>) => {
  const response = await app.fetch(
    authorized(`/telemetry/tiles/${x}/0/${image.hash}`, {
      method: 'PUT',
      body: new Uint8Array(image.bytes),
      headers: {
        'x-caelestis-season': String(SEASON),
        'x-caelestis-observed-at': String(now()),
        'x-caelestis-wplace-user-id': '41',
        'x-caelestis-display-name': 'Reporter',
      },
    }),
  )
  expect(response.status).toBe(200)
}

const offer = async ({ app }: Backend, x: number, sha256: string) => {
  const response = await app.fetch(
    authorized('/telemetry/tiles/offers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        wplaceUserId: 42,
        displayName: 'Painter',
        season: SEASON,
        offers: [{ tile: `${x}/0`, sha256, ts: now() }],
      }),
    }),
  )
  expect(response.status).toBe(200)
  const { wanted, acknowledged } = (await response.json()) as Record<string, string[]>
  return wanted?.length === 1 ? 'wanted' : acknowledged?.length === 1 ? 'acknowledged' : 'neither'
}

it('wants an upload only for a canvas it has not compared with the artwork on that tile', async () => {
  const server = await createTestBackend()
  await create(server, 0, 1)
  const [first, second] = [await canvas([1]), await canvas([2])]
  expect(await offer(server, 0, first.hash)).toBe('wanted')
  await upload(server, 0, first)
  await upload(server, 0, second)
  forgetMemory()
  // The canvas went back to how it was: counted before, so nothing to send.
  expect(await offer(server, 0, first.hash)).toBe('acknowledged')
  expect(await server.sql.readTemplateStatuses(SEASON, true)).toMatchObject([{ correct: 1 }])
  // The same picture on a tile that never showed it, and a hash nobody ever backed with bytes.
  await create(server, 1, 1)
  expect(await offer(server, 1, first.hash)).toBe('wanted')
  expect(await offer(server, 0, 'f'.repeat(64))).toBe('wanted')
  // Artwork the comparison didn't cover.
  await create(server, 0, 2)
  expect(await offer(server, 0, first.hash)).toBe('wanted')
})

it('does not take an offer on trust when the artwork cannot be read', async () => {
  const server = await createTestBackend()
  const { chunks } = await create(server, 0, 1)
  await server.blobs.delete(
    'chunks',
    chunks.map(({ hash }) => hash),
  )
  expect(await offer(server, 0, 'f'.repeat(64))).toBe('wanted')
  expect(await server.sql.readLatestTile(SEASON, { x: 0, y: 0 })).toBeNull()
})

it('still uses and serves the images an older server stored, and stores no more', async () => {
  const server = await createTestBackend()
  await create(server, 0, 1)
  const [old, bare, recent] = [await canvas([1]), await canvas([1, 1]), await canvas([2])]
  const key = `${old.hash}/${crypto.randomUUID()}`
  await server.blobs.put('tiles', key, old.bytes)
  await server.blobs.put('tiles', bare.hash, bare.bytes)
  // As the collector of an older server left it: registered, and due for deletion.
  await server.connection
    .prepare(
      `INSERT INTO tile_blob_objects (blob_key, sha256, state, discovered_at_ms, delete_attempts)
       VALUES (?, ?, 'candidate', 1, 0)`,
    )
    .bind(key, old.hash)
    .run()
  forgetMemory()
  // An upload of an image it already had, which never finished.
  await server.connection
    .prepare(
      `INSERT INTO tile_blob_objects (blob_key, sha256, state, discovered_at_ms, delete_attempts)
       VALUES (?, ?, 'uploading', 1, 0)`,
    )
    .bind(`${bare.hash}/${crypto.randomUUID()}`, bare.hash)
    .run()
  expect(await offer(server, 0, old.hash)).toBe('acknowledged')
  await upload(server, 0, recent)
  await portableJobs(server, { season: SEASON }, async () => {}).gc()
  expect([...(await server.blobs.list('tiles', { limit: 10 })).keys].sort()).toEqual(
    [key, bare.hash].sort(),
  )

  const read = (hash: string) => server.app.fetch(authorized(`/tiles/${hash}`))
  for (const image of [old, bare]) {
    const response = await read(image.hash)
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(image.bytes)
  }
  const missing = await read(recent.hash)
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: 'not found' })
})
