import {
  decodeWplaceIndexedPng,
  encodeIndexedPng,
  LIVE_PROTOCOL_V2,
  millis,
  seconds,
  sha256Hex,
  type TemplateRecipe,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedTileObservation } from '../../backend/dist/node/memory-stores.js'
import type { TemplateAuthoring } from '../src/templates/authoring.js'
import { adminToken, backendFetch, createTestBackend, readToken } from './backend.js'
import { installBitmapDecoder } from './image-decoder.js'
import { importStateModules } from './state-modules.js'

const origin = 'https://userscript-api-boundary.test'

const installBackend = async (options?: Parameters<typeof createTestBackend>[0]) => {
  const { app } = await createTestBackend(options)
  const fetch = vi.fn(backendFetch(app, origin))
  vi.stubGlobal('fetch', fetch)
  window.fetch = fetch
  return fetch
}

const connect = async (token = adminToken) => {
  const state = await importStateModules()
  const probed = await state.probeServer(origin, token)
  expect(probed.status).toBe('connected')
  state.upsertServer(probed)
  const server = state.getState().servers.find((candidate) => candidate.url === origin)
  if (server === undefined) throw new Error('probed server was not retained')
  return { state, server }
}

const png = async (): Promise<Blob> => {
  const bytes = await encodeIndexedPng(2, 2, new Uint8Array([1, 2, 3, 4]))
  return new Blob([new Uint8Array(bytes).buffer], { type: 'image/png' })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
  localStorage.clear()
})

/** A 2x1 artwork and the 4x2 source and recipe that produced it. */
const authored = async () => {
  const indices = new Uint8Array([1, 2])
  const artwork = await encodeIndexedPng(2, 1, indices)
  const source = await encodeIndexedPng(4, 2, new Uint8Array([1, 1, 2, 2, 1, 1, 2, 2]))
  const recipe: TemplateRecipe = {
    format: 1,
    processor: 'wplace-native',
    processorVersion: 1,
    source: { sha256: await sha256Hex(source), width: 4, height: 2 },
    width: 2,
    height: 1,
    colorMetric: 'lab',
    dithering: true,
    legacyDecode: false,
    palette: [1, 2],
  }
  return {
    indices,
    png: new Blob([Uint8Array.from(artwork)], { type: 'image/png' }),
    source: Uint8Array.from(source),
    recipe,
    artwork: await sha256Hex(indices),
  }
}

describe('access token creation through the backend', () => {
  it('offers a working invite and the new token together, with separate copy actions', async () => {
    await installBackend()
    const { server, state } = await connect()
    const { registerCaelestisUi } = await import('@caelestis/ui/elements')
    const { createServerAccessToken } = await import('../src/ui/access-tokens.js')
    const { readInvite } = await import('../src/invite.js')
    registerCaelestisUi()
    const copied: string[] = []
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (value) => {
      copied.push(value)
    })
    createServerAccessToken(server, 'Invite reader', 'read', () => {})
    try {
      await vi.waitFor(() => {
        expect(
          document
            .querySelector('caelestis-notifications')
            ?.shadowRoot?.querySelector('input[aria-label="Invite link"]'),
        ).toBeInstanceOf(HTMLInputElement)
      })
      const root = document.querySelector('caelestis-notifications')?.shadowRoot
      const token = root?.querySelector<HTMLInputElement>('input[aria-label="Access token"]')
      const invite = root?.querySelector<HTMLInputElement>('input[aria-label="Invite link"]')
      if (root === null || root === undefined || token == null || invite == null)
        throw new Error('Missing token creation result')
      expect(readInvite(new URL(invite.value).hash)).toEqual({
        serverUrl: server.url,
        token: token.value,
      })
      expect(await state.probeServer(server.url, token.value)).toMatchObject({
        status: 'connected',
        token: token.value,
        isAdmin: false,
      })
      const button = (name: string) =>
        [...root.querySelectorAll('button')].find(
          (candidate) => candidate.textContent?.trim() === name,
        )
      const copyToken = button('Copy token')
      const copyInvite = button('Copy invite link')
      if (copyToken === undefined || copyInvite === undefined)
        throw new Error('Missing copy actions')
      copyToken.click()
      await vi.waitFor(() => expect(copied).toEqual([token.value]))
      copyInvite.click()
      await vi.waitFor(() => expect(copied).toEqual([token.value, invite.value]))
      button('Done')?.click()
    } finally {
      document.body.replaceChildren()
    }
  })
})

