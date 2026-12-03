// @vitest-environment happy-dom

import {
  type ArchiveSource,
  type BackfillClients,
  localBackfillClient,
  MemoryBackfillStorage,
  seedTileObservation,
  TemplateBackfill,
} from '@caelestis/backend/testing'
import {
  encodeIndexedPng,
  millis,
  seconds,
  sha256Hex,
  TRANSPARENT_INDEX,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type ApiError,
  chunkImageUrl,
  getAlarms,
  getArchiveHistory,
  getCanvas,
  getContributions,
  getHistory,
  getLeaderboard,
  getManifest,
  getPainterHistory,
  getPainterTotals,
  getProgressHistory,
  getServer,
  getStatus,
  getTemplateProgressHistory,
  getTileHistory,
  serverAssetUrl,
  tileImageUrl,
  writeConnection,
} from '../lib/api/client'
import { combineArchiveSamples } from '../lib/components/stats/archive-history'
import {
  combineProgressSamples,
  mergeObservedProgress,
} from '../lib/components/stats/progress-history'
import { adminToken, authorized, createTestBackend, frontendFetch } from './backend'

const fixtureNow = 1_700_010_000
const range = { from: fixtureNow - 172_800, to: fixtureNow + 3_600 }

const json = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(fixtureNow * 1_000)
  localStorage.clear()
  writeConnection('https://backend.test', adminToken)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const createPublishedTemplate = async (backfillClients?: BackfillClients) => {
  const backend = await createTestBackend({
    openAccess: true,
    clock: () => millis(fixtureNow * 1_000),
    ...(backfillClients === undefined ? {} : { backfillClients }),
  })
  const nodeResponse = await backend.app.fetch(
    authorized('/admin/nodes', {
      method: 'POST',
      ...json({ season: 3, parentId: null, name: 'Boundary folder' }),
    }),
  )
  expect(nodeResponse.status).toBe(201)
  const node = (await nodeResponse.json()) as { id: string }

  const artwork = await encodeIndexedPng(1, 1, new Uint8Array([1]))
  const form = new FormData()
  form.set('png', new File([Uint8Array.from(artwork)], 'boundary.png', { type: 'image/png' }))
  form.set('nodeId', node.id)
  form.set('name', 'Boundary artwork')
  form.set('originX', '4')
  form.set('originY', '8')
  const templateResponse = await backend.app.fetch(
    authorized('/admin/templates', { method: 'POST', body: form }),
  )
  expect(templateResponse.status).toBe(201)
  const template = (await templateResponse.json()) as {
    templateId: string
    versionId: string
    chunks: readonly { hash: string }[]
  }

  const publication = await backend.app.fetch(
    authorized(`/admin/templates/${template.templateId}`, {
      method: 'PATCH',
      ...json({ published: true, name: 'Published boundary artwork' }),
    }),
  )
  expect(publication.status).toBe(200)
  return { backend, node, template }
}

const seedTelemetry = async (
  backend: Awaited<ReturnType<typeof createTestBackend>>,
  template: { readonly templateId: string },
  observedAt = fixtureNow - 600,
  paintAt = observedAt,
) => {
  const upload = async (indices: Uint8Array, observedAt: number) => {
    const canvas = await encodeIndexedPng(1_000, 1_000, indices)
    const hash = await sha256Hex(canvas)
    const uploaded = await backend.app.fetch(
      authorized(`/telemetry/tiles/0/0/${hash}`, {
        method: 'PUT',
        headers: {
          'content-type': 'image/png',
          'x-caelestis-season': '3',
          'x-caelestis-observed-at': String(observedAt),
          'x-caelestis-wplace-user-id': '42',
          'x-caelestis-display-name': 'Boundary%20Painter',
        },
        body: Uint8Array.from(canvas),
      }),
    )
    expect(uploaded.status).toBe(200)
    return { canvas, hash }
  }

  const correct = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  correct[8_004] = 1
  const initial = await upload(correct, observedAt)
  await backend.blobs.put('archives', initial.hash, initial.canvas)
  const painted = await backend.app.fetch(
    authorized('/telemetry/paints', {
      method: 'POST',
      ...json({
        eventId: '01890f3e-7b2c-7abc-8def-012345678901',
        wplaceUserId: 42,
        displayName: 'Boundary Painter',
        season: 3,
        ts: paintAt,
        tiles: [{ x: 0, y: 0, pixels: { x: [4], y: [8], colors: [2] } }],
        painted: 1,
      }),
    }),
  )
  expect(painted.status).toBe(200)
  expect(await painted.json()).toMatchObject({ accepted: true, partial: false })
  await backend.counters.alarm()

  const regression = await upload(
    new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX),
    observedAt + 300,
  )
  return { hash: regression.hash, initialHash: initial.hash, templateId: template.templateId }
}

