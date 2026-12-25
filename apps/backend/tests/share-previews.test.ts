import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeIndexedPng, PALETTE_RGB } from '@caelestis/shared'
import { FilesystemObjectStorage } from '@caelestis/storage/filesystem'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { IN_PROCESS_READ } from '../src/auth/middleware.js'
import { publishSocialImages } from '../src/server/social.js'
import { authorized, createTestBackend } from './support/backend.js'
import { publishMuseum, serveMuseum, snapshotMs, tilePixels } from './support/museum.js'

const tile = { x: 70, y: 3 }
const DAY = 24 * 100

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const picture = async (size: number, colour: number) =>
  new Response(
    new Uint8Array(await encodeIndexedPng(size, size, new Uint8Array(size * size).fill(colour))),
  )

it('publishes a share GIF from the archive and the live canvas, with no stored tiles', async () => {
  const museum = await publishMuseum({
    dailyArchives: {
      startMs: snapshotMs(DAY),
      endMs: snapshotMs(DAY + 1),
      tiles: [{ tile, segments: [[[snapshotMs(DAY), tilePixels(5)]]] }],
    },
    recording: {
      startMs: snapshotMs(DAY + 24),
      endMs: snapshotMs(DAY + 48),
      tiles: [{ tile, segments: [[[snapshotMs(DAY + 30), tilePixels(6)]]] }],
    },
  })
  // The renderer pauses before it tries a failed read again. Nothing here gains from waiting.
  const startTimer = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) =>
    startTimer(run, 0)) as typeof setTimeout)
  let archiveFailures = 1
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const { hostname } = new URL(request.url)
    if (hostname === 'backend.wplace.live') return picture(1_000, 7)
    if (hostname === 'tile.openstreetmap.org') return picture(256, 1)
    // One read of hundreds fails for a moment.
    if (request.url.includes('/packs/') && archiveFailures-- > 0)
      return new Response(null, { status: 503 })
    return serveMuseum(museum, request)
  })
  const { app, blobs } = await createTestBackend({
    backfill: () => ({
      preview: () => Promise.reject(new Error('unused')),
      start: () => Promise.reject(new Error('unused')),
      job: () => Promise.reject(new Error('unused')),
      cancel: () => Promise.reject(new Error('unused')),
      history: async () => ({
        ok: true,
        usage: { rowsRead: 0, rowsWritten: 0, measuredQueries: 0, unmeasuredQueries: 0 },
        value: {
          source: 'eralyon',
          basis: null,
          samples: [
            {
              at: snapshotMs(DAY) / 1_000,
              snapshotId: DAY,
              correct: 0,
              mismatched: 1,
              total: 1,
            },
          ],
          frames: [],
        },
      }),
    }),
  })
  const body = new FormData()
  body.set(
    'png',
    new File([new Uint8Array(await encodeIndexedPng(1, 1, new Uint8Array([7])))], 'a.png'),
  )
  const fields = { name: 'Art', season: '0', originX: '70500', originY: '3500' }
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  const created = await app.fetch(authorized('/admin/templates', { method: 'POST', body }))
  const { templateId } = (await created.json()) as { templateId: string }
  await app.fetch(
    authorized(`/admin/templates/${templateId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ published: true }),
    }),
  )

  const directory = await mkdtemp(join(tmpdir(), 'caelestis-previews-'))
  try {
    const storage = new FilesystemObjectStorage(directory)
    await publishSocialImages(
      async (path) => {
        const url = `https://self.invalid/v1/${path}${path === 'manifest' ? '?season=0' : ''}`
        const response = await app.fetch(new Request(url), { [IN_PROCESS_READ]: true })
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
        return response
      },
      storage,
      'https://museum.test',
    )
    const saved = await storage.get(`social/v2/0/${templateId}.gif`)
    if (saved === null) throw new Error('Expected a stored preview')
    const { data, info } = await sharp(saved.bytes, { animated: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const frames = info.height / 360
    const centres = Array.from({ length: frames }, (_, frame) => {
      const offset = ((frame * 360 + 180) * info.width + 320) * 3
      return [...data.subarray(offset, offset + 3)]
    })
    expect(centres).toEqual([5, 6, 7].map((index) => PALETTE_RGB[index]))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  expect((await blobs.list('tiles', { limit: 1 })).keys).toEqual([])
  // Hundreds of canvas decodes and a GIF: under a second of work, but several on a busy machine.
}, 30_000)