describe('template authoring through the backend', () => {
  it('keeps source and recipe with a published version for any reader', async () => {
    await installBackend()
    const { state, server } = await connect()
    const { indices, png, source, recipe, artwork } = await authored()
    const upload = (authoring: TemplateAuthoring | null) =>
      state.uploadTemplate(server, {
        nodeId: null,
        name: 'Authored',
        originX: 10,
        originY: 20,
        png,
        authoring,
      })

    const withSource = await upload({ source: new Blob([source]), recipe, artwork })
    const processedOnly = await upload(null)
    const mismatched = await upload({ source: new Blob([source, source]), recipe, artwork })
    if (!withSource.ok || !processedOnly.ok) throw new Error('upload failed')
    expect(mismatched).toMatchObject({
      ok: false,
      message: 'source image does not match its recipe',
    })
    // Moving a draft is a new version of the same pixels, so it keeps their source and recipe.
    const moved = await state.uploadTemplateVersion(server, withSource.id, {
      originX: 11,
      originY: 20,
      name: 'Authored',
      png,
      authoring: { source: new Blob([source]), recipe, artwork },
    })
    if (!moved.ok) throw new Error(moved.message)

    for (const id of [withSource.id, processedOnly.id]) {
      expect(await state.patchTemplate(server, id, { published: true })).toEqual({ ok: true })
    }

    const reader = await connect(readToken)
    const { readServerAuthoring } = await import('../src/application/template-authoring.js')
    const read = await readServerAuthoring(reader.server, withSource.version, indices)
    expect(read?.recipe).toEqual(recipe)
    expect(read?.artwork).toBe(artwork)
    expect(new Uint8Array(await (read?.source ?? new Blob()).arrayBuffer())).toEqual(source)
    expect(await readServerAuthoring(reader.server, processedOnly.version, indices)).toBeNull()
    expect((await readServerAuthoring(reader.server, moved.versionId, indices))?.recipe).toEqual(
      recipe,
    )
  })

  // The template studio saves Ditherette recipes; a field either side drops would lose the edit.
  it('keeps a template studio recipe, effects and engine included, through a replacement', async () => {
    await installBackend()
    const { state, server } = await connect()
    const { indices, png, source, artwork } = await authored()
    const recipe: TemplateRecipe = {
      format: 1,
      processor: 'ditherette',
      processorVersion: 1,
      source: { sha256: await sha256Hex(source), width: 4, height: 2 },
      crop: { x: 0, y: 0, width: 4, height: 2 },
      width: 2,
      height: 1,
      palette: [1, 2],
      engine: 'gpu',
      ditherette: {
        version: 2,
        effects: [{ effect: 'exposure', enabled: true, stops: 1.5 }],
        output: { width: 2, height: 1, resize: { algorithm: 'area' } },
        alpha: { mode: 'preserve', threshold: 128 },
        match: 'oklab-euclidean',
        dither: { family: 'none' },
      },
    }
    const authoring = { source: new Blob([source]), recipe, artwork }
    const created = await state.uploadTemplate(server, {
      nodeId: null,
      name: 'Studio',
      originX: 10,
      originY: 20,
      png,
      authoring,
    })
    if (!created.ok) throw new Error(created.message)
    const replaced = await state.uploadTemplateVersion(server, created.id, {
      originX: 10,
      originY: 20,
      name: 'Studio',
      png,
      authoring,
    })
    if (!replaced.ok) throw new Error(replaced.message)
    expect(await state.patchTemplate(server, created.id, { published: true })).toEqual({ ok: true })

    const reader = await connect(readToken)
    const { readServerAuthoring } = await import('../src/application/template-authoring.js')
    expect((await readServerAuthoring(reader.server, replaced.versionId, indices))?.recipe).toEqual(
      recipe,
    )
  })
})

