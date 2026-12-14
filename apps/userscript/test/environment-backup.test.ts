import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backUpEnvironment } from '../src/application/environment-backup.js'
import { admitArchive } from '../src/application/import-archive.js'
import { createLocalFolder, setLocalFolderVisible } from '../src/local-folders.js'
import { probeServer, upsertServer } from '../src/server-connections.js'
import { getState, type ServerConnection, setState } from '../src/settings.js'
import { BACKUP_MANIFEST } from '../src/templates/backup.js'
import { type LocalTemplate, localTemplates } from '../src/templates/catalog.js'
import { importArchive } from '../src/templates/import.js'
import { templatePixels } from '../src/templates/residency.js'
import { putTemplateCopy } from '../src/templates/template-copies.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  setAppearance,
  setLocalVisible,
  setOwnsGroup,
  setTemplateFolder,
} from '../src/templates/template-edits.js'
import { zipArchive } from '../src/templates/zip.js'
import { serverTemplateKey } from '../src/tree-keys.js'
import { adminToken, backendFetch, createTestBackend } from './backend.js'

/** The manifest each backed-up server shows, by its URL; other servers read the real store. */
const shownRows = vi.hoisted(() => new Map<string, object>())
vi.mock('../src/server-manifests.js', async (original) => {
  const store = await original<typeof import('../src/server-manifests.js')>()
  return {
    ...store,
    manifestRows: (...[server, surface]: Parameters<typeof store.manifestRows>) =>
      (shownRows.get(server.url) as ReturnType<typeof store.manifestRows>) ??
      store.manifestRows(server, surface),
  }
})
// Redrawing the tree after an upload is the panel's business; the restore is read off the server.
vi.mock('../src/application/tree-server.js', async (original) => ({
  ...(await original<typeof import('../src/application/tree-server.js')>()),
  refreshEditedSurface: async () => {},
}))

const surface = WORLD_TEMPLATE_SURFACE
const centre = { x: 0, y: 0 }

const mine = (): LocalTemplate[] =>
  localTemplates().filter((template): template is LocalTemplate => template.origin === 'local')

afterEach(async () => {
  for (const template of mine()) await removeLocalTemplate(template.id)
  setState({ localFolders: [] })
  shownRows.clear()
  vi.unstubAllGlobals()
})

const folder = (parentId: string | null, name: string): string => {
  const made = createLocalFolder(parentId, name, surface)
  if (made === null) throw new Error(`could not make ${name}`)
  return made.id
}

const add = async (
  name: string,
  x: number,
  y: number,
  indices: readonly number[],
  everPlaced = true,
) => {
  const placed = await addLocalTemplate(
    {
      id: `local-${crypto.randomUUID()}`,
      name,
      source: 'wplace',
      originX: x,
      originY: y,
      width: 2,
      height: 2,
      indices: Uint8Array.from(indices),
      moved: 0,
      opaque: indices.length,
    },
    surface,
    everPlaced,
  )
  return placed.id
}

/** A library with nested, empty, hidden and same-named folders, and templates with settings. */
const library = async (): Promise<void> => {
  const parks = folder(null, 'Parks')
  setLocalFolderVisible(folder(parks, 'Empty'), false)
  folder(parks, 'Rooms')
  const secondRooms = folder(parks, 'Rooms')

  const rose = await add('Rose', 100, 200, [1, 2, 3, 4])
  await setTemplateFolder(rose, parks)
  await setOwnsGroup(rose, 'colours', true)
  await setAppearance(rose, { hiddenColours: [3] })
  const lily = await add('a/b: lily', 300, 400, [5, 6, 7, 8])
  await setTemplateFolder(lily, secondRooms)
  await setLocalVisible(lily, false)
  await add('Top', 500, 600, [9, 10, 11, 12])
}