const archiveTemplateId = '01890f3e-7b2c-7abc-8def-012345678911'
const archiveVersionId = '01890f3e-7b2c-7abc-8def-012345678912'
const archiveSnapshot = { id: 7, at: fixtureNow - 7_200 }

const backfillClients = () => {
  const importers = new Map<string, TemplateBackfill>()
  const client: BackfillClients = (templateId) => {
    const importer = importers.get(templateId)
    if (importer === undefined) throw new Error(`Archive importer is not ready for ${templateId}`)
    return localBackfillClient(importer)
  }
  return { client, importers }
}

const seedArchive = async (backend: Awaited<ReturnType<typeof createTestBackend>>) => {
  const chunk = await encodeIndexedPng(1, 1, new Uint8Array([1]))
  const chunkHash = await sha256Hex(chunk)
  await backend.blobs.put('chunks', chunkHash, chunk)
  await backend.sql.createTemplate({
    templateId: archiveTemplateId,
    versionId: archiveVersionId,
    surface: WORLD_TEMPLATE_SURFACE,
    season: 0,
    nodeId: null,
    name: 'Archived boundary artwork',
    createdWithToken: 'a'.repeat(64),
    createdByUserId: null,
    createdAt: millis(fixtureNow * 1_000),
    bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    totalPixels: 1,
    chunks: [{ tileX: 0, tileY: 0, hash: chunkHash }],
  })
  const pixels = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  pixels[0] = 1
  const source: ArchiveSource = {
    snapshots: async () => [archiveSnapshot],
    tile: async () => pixels,
  }
  return new TemplateBackfill(
    new MemoryBackfillStorage(),
    backend.sql,
    backend.blobs,
    source,
    () => fixtureNow * 1_000,
  )
}