describe('userscript to backend API boundary', () => {
  it.each(['poll', 'live'] as const)(
    'refreshes Settings release metadata from a %s manifest without replacing the connection',
    async (transport) => {
      await installBackend({ version: '0.8.0', build: 'old-build' })
      const { state, server } = await connect()
      const identity = state.serverConnectionIdentity(server)
      const signal = state.serverConnectionSignal(server)
      const { backendVersionOutdated } = await import('../src/client-metrics.js')
      expect(backendVersionOutdated(server.info?.version, '0.9.0')).toBe(true)
      const changed = vi.fn()
      state.onStateChange(changed)

      await installBackend({ version: '0.9.0', build: 'new-build' })
      if (transport === 'poll') {
        expect(await state.readManifest(server)).not.toBeNull()
      } else {
        const response = await fetch(`${origin}/v1/manifest?season=3`, {
          headers: { authorization: `Bearer ${adminToken}` },
        })
        expect(response.ok).toBe(true)
        expect(
          state.applyLiveManifest(server, WORLD_TEMPLATE_SURFACE, await response.json()),
        ).not.toBeNull()
      }

      const current = state.getState().servers.find((candidate) => candidate.url === origin)
      if (current === undefined) throw new Error('connected server was lost')
      expect(current.info).toEqual({ ...server.info, version: '0.9.0', build: 'new-build' })
      expect(backendVersionOutdated(current.info?.version, '0.9.0')).toBe(false)
      expect(changed).toHaveBeenCalledOnce()
      expect(state.serverConnectionIdentity(current)).toBe(identity)
      expect(state.isCurrentServerConnection(server)).toBe(true)
      expect(signal.aborted).toBe(false)
      expect(current.token).toBe(server.token)
      expect(current.isAdmin).toBe(server.isAdmin)
    },
  )

  it('edits sparse public branding and refreshes asset metadata through the real backend', async () => {
    await installBackend()
    const { state, server } = await connect()
    expect(
      await state.updateServerDetails(server, {
        name: 'Community',
        description: 'Keep this description',
        homeCopy: 'Welcome **painters**',
        discordInviteUrl: 'https://discord.gg/pixels',
        logoText: 'UP',
      }),
    ).toEqual({ ok: true })
    expect(await state.updateServerDetails(server, { name: 'United Pixels' })).toEqual({ ok: true })
    const info = () => state.getState().servers.find((entry) => entry.url === origin)?.info
    expect(info()).toMatchObject({
      name: 'United Pixels',
      description: 'Keep this description',
      homeCopy: 'Welcome **painters**',
      discordInviteUrl: 'https://discord.gg/pixels',
      logoText: 'UP',
    })
    const bytes = await encodeIndexedPng(2, 1, new Uint8Array([1, 2]))
    expect(await state.uploadServerAsset(server, 'logo', bytes, 'image/png')).toEqual({ ok: true })
    expect(info()?.logoImage).toMatchObject({ contentType: 'image/png' })
    expect(
      await state.uploadServerAsset(
        server,
        'preview',
        new TextEncoder().encode('<svg/>'),
        'image/png',
      ),
    ).toMatchObject({ ok: false })
    expect(await state.deleteServerAsset(server, 'logo')).toEqual({ ok: true })
    expect(info()?.logoImage).toBeUndefined()
    expect(await state.updateServerDetails(server, { homeCopy: null })).toEqual({ ok: true })
    expect(info()).toMatchObject({ name: 'United Pixels', description: 'Keep this description' })
    expect(info()?.homeCopy).toBeUndefined()
  })
  it('probes, writes, reads, and synchronizes a persisted server template', async () => {
    await installBackend()
    const { state, server } = await connect()

    expect(server).toMatchObject({
      info: { name: 'Userscript contract server', auth: 'access_token' },
      season: 3,
      isAdmin: true,
    })

    const folder = await state.createNode(server, 'Contract art', null)
    expect(folder).toMatchObject({ ok: true, node: { name: 'Contract art', parentId: null } })
    if (!folder.ok) throw new Error(folder.message)
    const child = await state.createNode(server, 'Drafts', folder.node.id)
    if (!child.ok) throw new Error(child.message)

    const uploaded = await state.uploadTemplate(server, {
      nodeId: folder.node.id,
      name: 'Boundary pixels',
      originX: 10,
      originY: 20,
      png: await png(),
    })
    expect(uploaded.ok).toBe(true)
    if (!uploaded.ok) throw new Error(uploaded.message)

    expect(await state.patchTemplate(server, uploaded.id, { published: true })).toEqual({
      ok: true,
    })
    const contents = await state.readManifest(server)
    expect(contents).not.toBeNull()
    const template = contents?.templates.find((candidate) => candidate.id === uploaded.id)
    expect(template).toMatchObject({
      name: 'Boundary pixels',
      nodeId: folder.node.id,
      published: true,
    })
    const hash = template?.chunks[0]?.hash
    if (hash === undefined) throw new Error('published template had no stored chunk')

    const { fetchChunkWithinBudget } = await import('../src/templates/server-sync.js')
    const bytes = await fetchChunkWithinBudget(
      server,
      hash,
      new AbortController().signal,
      1_000_000,
    )
    if (bytes === null) throw new Error('chunk transfer was refused')
    expect(await decodeWplaceIndexedPng(bytes)).toMatchObject({ width: 2, height: 2 })

    expect(await state.renameNode(server, child.node.id, 'Reviewed drafts')).toEqual({ ok: true })
    expect(await state.countNodeSubtree(server, folder.node.id)).toEqual({ nodes: 2, templates: 1 })
    expect(await state.moveNode(server, child.node.id, null)).toEqual({ ok: true })
    expect(await state.deleteNode(server, child.node.id, { nodes: 1, templates: 0 })).toEqual({
      ok: true,
    })

    const replacement = await state.uploadTemplateVersion(server, uploaded.id, {
      name: 'Boundary pixels',
      originX: 11,
      originY: 21,
      png: await png(),
    })
    expect(replacement).toMatchObject({ ok: true, versionId: expect.any(String) })

    expect(await state.mutateServerTag(server, { type: 'create', name: 'priority' })).toEqual({
      ok: true,
    })
    const tags = await state.listServerTags(server, uploaded.id)
    expect(tags).toMatchObject({ ok: true, selected: [] })
    if (!tags.ok) throw new Error(tags.message)
    const tag = tags.tags.find((candidate) => candidate.name === 'priority')
    if (tag === undefined) throw new Error('created tag was not listed')
    expect(
      await state.mutateServerTag(server, {
        type: 'assign',
        id: tag.id,
        templateId: uploaded.id,
        attached: true,
      }),
    ).toEqual({ ok: true })
    expect(await state.listServerTags(server, uploaded.id)).toMatchObject({
      ok: true,
      selected: [tag.id],
    })
    expect(
      await state.mutateServerTag(server, { type: 'rename', id: tag.id, name: 'reviewed' }),
    ).toEqual({
      ok: true,
    })
    expect(
      await state.mutateServerTag(server, {
        type: 'assign-folder',
        id: tag.id,
        folderId: folder.node.id,
        attached: true,
      }),
    ).toEqual({ ok: true })
    expect(await state.listServerTags(server, undefined, folder.node.id)).toMatchObject({
      ok: true,
      selected: [tag.id],
    })
    expect(
      await state.mutateServerTag(server, {
        type: 'assign-folder',
        id: tag.id,
        folderId: folder.node.id,
        attached: false,
      }),
    ).toEqual({ ok: true })
    expect(await state.listServerTags(server, undefined, folder.node.id)).toMatchObject({
      ok: true,
      selected: [],
    })
    expect(
      await state.mutateServerTag(server, {
        type: 'assign',
        id: tag.id,
        templateId: uploaded.id,
        attached: false,
      }),
    ).toEqual({ ok: true })
    expect(await state.mutateServerTag(server, { type: 'delete', id: tag.id })).toEqual({
      ok: true,
    })

    const minted = await state.createAccessToken(server, 'contract reader', 'read')
    expect(minted).toMatchObject({ ok: true, token: expect.any(String) })
    const tokens = await state.listAccessTokens(server)
    expect(tokens?.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'contract reader', scope: 'read' }),
      ]),
    )
    const mintedRecord = tokens?.tokens.find(
      (token) => token.bootstrap !== true && token.label === 'contract reader',
    )
    if (mintedRecord === undefined || mintedRecord.bootstrap === true)
      throw new Error('minted token was not listed')
    expect(await state.revokeAccessToken(server, mintedRecord.tokenHash)).toEqual({ ok: true })
    expect((await state.listAccessTokens(server))?.tokens).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ tokenHash: mintedRecord.tokenHash })]),
    )

    expect(
      await state.deleteNode(server, folder.node.id, { nodes: 1, templates: 0 }),
    ).toMatchObject({
      ok: false,
    })
    expect(await state.countNodeSubtree(server, folder.node.id)).toEqual({ nodes: 1, templates: 1 })
    expect(await state.deleteNode(server, folder.node.id, { nodes: 1, templates: 1 })).toEqual({
      ok: true,
    })
    expect(await state.readManifest(server)).toMatchObject({ nodes: [], templates: [] })
  })

  it('keeps a newer template when the backend refuses a stale delete', async () => {
    await installBackend()
    const { state, server } = await connect()
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const uploaded = await state.uploadTemplate(server, {
      nodeId: null,
      name: 'Versioned pixels',
      originX: 0,
      originY: 0,
      png: await png(),
    })
    if (!uploaded.ok) throw new Error(uploaded.message)
    expect(await state.patchTemplate(server, uploaded.id, { published: true })).toEqual({
      ok: true,
    })

    const before = (await state.readManifest(server))?.templates.find(
      (template) => template.id === uploaded.id,
    )
    if (before === undefined) throw new Error('uploaded template was not in the manifest')
    now++
    expect(await state.patchTemplate(server, uploaded.id, { name: 'Newer pixels' })).toEqual({
      ok: true,
    })

    const refused = await state.deleteTemplate(server, uploaded.id, {
      version: before.version,
      updatedAt: before.updatedAt,
    })
    expect(refused.ok).toBe(false)
    expect(
      (await state.readManifest(server))?.templates.some(
        (template) => template.id === uploaded.id && template.name === 'Newer pixels',
      ),
    ).toBe(true)

    const current = (await state.readManifest(server))?.templates.find(
      (template) => template.id === uploaded.id,
    )
    if (current === undefined) throw new Error('template disappeared after stale delete')
    expect(
      await state.deleteTemplate(server, uploaded.id, {
        version: current.version,
        updatedAt: current.updatedAt,
      }),
    ).toEqual({ ok: true })
    expect(
      (await state.readManifest(server))?.templates.some((template) => template.id === uploaded.id),
    ).toBe(false)
  })

  it('admits read scope but refuses its admin mutation through the real authorization boundary', async () => {
    await installBackend()
    const { state, server } = await connect(readToken)
    expect(server).toMatchObject({ isAdmin: false, token: readToken })

    expect(await state.readManifest(server)).toMatchObject({ nodes: [], templates: [] })
    await expect(state.createNode(server, 'Forbidden folder', null)).resolves.toMatchObject({
      ok: false,
      message: 'That code cannot create folders — it needs admin access.',
    })
    expect(state.getState().servers.find((candidate) => candidate.url === origin)).toMatchObject({
      isAdmin: false,
      error: 'admin access required',
    })
  })

  it('sets and clears independent progress dates without losing the artwork', async () => {
    await installBackend()
    const { state, server } = await connect()
    const folder = await state.createNode(server, 'Progress dates', null)
    if (!folder.ok) throw new Error(folder.message)
    const artwork = await state.uploadTemplate(server, {
      nodeId: folder.node.id,
      name: 'History',
      originX: 10,
      originY: 20,
      png: await png(),
    })
    if (!artwork.ok) throw new Error(artwork.message)

    const start = seconds(1_760_000_000)
    const end = seconds(1_770_000_000)
    expect(
      await state.patchNodeProgressWindow(server, folder.node.id, { start, end: null }),
    ).toEqual({ ok: true })
    expect(
      await state.patchTemplate(server, artwork.id, { progressWindow: { start: null, end } }),
    ).toEqual({ ok: true })
    expect(
      await state.patchTemplate(server, artwork.id, { progressWindow: { start: end, end: start } }),
    ).toMatchObject({ ok: false })
    const saved = await state.readManifest(server)
    expect(saved?.nodes).toContainEqual(
      expect.objectContaining({
        id: folder.node.id,
        progressWindow: { start, end: null },
      }),
    )
    const template = saved?.templates.find(({ id }) => id === artwork.id)
    expect(template?.progressWindow).toEqual({ start: null, end })
    expect(
      await state.patchTemplate(server, artwork.id, { progressWindow: { start: null, end: null } }),
    ).toEqual({ ok: true })
    const cleared = (await state.readManifest(server))?.templates.find(
      ({ id }) => id === artwork.id,
    )
    expect(cleared?.progressWindow).toBeUndefined()
    expect(cleared?.chunks).toEqual(template?.chunks)
  })

  it('retries an actual open server without a rejected saved credential', async () => {
    const fetch = await installBackend({ openAccess: true })
    const { server } = await connect('stale-open-token')
    expect(server).toMatchObject({ token: 'stale-open-token', tokenUsable: false, isAdmin: false })

    const manifestCredentials = fetch.mock.calls
      .filter(([input]) => new URL(String(input)).pathname.endsWith('/manifest'))
      .map(([, init]) => new Headers(init?.headers).get('authorization'))
    expect(manifestCredentials).toEqual(['Bearer stale-open-token', null])
  })

  it.each([false, true])(
    'rejects an invalid invite despite anonymous access (already connected: %s)',
    async (alreadyConnected) => {
      await installBackend({ openAccess: true })
      const state = await importStateModules()
      if (alreadyConnected) await connect()
      const servers = state.getState().servers
      const saved = localStorage.getItem('caelestis.state.v2')
      const { consumeInvite, encodeInvite } = await import('../src/invite.js')
      const connected = vi.fn()
      state.onServerConnected(connected)
      const clearHash = vi.fn()

      const outcome = await consumeInvite(
        `#${encodeInvite(origin, 'rejected-invite-token')}`,
        clearHash,
      )

      expect(clearHash).toHaveBeenCalledOnce()
      expect(state.getState().servers).toEqual(servers)
      expect(localStorage.getItem('caelestis.state.v2')).toBe(saved)
      expect(connected).not.toHaveBeenCalled()
      expect(outcome?.kind).toBe('refused')
    },
  )

  it('loads a second real token page through the access-token controller', async () => {
    await installBackend()
    const { state, server } = await connect()
    await Promise.all(
      Array.from({ length: 48 }, async (_, index) => {
        const result = await state.createAccessToken(server, `page ${index}`, 'read')
        if (!result.ok) throw new Error(result.message)
      }),
    )

    const accessTokens = await import('../src/ui/access-tokens.js')
    let firstPage: (() => void) | undefined
    let finalPage: (() => void) | undefined
    const firstReady = new Promise<void>((resolve) => {
      firstPage = resolve
    })
    const allPagesReady = new Promise<void>((resolve) => {
      finalPage = resolve
    })
    const changed = () => {
      const model = accessTokens.accessTokensModel(server, changed)
      if (model.status !== 'ready') return
      if (model.hasMore) firstPage?.()
      else finalPage?.()
    }
    expect(accessTokens.accessTokensModel(server, changed).status).toBe('loading')
    await firstReady
    const first = accessTokens.accessTokensModel(server, changed)
    expect(first.status).toBe('ready')
    expect(first.hasMore).toBe(true)
    expect(first.tokens).toHaveLength(50)

    accessTokens.loadMoreAccessTokens(server, changed)
    await allPagesReady
    const all = accessTokens.accessTokensModel(server, changed)
    expect(all.status).toBe('ready')
    expect(all.hasMore).toBe(false)
    expect(all.tokens).toHaveLength(51)
  })

  it('uses legacy reads and writes after the versioned metadata route is absent', async () => {
    const backend = await installBackend()
    const legacy = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (new URL(request.url).pathname.startsWith('/backend/v1/')) {
        return new Response(null, { status: 404 })
      }
      return backend(request)
    })
    vi.stubGlobal('fetch', legacy)
    window.fetch = legacy
    const { state, server } = await connect()
    const result = await state.createNode(server, 'Legacy folder', null)
    if (!result.ok) throw new Error(result.message)
    expect(await state.readManifest(server)).toMatchObject({
      nodes: [expect.objectContaining({ id: result.node.id, name: 'Legacy folder' })],
    })
    const paths = legacy.mock.calls.map(
      ([input]) => new URL(input instanceof Request ? input.url : String(input)).pathname,
    )
    expect(paths[0]).toBe('/backend/v1/server')
    expect(paths.slice(1).every((path) => !path.startsWith('/backend/v1/'))).toBe(true)
    expect(paths).toContain('/backend/admin/nodes')
  })
})