/** Local as a painter sees it: folder paths, and each template's place, pixels and settings. */
const snapshot = async () => {
  const folders = getState().localFolders
  const pathOf = (id: string | null | undefined): string => {
    const found = folders.find((candidate) => candidate.id === id)
    return found === undefined ? '' : [pathOf(found.parentId), found.name].filter(Boolean).join('/')
  }
  const templates = await Promise.all(
    mine().map(async (template) => ({
      name: template.name,
      folder: pathOf(template.folderId),
      origin: [template.originX, template.originY],
      pixels: [...(await templatePixels(template))],
      visible: template.visible,
      owns: template.owns,
      hiddenColours: template.appearance?.hiddenColours ?? null,
    })),
  )
  return {
    folders: folders
      .map((one) => `${pathOf(one.id)}${one.visible === false ? ' (hidden)' : ''}`)
      .sort(),
    templates: templates.sort((left, right) => (left.name < right.name ? -1 : 1)),
  }
}

const expected = {
  folders: ['Parks', 'Parks/Empty (hidden)', 'Parks/Rooms', 'Parks/Rooms'],
  templates: [
    {
      name: 'Rose',
      folder: 'Parks',
      origin: [100, 200],
      pixels: [1, 2, 3, 4],
      visible: true,
      owns: ['colours'],
      hiddenColours: [3],
    },
    {
      name: 'Top',
      folder: '',
      origin: [500, 600],
      pixels: [9, 10, 11, 12],
      visible: true,
      owns: [],
      hiddenColours: null,
    },
    {
      name: 'a/b: lily',
      folder: 'Parks/Rooms',
      origin: [300, 400],
      pixels: [5, 6, 7, 8],
      visible: false,
      owns: [],
      hiddenColours: null,
    },
  ],
}

const restore = async (file: Blob) => {
  const archive = await importArchive(new File([file], 'backup.zip'), centre)
  return await admitArchive(archive, { kind: 'local', folderId: null }, surface, () => {})
}

it('restores Local in a fresh browser as it was backed up', async () => {
  await library()
  expect(await snapshot()).toEqual(expected)
  const backup = await backUpEnvironment(null, surface)
  expect(backup).toMatchObject({ templates: 3 })

  for (const template of mine()) await removeLocalTemplate(template.id)
  setState({ localFolders: [] })

  expect(await restore(backup.file)).toEqual({ placed: 3, failures: [] })
  expect(await snapshot()).toEqual(expected)
})

it('restores beside a library that is already there, changing nothing in it', async () => {
  await library()
  const before = new Map(mine().map((template) => [template.id, template.revision]))
  const { file } = await backUpEnvironment(null, surface)

  expect(await restore(file)).toEqual({ placed: 3, failures: [] })
  expect(
    new Map(mine().flatMap(({ id, revision }) => (before.has(id) ? [[id, revision]] : []))),
  ).toEqual(before)
  expect(await snapshot()).toEqual({
    folders: expected.folders,
    templates: expected.templates.flatMap((template) => [template, template]),
  })
})

it.each([
  ['a newer version', { format: 'caelestis-backup', version: 2 }, 'newer Caelestis'],
  ['a list that is not JSON', '{"format":', 'unreadable'],
  [
    'a folder outside the archive',
    {
      format: 'caelestis-backup',
      version: 1,
      folders: [{ path: '../Parks/', name: 'Parks', visible: true }],
      templates: [],
    },
    'unreadable',
  ],
])('refuses a backup with %s', async (_, manifest, message) => {
  const text = typeof manifest === 'string' ? manifest : JSON.stringify(manifest)
  const file = await zipArchive([{ path: BACKUP_MANIFEST, data: new Blob([text]) }])
  await expect(importArchive(new File([file], 'backup.zip'), centre)).rejects.toThrow(message)
})

