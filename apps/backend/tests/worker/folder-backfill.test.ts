import {
  encodeIndexedPng,
  type FolderBackfillJob,
  type FolderBackfillPreview,
  TILE_SIZE,
} from '@caelestis/shared'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ARCHIVE_ADMIN } from '../support/archive.js'
import { bundleWorker, openCloudflare } from '../support/cloudflare.js'
import { publishMuseum, serveMuseum, snapshotMs, tilePixels } from '../support/museum.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

let worker = ''
beforeAll(async () => {
  worker = await bundleWorker()
}, 60_000)

/** Every tile the import reads shows colour 1 at the first snapshot and 2 at the second. */
const museum = async (requests: string[]) => {
  const states = [
    [snapshotMs(1), tilePixels(1)],
    [snapshotMs(2), tilePixels(1, { 0: 2 })],
  ] as const
  const files = await publishMuseum({
    dailyArchives: {
      startMs: snapshotMs(1),
      endMs: snapshotMs(2),
      tiles: [2_047, 0, 1, 2].flatMap((x) =>
        [0, 1].map((y) => ({ tile: { x, y }, segments: [states] })),
      ),
    },
    recording: { startMs: snapshotMs(3), endMs: snapshotMs(3), tiles: [] },
  })
  return (request: Request): Response => {
    // Creating templates also asks Wplace for their tiles.
    if (new URL(request.url).hostname === 'backend.wplace.live')
      return new Response(null, { status: 503 })
    requests.push(request.url)
    return serveMuseum(files, request)
  }
}

describe('Cloudflare folder backfill', { timeout: 120_000 }, () => {
  it('imports every template below a folder into its own history, reading each tile once', async () => {
    const requests: string[] = []
    const cloudflare = await openCloudflare(worker, await museum(requests))
    cleanups.push(cloudflare.dispose)
    const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
      const response = await cloudflare.fetch(`${cloudflare.api}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${ARCHIVE_ADMIN}`, ...init.headers },
      })
      const text = await response.text()
      expect(response.ok, `${path}: ${text}`).toBe(true)
      return JSON.parse(text) as T
    }
    const json = (body: unknown) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const folder = await call<{ id: string }>(
      '/admin/nodes',
      json({ season: 0, parentId: null, name: 'Murals' }),
    )
    const child = await call<{ id: string }>(
      '/admin/nodes',
      json({ season: 0, parentId: folder.id, name: 'North' }),
    )
    // One template per palette colour the archive shows, on neighbouring tiles.
    const templates: string[] = []
    for (const [index, nodeId] of [folder.id, child.id].entries()) {
      const form = new FormData()
      form.set(
        'png',
        new File([await encodeIndexedPng(1, 1, new Uint8Array([index + 1]))], 'a.png'),
      )
      form.set('nodeId', nodeId)
      form.set('name', `Mural ${index + 1}`)
      form.set('originX', String(index * TILE_SIZE))
      form.set('originY', '0')
      const created = await call<{ templateId: string }>('/admin/templates', {
        method: 'POST',
        body: form,
      })
      templates.push(created.templateId)
    }

    const preview = await call<FolderBackfillPreview>(
      `/admin/backfill/folders/${folder.id}/preview`,
    )
    expect(preview.bases).toHaveLength(2)
    const started = await call<FolderBackfillJob>(
      `/admin/backfill/folders/${folder.id}/start`,
      json({
        versionIds: preview.bases.map((basis) => basis.versionId),
        snapshotId: preview.snapshots[0]?.id,
      }),
    )
    let job: FolderBackfillJob | null = started
    while (job?.status === 'running')
      job = await call<FolderBackfillJob | null>(`/admin/backfill/folders/${folder.id}/job`)

    // The recording's one hour adds a third snapshot, in which nobody had seen these tiles.
    expect(job).toMatchObject({
      status: 'completed',
      imported: 2 * preview.tileCount,
      skipped: preview.tileCount,
      failed: 0,
    })
    // Each tile's one segment has two parts, and an index names them.
    expect(requests.every((url) => url.startsWith('https://cdn.wplace.museum/'))).toBe(true)
    expect(requests.filter((url) => url.includes('/packs/'))).toHaveLength(
      preview.tileCount * 2 + 1,
    )
    const histories = await Promise.all(
      templates.map((id) =>
        call<{ samples: { correct: number; mismatched: number }[] }>(`/archive/templates/${id}`),
      ),
    )
    expect(histories.map((history) => history.samples)).toMatchObject([
      [
        { correct: 1, mismatched: 0 },
        { correct: 0, mismatched: 1 },
        { correct: null, mismatched: null },
      ],
      [
        { correct: 0, mismatched: 1 },
        { correct: 1, mismatched: 0 },
        { correct: null, mismatched: null },
      ],
    ])

    // A new version, as updating from the canvas makes, still reads the history imported before it.
    const update = new FormData()
    update.set('png', new File([await encodeIndexedPng(2, 1, new Uint8Array([1, 1]))], 'b.png'))
    update.set('originX', '0')
    update.set('originY', '0')
    await call(`/admin/templates/${templates[0]}/versions`, { method: 'POST', body: update })
    expect(
      (await call<{ samples: unknown[] }>(`/archive/templates/${templates[0]}`)).samples,
    ).toEqual(histories[0]?.samples)
  })
})