describe('admin drafts and page-readable storage', () => {
  it('keeps an unpublished template out of IndexedDB, and caches it once published', async () => {
    await installBackend()
    installBitmapDecoder()
    const { state, server } = await connect()
    const { installServerSync } = await import('../src/templates/server-sync.js')
    installServerSync()
    const { loadServerCache } = await import('../src/server-cache.js')
    const { serverTemplateKey } = await import('../src/tree-keys.js')
    const { cachedServerCopy } = await import('../src/templates/server-pixel-cache.js')
    const catalog = await import('../src/templates/catalog.js')
    const folder = await state.createNode(server, 'Drafts', null)
    if (!folder.ok) throw new Error(folder.message)
    const uploaded = await state.uploadTemplate(server, {
      nodeId: folder.node.id,
      name: 'Draft',
      originX: 10,
      originY: 20,
      png: await png(),
    })
    if (!uploaded.ok) throw new Error(uploaded.message)
    const key = serverTemplateKey(origin, uploaded.id)
    const cached = async () => (await loadServerCache([origin]))[0]

    // The admin still sees and draws the draft; only the disk copies are missing.
    await state.readManifest(server)
    await vi.waitFor(() => expect(catalog.templateById(key)).toBeDefined())
    await vi.waitFor(async () => expect((await cached())?.fetchedAt).toBeDefined())
    expect(await cached()).toMatchObject({ nodes: [], templates: [] })
    const drawn = catalog.templateById(key)
    const version = drawn?.origin === 'server' ? drawn.version : ''
    expect(await cachedServerCopy(key, version)).toBeNull()

    expect(await state.patchTemplate(server, uploaded.id, { published: true })).toEqual({
      ok: true,
    })
    await state.readManifest(server)
    await vi.waitFor(async () =>
      expect((await cached())?.templates?.map((template) => template.id)).toEqual([uploaded.id]),
    )
    expect((await cached())?.nodes.map((node) => node.id)).toEqual([folder.node.id])
  })
})