it('backs up a template saved before it was placed, and restores it still to be placed', async () => {
  await add('Placed', 100, 200, [1, 2, 3, 4])
  // A Wplace gallery template saved in Local before anyone placed it.
  await add('Saved', 300, 400, [5, 6, 7, 8], false)
  const { file, templates } = await backUpEnvironment(null, surface)
  expect(templates).toBe(2)

  for (const template of mine()) await removeLocalTemplate(template.id)
  expect(await restore(file)).toEqual({ placed: 2, failures: [] })
  const restored = await Promise.all(
    mine().map(async ({ name, everPlaced, originX, originY, ...template }) => ({
      name,
      everPlaced,
      origin: [originX, originY],
      pixels: [...(await templatePixels({ name, everPlaced, originX, originY, ...template }))],
    })),
  )
  expect(restored.sort((left, right) => (left.name < right.name ? -1 : 1))).toEqual([
    { name: 'Placed', everPlaced: true, origin: [100, 200], pixels: [1, 2, 3, 4] },
    { name: 'Saved', everPlaced: false, origin: [300, 400], pixels: [5, 6, 7, 8] },
  ])
})

describe('servers', () => {
  const restoreOrigin = 'https://restore.test'
  const season = 3

  const sourceServer = (url: string): ServerConnection => {
    const source: ServerConnection = {
      url,
      info: { id: '018f1b8c-7f4e-7a8c-8a01-123456789abc', name: url, auth: 'access_token' },
      token: adminToken,
      status: 'connected',
      isAdmin: true,
      season,
    }
    upsertServer(source)
    const current = getState().servers.find((server) => server.url === url)
    if (current === undefined) throw new Error('the source server was not kept')
    return current
  }

  /** A server that shows `rows` and has drawn the templates named in `drawn`. */
  const backedUpServer = async (
    url: string,
    rows: {
      nodes: { id: string; parentId: string | null; name: string }[]
      templates: { id: string; nodeId: string | null; name: string; published: boolean }[]
    },
    drawn: readonly string[],
  ) => {
    const source = sourceServer(url)
    const templates = rows.templates.map((row) => ({ ...row, version: `${row.id}-v1` }))
    shownRows.set(url, { nodes: rows.nodes, templates })
    for (const [index, row] of templates.entries()) {
      if (!drawn.includes(row.name)) continue
      await putTemplateCopy({
        id: serverTemplateKey(url, row.id, surface),
        name: row.name,
        source: 'wplace',
        originX: 10 + index * 4,
        originY: 20,
        width: 2,
        height: 2,
        indices: Uint8Array.from([1, 2, 3, 4]),
        moved: 0,
        opaque: 4,
        surface,
        origin: 'server',
        server: source,
        serverTemplateId: row.id,
        nodeId: row.nodeId,
        version: row.version,
        unpublished: !row.published,
        wrapX: false,
        tileKeys: ['0/0'],
      })
    }
    return source
  }

  /** An empty server to restore into, reached over its real API. */
  const restoreServer = async ({ failPublishing = false } = {}) => {
    const { app, sql } = await createTestBackend()
    const route = backendFetch(app, restoreOrigin)
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      // A backed-up server's templates were saved without a recipe.
      if (url.origin !== restoreOrigin) return new Response(null, { status: 404 })
      if (failPublishing && request.method === 'PATCH')
        return Response.json({ error: 'unavailable' }, { status: 503 })
      return await route(request)
    })
    vi.stubGlobal('fetch', fetch)
    window.fetch = fetch
    upsertServer(await probeServer(restoreOrigin, adminToken))
    const server = getState().servers.find((candidate) => candidate.url === restoreOrigin)
    if (server?.isAdmin !== true) throw new Error('the restore server is not connected as admin')
    const contents = async () => {
      const nodes = await sql.listNodes(season, surface)
      const templates = await sql.listManifestTemplates({ season, surface }, true)
      const folderName = (id: string | null) => nodes.find((node) => node.id === id)?.name ?? ''
      return {
        folders: nodes.map(({ name }) => name).sort(),
        templates: templates
          .map(({ name, nodeId, published }) => ({ name, folder: folderName(nodeId), published }))
          .sort((left, right) => (left.name < right.name ? -1 : 1)),
      }
    }
    return { server, contents }
  }

  const restoreTo = async (server: ServerConnection, file: Blob) => {
    const archive = await importArchive(new File([file], 'backup.zip'), centre)
    return await admitArchive(archive, { kind: 'server', server, nodeId: null }, surface, () => {})
  }

  const library = {
    nodes: [{ id: '018f1b8c-7f4e-7a8c-8234-000000000001', parentId: null, name: 'Parks' }],
    templates: [
      {
        id: '018f1b8c-7f4e-7a8c-8234-000000000011',
        nodeId: '018f1b8c-7f4e-7a8c-8234-000000000001',
        name: 'Published art',
        published: true,
      },
      {
        id: '018f1b8c-7f4e-7a8c-8234-000000000012',
        nodeId: null,
        name: 'Draft art',
        published: false,
      },
    ],
  }

  it('refuses to back up a server until every template’s artwork has loaded', async () => {
    const source = await backedUpServer('https://loading.test', library, ['Draft art'])
    await expect(backUpEnvironment(source, surface)).rejects.toThrow(
      '“Published art” has not loaded yet',
    )
  })

  it('restores a server backup with each template published or draft, as it was', async () => {
    const source = await backedUpServer('https://published.test', library, [
      'Published art',
      'Draft art',
    ])
    const { server, contents } = await restoreServer()
    const { file } = await backUpEnvironment(source, surface)

    expect(await restoreTo(server, file)).toEqual({
      placed: 2,
      failures: [],
      keptLocal: 0,
      drafts: [],
    })
    expect(await contents()).toEqual({
      folders: ['Parks'],
      templates: [
        { name: 'Draft art', folder: '', published: false },
        { name: 'Published art', folder: 'Parks', published: true },
      ],
    })
  })

  it('names a published template that could only be restored as a draft', async () => {
    const source = await backedUpServer('https://unpublishable.test', library, [
      'Published art',
      'Draft art',
    ])
    const { server, contents } = await restoreServer({ failPublishing: true })
    const { file } = await backUpEnvironment(source, surface)

    expect(await restoreTo(server, file)).toMatchObject({ placed: 2, drafts: ['Published art'] })
    expect((await contents()).templates).toContainEqual({
      name: 'Published art',
      folder: 'Parks',
      published: false,
    })
  })

  it('keeps Local folders whose names a server stores alike apart on restore', async () => {
    await setTemplateFolder(await add('North', 100, 200, [1, 2, 3, 4]), folder(null, 'City A'))
    await setTemplateFolder(await add('South', 300, 400, [5, 6, 7, 8]), folder(null, 'City-A'))
    const { file } = await backUpEnvironment(null, surface)
    const { server, contents } = await restoreServer()

    expect(await restoreTo(server, file)).toMatchObject({ placed: 2, failures: [] })
    expect(await contents()).toEqual({
      folders: ['City A', 'City-A (2)'],
      templates: [
        { name: 'North', folder: 'City A', published: false },
        { name: 'South', folder: 'City-A (2)', published: false },
      ],
    })
  })

  it('keeps a Local template nobody placed in Local when restoring to a server', async () => {
    await setTemplateFolder(await add('Placed', 100, 200, [1, 2, 3, 4]), folder(null, 'City A'))
    await setTemplateFolder(
      await add('Saved', 300, 400, [5, 6, 7, 8], false),
      folder(null, 'a/b: rooms'),
    )
    const { file } = await backUpEnvironment(null, surface)
    for (const template of mine()) await removeLocalTemplate(template.id)
    setState({ localFolders: [] })
    const { server, contents } = await restoreServer()

    expect(await restoreTo(server, file)).toMatchObject({ placed: 1, keptLocal: 1, failures: [] })
    expect(await contents()).toEqual({
      // The server still gets every folder the backup lists, empty ones too.
      folders: ['City A', 'a/b: rooms'],
      templates: [{ name: 'Placed', folder: 'City A', published: false }],
    })
    expect(mine().map(({ name, everPlaced }) => ({ name, everPlaced }))).toEqual([
      { name: 'Saved', everPlaced: false },
    ])
    expect(getState().localFolders.map(({ name }) => name)).toEqual(['a/b: rooms'])
  })
})
