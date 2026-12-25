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
  combineArchiveSamples,
  combineProgressSamples,
  encodeIndexedPng,
  mergeObservedProgress,
  millis,
  type ProgressWindow,
  progressHistoryCutoff,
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
  getCanvasTile,
  getContributions,
  getHistory,
  getLeaderboard,
  getManifest,
  getPainterHistory,
  getPainterTotals,
  getProgressHistory,
  getScopeProgressHistory,
  getServer,
  getStatus,
  getTemplateProgressHistory,
  serverAssetUrl,
  writeConnection,
} from '../lib/api/client'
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
  // Both as a server from before #1315 left them: servers store no canvas images any more.
  await backend.blobs.put('tiles', initial.hash, initial.canvas)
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

const seedArchive = async (
  backend: Awaited<ReturnType<typeof createTestBackend>>,
  createdAt = fixtureNow,
) => {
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
    createdAt: millis(createdAt * 1_000),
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

  it('sums a 181-template folder in one compact request, as per-template reads on an older server do', async () => {
    const archive = backfillClients()
    const noArchive = localBackfillClient({
      preview: () => Promise.reject(new Error('no archive')),
      start: () => Promise.reject(new Error('no archive')),
      job: async () => null,
      cancel: async () => null,
      history: async () => ({ source: 'eralyon', basis: null, samples: [], frames: [] }),
    })
    const backend = await createTestBackend({
      backfillClients: (id) => (archive.importers.has(id) ? archive.client(id) : noArchive),
    })
    const importer = await seedArchive(backend, fixtureNow - 9_000)
    archive.importers.set(archiveTemplateId, importer)
    const job = await importer.start(
      { kind: 'template', id: archiveTemplateId },
      [archiveVersionId],
      archiveSnapshot.id,
    )
    for (let step = 0; step < job.total; step += 1) await importer.step()

    const observe = async (versionId: string, x: number, at: number, correct: number) => {
      const hash = `${at.toString(16)}${x.toString(16).padStart(4, '0')}`.padStart(64, '0')
      await seedTileObservation(backend.sql, {
        season: 0,
        tile: { x, y: 0 },
        hash,
        observedAt: millis(at * 1_000),
        reportedAt: seconds(at),
        reportedWithToken: 'a'.repeat(64),
        reportedByUserId: 42,
      })
      await backend.sql.writeTileMeasurements(versionId, { x, y: 0 }, [
        { hash, correct, wrong: 4 - correct, blank: 0 },
      ])
    }
    // The imported template's native line begins after its snapshot, so the archive hands over.
    await observe(archiveVersionId, 0, fixtureNow - 3_600, 1)

    const uuid = (n: number) => `01890f3e-7b2c-7abc-8def-${String(n).padStart(12, '0')}`
    const templates: { id: string; version: string; progressWindow?: ProgressWindow }[] = [
      { id: archiveTemplateId, version: archiveVersionId },
    ]
    for (let index = 1; index <= 180; index += 1) {
      const id = uuid(index)
      const version = uuid(1_000 + index)
      await backend.sql.createTemplate({
        templateId: id,
        versionId: version,
        surface: WORLD_TEMPLATE_SURFACE,
        season: 0,
        nodeId: null,
        name: `Strawberry ${index}`,
        createdWithToken: 'a'.repeat(64),
        createdByUserId: null,
        createdAt: millis((fixtureNow - 8_000) * 1_000),
        bbox: { minX: index * 1_000, minY: 0, maxX: index * 1_000 + 2, maxY: 2 },
        totalPixels: 4,
        chunks: [{ tileX: index, tileY: 0, hash: 'b'.repeat(64) }],
      })
      await observe(version, index, fixtureNow - 6_000, index % 4)
      // Staggered, so every observation changes the sum and carries the scope's revision.
      await observe(version, index, fixtureNow - 1_200 - index, (index % 4) + 1)
      // Mixed windows: some open late, some close early, some both.
      const start = index % 3 === 0 ? seconds(fixtureNow - 5_000) : null
      const end = index % 5 === 0 ? seconds(fixtureNow - 2_000) : null
      templates.push({
        id,
        version,
        ...(start === null && end === null ? {} : { progressWindow: { start, end } }),
      })
    }
    // One artwork replacement, so a revision boundary joins the sum.
    const replaced = await backend.sql.readTemplateVersion(uuid(1_007))
    if (replaced === null) throw new Error('Missing replaced artwork')
    await backend.sql.addTemplateVersion({
      ...replaced,
      versionId: uuid(2_007),
      createdAt: millis((fixtureNow - 3_000) * 1_000),
    })
    await observe(uuid(2_007), 7, fixtureNow - 600, 2)

    const requests: Request[] = []
    vi.stubGlobal('fetch', frontendFetch(backend.app, requests))
    const range = { from: 0, to: progressHistoryCutoff(fixtureNow) }
    const summed = await getScopeProgressHistory(templates, range)
    expect(requests).toHaveLength(1)
    const samples = summed.archive.length + summed.observed.length + summed.fullArchive.length
    expect(summed.observed.length).toBeGreaterThan(100)
    // A sample's size is independent of how many templates the scope sums.
    expect(JSON.stringify(summed).length).toBeLessThan(samples * 200)

    // A server that predates the scope route answers 404; the client sums each template's reads.
    const olderServer = frontendFetch(backend.app, requests)
    let probes = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return olderServer(input, init)
      probes += 1
      return new Response(null, { status: 404 })
    })
    requests.length = 0
    expect(await getScopeProgressHistory(templates, range)).toEqual(summed)
    expect(requests.length).toBeGreaterThan(templates.length * 2)
    // Another graph on the same server reads per template without asking again.
    await getScopeProgressHistory(templates.slice(1), range)
    expect(probes).toBe(1)
    expect(summed.archive.map(({ at }) => at)).toContain(archiveSnapshot.at)
    expect(summed.observed.filter(({ correct }) => correct !== null).length).toBeGreaterThan(1)
    // Seeding 181 templates and replaying every one twice takes seconds, not a flaky wait.
  }, 30_000)

  it('reads a tile as Wplace shows it now, and knows whether that is the one it heard of', async () => {
    const { backend } = await createPublishedTemplate()
    const picture = await encodeIndexedPng(1_000, 1_000, new Uint8Array(1_000_000).fill(1))
    const heard = await sha256Hex(picture)
    const wplace = vi.fn(async () => new Response(new Uint8Array(picture)))
    const client = frontendFetch(backend.app)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('https://backend.wplace.live/') ? wplace() : client(input, init),
    )
    const shown: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      shown.push(blob as Blob)
      return `blob:${shown.length}`
    })
    const tile = { x: 0, y: 0 }
    await getServer()

    await expect(getCanvasTile(3, tile, heard)).resolves.toEqual({ url: 'blob:1', final: true })
    expect(new Uint8Array(await (shown[0] as Blob).arrayBuffer())).toEqual(picture)
    await expect(getCanvasTile(3, tile, 'b'.repeat(64))).resolves.toEqual({
      url: 'blob:2',
      final: false,
    })
    // No template shows this one, which the server says itself: no older server to fall back for.
    await expect(getCanvasTile(3, { x: 900, y: 900 }, heard)).rejects.toMatchObject({
      status: 404,
      explained: true,
    })
  })

  it('reads the stored tile from a server that predates the live one, and stops asking it', async () => {
    const { backend, template } = await createPublishedTemplate()
    const telemetry = await seedTelemetry(backend, template)
    const requests: Request[] = []
    const client = frontendFetch(backend.app, requests)
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      // How the backend's router answers a path it doesn't have.
      String(input).includes('/canvas/')
        ? new Response('404 Not Found', { status: 404 })
        : client(input, init),
    )
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stored')
    await getServer()
    requests.length = 0
    const read = () => getCanvasTile(3, { x: 0, y: 0 }, telemetry.initialHash)
    await expect(read()).resolves.toEqual({ url: 'blob:stored', final: true })
    vi.stubGlobal('fetch', client)
    await expect(read()).resolves.toEqual({ url: 'blob:stored', final: true })
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual(
      Array(2).fill(`/v1/tiles/${telemetry.initialHash}`),
    )
  })

  it('reads when a template’s timelapse was frozen, which finishing it later doesn’t move', async () => {
    const { backend, template } = await createPublishedTemplate()
    vi.stubGlobal('fetch', frontendFetch(backend.app))
    const patchAt = async (at: number, change: Record<string, boolean>) => {
      vi.mocked(Date.now).mockReturnValue(at)
      const response = await backend.app.fetch(
        authorized(`/admin/templates/${template.templateId}`, { method: 'PATCH', ...json(change) }),
      )
      expect(response.status).toBe(200)
      return (await getManifest(3)).templates[0]
    }
    const monday = fixtureNow * 1_000
    const friday = monday + 4 * 86_400_000
    const [frozen, finished] = [{ timelapseFrozen: true }, { finished: true }]
    expect(await patchAt(monday, frozen)).toMatchObject({ ...frozen, timelapseFrozenAt: monday })
    expect(await patchAt(friday, frozen)).toMatchObject({ ...frozen, timelapseFrozenAt: monday })
    expect(await patchAt(friday, finished)).toMatchObject({
      finishedAt: friday,
      timelapseFrozenAt: monday,
    })

    const thawed = await patchAt(friday, { finished: false, timelapseFrozen: false })
    expect(thawed).toMatchObject({ finishedAt: null, timelapseFrozen: false })
    expect(thawed).not.toHaveProperty('timelapseFrozenAt')
    // Finishing one that isn't frozen freezes it then.
    expect(await patchAt(friday, finished)).toMatchObject({ timelapseFrozenAt: friday })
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

    await expect(getCanvas(-1)).rejects.toMatchObject({
      status: 400,
      message: 'season must be a non-negative integer',
    } satisfies Partial<ApiError>)
  })

  it('keeps the picker’s first-capture overlap rule for historical paint only', async () => {
    const { backend, template } = await createPublishedTemplate()
    const firstCapture = fixtureNow - 570
    const paintAt = firstCapture + 10
    await seedTelemetry(backend, template, firstCapture, paintAt)
    vi.stubGlobal('fetch', frontendFetch(backend.app))

    const ids = [template.templateId]
    const end = firstCapture + 301
    const minute = firstCapture - (firstCapture % 60)
    await expect(getPainterTotals(ids, minute, firstCapture)).resolves.toMatchObject({
      painters: [{ wplaceUserId: 42, placed: 1 }],
    })
    await expect(getPainterTotals(ids, firstCapture, end)).resolves.toEqual({ painters: [] })

    // Apply the upgrade boundary to the same minute. Historical ranges still use overlap.
    await backend.connection
      .prepare('UPDATE paint_cutover SET since_s = (SELECT since_s FROM historical_paint_end)')
      .run()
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

    await expect(getServer()).resolves.toMatchObject({ name: 'Boundary server' })
    await expect(getArchiveHistory(archiveTemplateId, archiveVersionId)).resolves.toMatchObject({
      basis: { templateId: archiveTemplateId, versionId: archiveVersionId },
      samples: [{ snapshotId: archiveSnapshot.id, correct: 1, mismatched: 0, total: 1 }],
    })
    await expect(
      getArchiveHistory('01890f3e-7b2c-7abc-8def-012345678901', template.versionId),
    ).resolves.toEqual({
      source: 'eralyon',
      basis: null,
      samples: [],
      frames: [],
    })
  })
})