describe('server cache saved by an older version', () => {
  it('drops drafts from a cached admin manifest on read, and writes it back without them', async () => {
    const { cacheServer, loadServerCache } = await import('../src/server-cache.js')
    const url = 'https://legacy-cache.test'
    const node = (id: string, name: string) => ({
      id,
      parentId: null,
      path: `/${name}`,
      name,
      createdAt: Date.now(),
    })
    const publicFolder = '01890f3e-7b2c-7abc-8def-0000000000a1'
    const draftsFolder = '01890f3e-7b2c-7abc-8def-0000000000a2'
    const publicArt = '01890f3e-7b2c-7abc-8def-0000000000b1'
    const draftArt = '01890f3e-7b2c-7abc-8def-0000000000b2'
    const template = (id: string, nodeId: string, published: boolean) => ({
      id,
      nodeId,
      name: id,
      version: '01890f3e-7b2c-7abc-8def-000000000001',
      published,
      updatedAt: 1,
      bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      chunks: [{ tile: '0/0', hash: 'a'.repeat(64) }],
    })
    const entry = {
      url,
      serverId: '01890f3e-7b2c-7abc-8def-0000000000aa',
      season: 3,
      fetchedAt: 1,
      nodes: [node(publicFolder, 'public'), node(draftsFolder, 'drafts')],
      templates: [template(publicArt, publicFolder, true), template(draftArt, draftsFolder, false)],
    }
    // Creates the store, then overwrites the entry the way the previous version saved it.
    await cacheServer({
      ...entry,
      templates: entry.templates.map((row) => ({
        ...row,
        totalPixels: 1,
        finished: false,
        surface: WORLD_TEMPLATE_SURFACE,
      })),
    })
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('caelestis')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('server-cache', 'readwrite')
      transaction.objectStore('server-cache').put(entry)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
    db.close()

    const kept = { nodes: [publicFolder], templates: [publicArt] }
    const ids = async () => {
      const [read] = await loadServerCache([url])
      return {
        nodes: read?.nodes.map((held) => held.id),
        templates: read?.templates?.map((held) => held.id),
      }
    }
    expect(await ids()).toEqual(kept)
    // The rewrite is in the background; once done, the disk holds no draft either.
    await vi.waitFor(async () => {
      const stored = await new Promise<{ templates: { id: string }[] }>((resolve, reject) => {
        const request = indexedDB.open('caelestis')
        request.onsuccess = () => {
          const read = request.result
            .transaction('server-cache')
            .objectStore('server-cache')
            .get(url)
          read.onsuccess = () => {
            request.result.close()
            resolve(read.result)
          }
          read.onerror = () => reject(read.error)
        }
        request.onerror = () => reject(request.error)
      })
      expect(stored.templates.map((held) => held.id)).toEqual(kept.templates)
    })
  })
})