describe('frontend API client against the built backend', () => {
  it('reads painter totals for a large folder sharing one progress window', async () => {
    const ids = Array.from(
      { length: 410 },
      (_, index) => `01890f3e-7b2c-7abc-8def-${String(index).padStart(12, '0')}`,
    )
    const start = seconds(range.from)
    const end = seconds(range.to)
    const backend = await createTestBackend({ openAccess: true })
    const read = frontendFetch(backend.app)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      new TextEncoder().encode(url).length >= 16_384
        ? new Response(null, { status: 414 })
        : read(url, init),
    )
    await expect(
      getPainterTotals(ids, start, end, { windows: ids.map((id) => ({ id, start, end })) }),
    ).resolves.toEqual({ painters: [] })
  })

  it('reads current public branding and serves exact versioned image bytes without credentials', async () => {
    const backend = await createTestBackend({ openAccess: true })
    const updated = await backend.app.fetch(
      authorized('/admin/server', {
        method: 'PATCH',
        ...json({
          name: 'United Pixels',
          homeCopy: 'Welcome **painters**',
          discordInviteUrl: 'https://discord.gg/pixels',
          logoText: 'UP',
        }),
      }),
    )
    expect(updated.status).toBe(200)
    const bytes = await encodeIndexedPng(2, 1, new Uint8Array([1, 2]))
    const uploaded = await backend.app.fetch(
      authorized('/admin/server/assets/preview', {
        method: 'PUT',
        body: Uint8Array.from(bytes),
      }),
    )
    expect(uploaded.status).toBe(200)
    const read = frontendFetch(backend.app)
    vi.stubGlobal('fetch', read)
    const server = await getServer()
    expect(server).toMatchObject({
      name: 'United Pixels',
      homeCopy: 'Welcome **painters**',
      discordInviteUrl: 'https://discord.gg/pixels',
      logoText: 'UP',
      previewImage: { contentType: 'image/png' },
    })
    if (server.previewImage === undefined) throw new Error('no preview image')
    // The browser loads the image anonymously, from the URL the client builds.
    const image = await read(serverAssetUrl('preview', server.previewImage))
    expect(image.status).toBe(200)
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes)
  })
  it('reads a published template lifecycle and authenticated chunk through its browser transport', async () => {
    const { backend, node, template } = await createPublishedTemplate()
    const requests: Request[] = []
    vi.stubGlobal('fetch', frontendFetch(backend.app, requests))
    const objectUrl = vi.fn(() => 'blob:boundary-artwork')
    vi.spyOn(URL, 'createObjectURL').mockImplementation(objectUrl)

    const manifest = await getManifest(3)
    expect(manifest.nodes).toContainEqual(expect.objectContaining({ id: node.id }))
    expect(manifest.templates).toContainEqual(
      expect.objectContaining({ id: template.templateId, name: 'Published boundary artwork' }),
    )
    await expect(chunkImageUrl(template.chunks[0]?.hash ?? '')).resolves.toBe(
      'blob:boundary-artwork',
    )
    expect(requests.map((request) => request.url)).toEqual([
      'https://backend.test/v1/manifest?season=3',
      `https://backend.test/v1/chunks/${template.chunks[0]?.hash}`,
    ])
    expect(requests[1]?.headers.get('authorization')).toBe(`Bearer ${adminToken}`)
  })

  it('reads earlier progress through the lifetime client after artwork replacement', async () => {
    vi.mocked(Date.now).mockReturnValue((fixtureNow - 1_000) * 1_000)
    const { backend, template } = await createPublishedTemplate()
    vi.mocked(Date.now).mockReturnValue(fixtureNow * 1_000)
    await seedTelemetry(backend, template)
    vi.mocked(Date.now).mockReturnValue((fixtureNow - 100) * 1_000)
    const png = await encodeIndexedPng(1, 1, new Uint8Array([2]))
    const body = new FormData()
    body.set('png', new File([Uint8Array.from(png)], 'updated.png'))
    body.set('originX', '4')
    body.set('originY', '8')
    const replaced = await backend.app.fetch(
      authorized(`/admin/templates/${template.templateId}/versions`, {
        method: 'POST',
        body,
      }),
    )
    expect(replaced.status).toBe(201)
    const requests: Request[] = []
    vi.stubGlobal('fetch', frontendFetch(backend.app, requests))
    const history = await getTemplateProgressHistory(
      template.templateId,
      fixtureNow - 1_000,
      fixtureNow + 600,
    )
    expect(history.templateId).toBe(template.templateId)
    expect(history.samples).toContainEqual({
      at: fixtureNow - 600,
      correct: 1,
      mismatched: 0,
      total: 1,
      revision: template.versionId,
    })
    expect(new URL(requests[0]?.url ?? '').searchParams.has('version')).toBe(false)
    const cut = fixtureNow - 500
    const capped = await getTemplateProgressHistory(template.templateId, cut, fixtureNow + 600, cut)
    expect(capped.samples).not.toContainEqual(expect.objectContaining({ correct: 1 }))
    expect(capped.samples.every((sample) => sample.at >= cut)).toBe(true)
    expect(new URL(requests.at(-1)?.url ?? '').searchParams.get('notBefore')).toBe(String(cut))
  })

  it('keeps retained-state revision boundaries when merging imported history without later reports', async () => {
    const backfill = backfillClients()
    const backend = await createTestBackend({ backfillClients: backfill.client })
    const importer = await seedArchive(backend)
    backfill.importers.set(archiveTemplateId, importer)
    const job = await importer.start(
      { kind: 'template', id: archiveTemplateId },
      [archiveVersionId],
      archiveSnapshot.id,
    )
    for (let step = 0; step < job.total; step += 1) await importer.step()
    const hash = 'd'.repeat(64)
    await seedTileObservation(backend.sql, {
      season: 0,
      tile: { x: 0, y: 0 },
      hash,
      observedAt: millis((fixtureNow - 3_600) * 1_000),
      reportedAt: seconds(fixtureNow - 3_600),
      reportedWithToken: 'a'.repeat(64),
      reportedByUserId: 42,
    })
    await backend.sql.writeTileMeasurements(archiveVersionId, { x: 0, y: 0 }, [
      { hash, correct: 1, wrong: 0, blank: 0 },
    ])
    const original = await backend.sql.readTemplateVersion(archiveVersionId)
    if (original === null) throw new Error('Missing archive artwork')
    const replacementId = '01890f3e-7b2c-7abc-8def-012345678913'
    await backend.sql.addTemplateVersion({
      ...original,
      versionId: replacementId,
      createdAt: millis((fixtureNow + 300) * 1_000),
      chunks: [{ tileX: 0, tileY: 0, hash: 'e'.repeat(64) }],
    })
    await backend.sql.writeTileMeasurements(replacementId, { x: 0, y: 0 }, [
      { hash, correct: 0, wrong: 1, blank: 0 },
    ])
    vi.stubGlobal('fetch', frontendFetch(backend.app))
    const imported = await getArchiveHistory(archiveTemplateId, archiveVersionId)
    const native = await getTemplateProgressHistory(
      archiveTemplateId,
      fixtureNow - 8_000,
      fixtureNow + 600,
    )
    const merged = mergeObservedProgress(
      combineArchiveSamples([imported]),
      combineProgressSamples([native.samples]),
    )
    expect(merged.map(({ at, correct, archive }) => [at, correct, archive])).toEqual([
      [archiveSnapshot.at, 1, true],
      [fixtureNow, 1, false],
      [fixtureNow + 300, 0, false],
    ])
  })

  it('reads populated telemetry from real canvas and paint reports', async () => {
    const { backend, template } = await createPublishedTemplate()
    const telemetry = await seedTelemetry(backend, template)
    vi.stubGlobal('fetch', frontendFetch(backend.app))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:boundary-canvas')

    const templateIds = [template.templateId]
    const [
      status,
      alarms,
      progress,
      history,
      totals,
      painterHistory,
      contributions,
      leaderboard,
      canvas,
      tiles,
    ] = await Promise.all([
      getStatus(3),
      getAlarms(3),
      getProgressHistory(template.templateId, template.versionId, range.from, range.to),
      getHistory(templateIds, range.from, range.to, { maxResolution: 60 }),
      getPainterTotals(templateIds, range.from, range.to, { limit: 10 }),
      getPainterHistory(templateIds, [42], range.from, range.to, { maxResolution: 60 }),
      getContributions(templateIds, range.from, range.to),
      getLeaderboard(3, { templateIds, from: range.from, to: range.to, limit: 10 }),
      getCanvas(3),
      getTileHistory(0, 0, 3, range.from, range.to),
    ])

    expect(status.templates).toContainEqual(
      expect.objectContaining({ templateId: template.templateId, correct: 0, blank: 1, total: 1 }),
    )
    expect(alarms.alarms).toContainEqual(
      expect.objectContaining({
        templateId: template.templateId,
        kind: 'regression',
        pixelsLost: 1,
      }),
    )
    expect(progress.versionId).toBe(template.versionId)
    expect(progress.samples).toContainEqual(expect.objectContaining({ correct: 0, total: 1 }))
    expect(history.buckets).toContainEqual(
      expect.objectContaining({ templateId: template.templateId, placed: 1, correct: 1 }),
    )
    expect(totals.painters).toContainEqual(
      expect.objectContaining({ wplaceUserId: 42, displayName: 'Boundary Painter', correct: 1 }),
    )
    const cappedTotals = await getPainterTotals(templateIds, range.from, range.to, {
      windows: [{ id: template.templateId, start: null, end: seconds(range.from + 1) }],
    })
    expect(cappedTotals.painters).toEqual([])
    expect(painterHistory.buckets).toContainEqual(
      expect.objectContaining({ templateId: template.templateId, wplaceUserId: 42, correct: 1 }),
    )
    expect(contributions.days).toContainEqual(
      expect.objectContaining({ templateId: template.templateId, wplaceUserId: 42, correct: 1 }),
    )
    expect(leaderboard.entries).toContainEqual(
      expect.objectContaining({ wplaceUserId: 42, displayName: 'Boundary Painter', correct: 1 }),
    )
    expect(canvas.tiles).toContainEqual(
      expect.objectContaining({ tile: '0/0', hash: telemetry.hash }),
    )
    expect(tiles.frames).toContainEqual(expect.objectContaining({ hash: telemetry.hash }))
    await expect(tileImageUrl(telemetry.initialHash)).resolves.toBe('blob:boundary-canvas')
    await expect(tileImageUrl(`archive:${telemetry.initialHash}`)).resolves.toBe(
      'blob:boundary-canvas',
    )

    await expect(getTileHistory(-1, 0, 3, range.from, range.to)).rejects.toMatchObject({
      status: 400,
      message: 'tile coordinates must be on the canvas',
    } satisfies Partial<ApiError>)
  })

  it('lists a painter whose only placement follows the first capture in the same bucket', async () => {
    const { backend, template } = await createPublishedTemplate()
    const firstCapture = fixtureNow - 570
    const paintAt = firstCapture + 10
    await seedTelemetry(backend, template, firstCapture, paintAt)
    vi.stubGlobal('fetch', frontendFetch(backend.app))

    const ids = [template.templateId]
    const end = firstCapture + 301
    const { painters } = await getPainterTotals(ids, firstCapture, end)
    expect(painters).toMatchObject([
      { wplaceUserId: 42, displayName: 'Boundary Painter', placed: 1, correct: 1 },
    ])
    await expect(getPainterTotals(ids, firstCapture + 30, end)).resolves.toEqual({ painters: [] })
    await expect(
      getPainterTotals(ids, firstCapture, end, {
        windows: [{ id: template.templateId, start: seconds(firstCapture), end: null }],
      }),
    ).resolves.toEqual({ painters: [] })
  })

  it('reflects admin changes through client reads and keeps archive compatibility', async () => {
    const backfill = backfillClients()
    const { backend, template } = await createPublishedTemplate(backfill.client)
    const importer = await seedArchive(backend)
    backfill.importers.set(archiveTemplateId, importer)
    const job = await importer.start(
      { kind: 'template', id: archiveTemplateId },
      [archiveVersionId],
      archiveSnapshot.id,
    )
    for (let step = 0; step < job.total; step += 1) await importer.step()
    const renamed = await backend.app.fetch(
      authorized('/admin/server', { method: 'PATCH', ...json({ name: 'Boundary server' }) }),
    )
    expect(renamed.status).toBe(200)
    vi.stubGlobal('fetch', frontendFetch(backend.app))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:archive-frame')

    await expect(getServer()).resolves.toMatchObject({ name: 'Boundary server' })
    await expect(getArchiveHistory(archiveTemplateId, archiveVersionId)).resolves.toMatchObject({
      basis: { templateId: archiveTemplateId, versionId: archiveVersionId },
      samples: [{ snapshotId: archiveSnapshot.id, correct: 1, mismatched: 0, total: 1 }],
    })
    const frames = await getArchiveHistory(archiveTemplateId, archiveVersionId, { x: 0, y: 0 })
    expect(frames.frames).toHaveLength(1)
    const hash = frames.frames[0]?.hash
    if (hash === null || hash === undefined)
      throw new Error('Archive importer did not persist a frame')
    await expect(tileImageUrl(`archive:${hash}`)).resolves.toBe('blob:archive-frame')
    await expect(
      getArchiveHistory('01890f3e-7b2c-7abc-8def-012345678901', template.versionId),
    ).resolves.toEqual({
      source: 'eralyon',
      basis: null,
      samples: [],
      frames: [],
    })
    await expect(tileImageUrl(`archive:${'b'.repeat(64)}`)).rejects.toMatchObject({ status: 404 })
  })
})