describe('server data reuse', () => {
  /** Manifest requests the client sent to one server. */
  const manifestReads = (fetch: ReturnType<typeof vi.fn>, server = origin) =>
    fetch.mock.calls.filter(([input, init]) => {
      const url = new URL(new Request(input as RequestInfo, init as RequestInit).url)
      return url.origin === server && url.pathname.endsWith('/manifest')
    }).length

  it('decodes only the chunks a new template version changed', async () => {
    await installBackend()
    const decode = installBitmapDecoder()
    const { state, server } = await connect()
    const { installServerSync } = await import('../src/templates/server-sync.js')
    installServerSync()
    const catalog = await import('../src/templates/catalog.js')
    const residency = await import('../src/templates/residency.js')
    const { serverTemplateKey } = await import('../src/tree-keys.js')
    // Four pixels across the boundary of tiles 0/0 and 1/0: one chunk on each side.
    const artwork = async (right: readonly number[]) => {
      const bytes = await encodeIndexedPng(4, 1, new Uint8Array([1, 2, ...right]))
      return new Blob([new Uint8Array(bytes).buffer], { type: 'image/png' })
    }
    const uploaded = await state.uploadTemplate(server, {
      nodeId: null,
      name: 'Two tiles',
      originX: 998,
      originY: 0,
      png: await artwork([3, 4]),
    })
    if (!uploaded.ok) throw new Error(uploaded.message)
    const key = serverTemplateKey(origin, uploaded.id)
    await state.readManifest(server)
    const pixels = async () => {
      const template = catalog.templateById(key)
      return template === undefined ? [] : [...(await residency.templatePixels(template))]
    }
    await vi.waitFor(async () => expect(await pixels()).toEqual([1, 2, 3, 4]))
    expect(decode).toHaveBeenCalledTimes(2)

    decode.mockClear()
    const replaced = await state.uploadTemplateVersion(server, uploaded.id, {
      name: 'Two tiles',
      originX: 998,
      originY: 0,
      png: await artwork([5, 6]),
    })
    if (!replaced.ok) throw new Error(replaced.message)
    await state.readManifest(server)
    await vi.waitFor(() =>
      expect(catalog.templateById(key)).toMatchObject({ version: replaced.versionId }),
    )
    expect(await pixels()).toEqual([1, 2, 5, 6])
    expect(decode).toHaveBeenCalledTimes(1)
  })

  it('connects from the probe manifest and names its version to the live socket', async () => {
    const { app } = await createTestBackend()
    const route = backendFetch(app, origin)
    // The contract backend has no live hub; advertising one is enough to open the socket.
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await route(input, init)
      if (!new URL(new Request(input, init).url).pathname.endsWith('/server')) return response
      return Response.json({ ...(await response.json()), liveSync: 1, liveSyncMax: 2 })
    })
    vi.stubGlobal('fetch', fetch)
    window.fetch = fetch
    installBitmapDecoder()
    const sockets: { sent: string[]; open(): void }[] = []
    class RecordingWebSocket extends EventTarget {
      static readonly OPEN = 1
      static readonly CLOSING = 2
      readonly sent: string[] = []
      readyState = 0
      protocol = ''
      constructor() {
        super()
        sockets.push(this)
      }
      send(data: string): void {
        this.sent.push(data)
      }
      close(): void {
        this.readyState = 3
      }
      open(): void {
        this.protocol = LIVE_PROTOCOL_V2
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      }
    }
    vi.stubGlobal('WebSocket', RecordingWebSocket)

    const author = await connect()
    const uploaded = await author.state.uploadTemplate(author.server, {
      nodeId: null,
      name: 'Probe art',
      originX: 10,
      originY: 20,
      png: await png(),
    })
    if (!uploaded.ok) throw new Error(uploaded.message)
    await author.state.patchTemplate(author.server, uploaded.id, { published: true })
    const published = await (
      await route(`${origin}/backend/v1/manifest`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()
    sockets.length = 0

    // A fresh page: sync installs first, then the stored server is probed and connected.
    vi.resetModules()
    const state = await importStateModules()
    await import('../src/application/tree-server-state.js')
    const catalog = await import('../src/templates/catalog.js')
    const serverSync = await import('../src/templates/server-sync.js')
    const coordinator = await import('../src/server-sync-coordinator.js')
    serverSync.installServerSync()
    coordinator.installServerSyncCoordinator()
    fetch.mockClear()
    state.upsertServer(await state.probeServer(origin, adminToken))

    const { serverTemplateKey } = await import('../src/tree-keys.js')
    const key = serverTemplateKey(origin, uploaded.id)
    await vi.waitFor(() => expect(catalog.templateById(key)).toBeDefined())
    const socket = sockets[0]
    if (socket === undefined) throw new Error('coordinator did not open a live socket')
    socket.open()
    expect(JSON.parse(socket.sent[0] ?? 'null')).toMatchObject({
      type: 'state-vector',
      projections: [{ resource: 'world-manifest', scope: 'world', version: published.version }],
    })
    expect(manifestReads(fetch)).toBe(1)
    state.removeServer(origin)
  })

  it('reads each manifest once while several servers connect', async () => {
    const origins = [origin, 'https://userscript-api-boundary-second.test']
    const routes = await Promise.all(
      origins.map(async (url) => backendFetch((await createTestBackend()).app, url)),
    )
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const route = routes[origins.indexOf(new URL(new Request(input, init).url).origin)]
      if (route === undefined) throw new Error('request to an unconfigured server')
      return await route(input, init)
    })
    vi.stubGlobal('fetch', fetch)
    window.fetch = fetch
    const state = await importStateModules()
    await import('../src/application/tree-server-state.js')
    const serverSync = await import('../src/templates/server-sync.js')
    const coordinator = await import('../src/server-sync-coordinator.js')
    serverSync.installServerSync()
    coordinator.installServerSyncCoordinator()
    // Registered after the manifest, so its refresh means the sweep has passed the manifest. Any
    // resource id telemetry would otherwise own serves as the witness here.
    const swept: string[] = []
    coordinator.registerServerSyncResource({
      id: 'telemetry-status',
      scope: () => 'world',
      refresh: async (server) => {
        swept.push(server.url)
        return { status: 'unchanged' }
      },
    })

    for (const url of origins) {
      state.upsertServer(await state.probeServer(url, adminToken))
      await vi.waitFor(() => expect(swept).toContain(url))
    }
    expect(origins.map((url) => manifestReads(fetch, url))).toEqual([1, 1])
    for (const url of origins) state.removeServer(url)
  })
})

describe('progress history through the backend', () => {
  it('reads a folder’s summed progress in one request and shares it across tree renders', async () => {
    const { app, sql } = await createTestBackend()
    const fetch = vi.fn(backendFetch(app, origin))
    vi.stubGlobal('fetch', fetch)
    window.fetch = fetch
    const now = Math.floor(Date.now() / 1_000)
    const templates = [0, 1].map((index) => ({
      id: `01890f3e-7b2c-7abc-8def-00000000000${index}`,
      version: `01890f3e-7b2c-7abc-8def-00000000001${index}`,
    }))
    for (const [index, { id, version }] of templates.entries()) {
      await sql.createTemplate({
        templateId: id,
        versionId: version,
        surface: WORLD_TEMPLATE_SURFACE,
        season: 3,
        nodeId: null,
        name: `Strawberry ${index}`,
        createdWithToken: 'a'.repeat(64),
        createdByUserId: null,
        createdAt: millis((now - 3_600) * 1_000),
        bbox: { minX: index * 1_000, minY: 0, maxX: index * 1_000 + 2, maxY: 2 },
        totalPixels: 4,
        chunks: [{ tileX: index, tileY: 0, hash: 'b'.repeat(64) }],
      })
      const hash = `${index}`.padStart(64, 'c')
      await seedTileObservation(sql, {
        season: 3,
        tile: { x: index, y: 0 },
        hash,
        observedAt: millis((now - 600) * 1_000),
        reportedAt: seconds(now - 600),
        reportedWithToken: 'a'.repeat(64),
        reportedByUserId: 42,
      })
      await sql.writeTileMeasurements(version, { x: index, y: 0 }, [
        { hash, correct: 2 + index, wrong: 1 - index, blank: 0 },
      ])
    }
    const { server } = await connect()
    const { serverScopeReads } = await import('../src/server-history.js')
    fetch.mockClear()

    const range = { from: 0, to: now + 1 }
    const summed = await serverScopeReads(server)(templates, range)
    expect(summed.observed).toContainEqual(
      expect.objectContaining({ at: now - 600, correct: 5, mismatched: 1, total: 8 }),
    )
    // The tree builds a new reader on every render; the same scope and range reads once.
    expect(await serverScopeReads({ ...server })(templates, range)).toBe(summed)
    expect(fetch).toHaveBeenCalledOnce()

    // A sum the server marks partial is shown, but the next read asks again.
    const partial = vi.fn(() => Response.json(summed, { headers: { 'cache-control': 'no-store' } }))
    const wholeServer = backendFetch(app, origin)
    fetch.mockImplementation((input, init) =>
      init?.method === 'POST' ? Promise.resolve(partial()) : wholeServer(input, init),
    )
    const partialRange = { from: 0, to: now + 3 }
    expect(await serverScopeReads(server)(templates, partialRange)).toEqual(summed)
    await serverScopeReads(server)(templates, partialRange)
    expect(partial).toHaveBeenCalledTimes(2)

    // A server that predates the scope route answers 404; the tree sums each template's reads.
    const posts = vi.fn(() => new Response(null, { status: 404 }))
    const olderServer = backendFetch(app, origin)
    fetch.mockImplementation((input, init) =>
      init?.method === 'POST' ? Promise.resolve(posts()) : olderServer(input, init),
    )
    const later = { from: 0, to: now + 2 }
    expect(await serverScopeReads(server)(templates, later)).toEqual(summed)
    // Another graph on the same server reads per template without asking again.
    await serverScopeReads(server)(templates.slice(1), later)
    expect(posts).toHaveBeenCalledOnce()
  })
})
