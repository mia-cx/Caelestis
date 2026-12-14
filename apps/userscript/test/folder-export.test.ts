import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ExportFormat, exportFolder } from '../src/application/folder-export.js'
import { createLocalFolder } from '../src/local-folders.js'
import { upsertServer } from '../src/server-connections.js'
import { getState, type ServerConnection, setState } from '../src/settings.js'
import { type LocalTemplate, localTemplates } from '../src/templates/catalog.js'
import { importArchive } from '../src/templates/import.js'
import { putTemplateCopy } from '../src/templates/template-copies.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  setTemplateFolder,
} from '../src/templates/template-edits.js'
import { zipEntries } from '../src/templates/zip.js'
import { serverTemplateKey } from '../src/tree-keys.js'
import { adminToken } from './backend.js'

/** The manifest each exported server shows, by its URL; other servers read the real store. */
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
  folderId: string | null,
  x: number,
  y: number,
  everPlaced = true,
  source: 'wplace' | 'image' = 'wplace',
): Promise<void> => {
  const placed = await addLocalTemplate(
    {
      id: `local-${crypto.randomUUID()}`,
      name,
      source,
      originX: x,
      originY: y,
      width: 2,
      height: 2,
      indices: Uint8Array.from([1, 2, 3, 4]),
      moved: 0,
      opaque: 4,
    },
    surface,
    everPlaced,
  )
  if (folderId !== null) await setTemplateFolder(placed.id, folderId)
}

/** The archive's entry paths, sorted. */
const paths = async (file: Blob | null): Promise<string[]> => {
  if (file === null) throw new Error('nothing was exported')
  return (await zipEntries(file, 100)).map((entry) => entry.path).sort()
}

/** Each template the archive re-imports: its name, directories, and place. */
const reimported = async (file: Blob | null) => {
  if (file === null) throw new Error('nothing was exported')
  const { templates, skipped } = await importArchive(new File([file], 'export.zip'), centre)
  expect(skipped).toEqual([])
  return templates
    .map(({ template, folder }) => ({
      name: template.name,
      folder: folder.join('/'),
      size: [template.width, template.height],
      origin: [template.originX, template.originY],
    }))
    .sort((left, right) => (left.name < right.name ? -1 : 1))
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const IHDR_WIDTH = 16

/** Each `.png` entry's width and height, read from its header; anything else is not a PNG. */
const pngSizes = async (file: Blob | null): Promise<number[][]> => {
  if (file === null) throw new Error('nothing was exported')
  const pngs = (await zipEntries(file, 100)).filter((entry) => entry.path.endsWith('.png'))
  return await Promise.all(
    pngs.map(async (entry) => {
      const bytes = new DataView(await (await entry.read()).arrayBuffer())
      expect(PNG_SIGNATURE.map((_, index) => bytes.getUint8(index))).toEqual(PNG_SIGNATURE)
      return [bytes.getUint32(IHDR_WIDTH), bytes.getUint32(IHDR_WIDTH + 4)]
    }),
  )
}

describe('a Local folder', () => {
  /** Parks holds Rose, two Rooms subfolders, an empty one, and a sketch nobody placed. */
  const parks = async (): Promise<{ parks: string; empty: string }> => {
    const parks = folder(null, 'Parks')
    const empty = folder(parks, 'Empty')
    const rooms = folder(parks, 'Rooms')
    const secondRooms = folder(parks, 'Rooms')
    await add('Rose', parks, 100, 200)
    await add('a/b: lily', secondRooms, 300, 400)
    await add('Sketch', rooms, 500, 600, false)
    await add('Outside', folder(null, 'Other'), 700, 800)
    await add('Top', null, 900, 1000)
    return { parks, empty }
  }

  it('exports .wplace files in directories that follow its folders, each at its place', async () => {
    const { parks: id } = await parks()
    const exported = await exportFolder(null, surface, id, 'wplace')

    expect(exported).toMatchObject({ templates: 2, skipped: ['“Sketch” was never placed'] })
    expect(await paths(exported.file)).toEqual([
      'Empty/',
      'Rooms (2)/',
      'Rooms (2)/a_b_ lily.wplace',
      'Rooms/',
      'Rose.wplace',
    ])
    expect(await reimported(exported.file)).toEqual([
      { name: 'Rose', folder: '', size: [2, 2], origin: [100, 200] },
      { name: 'a_b_ lily', folder: 'Rooms (2)', size: [2, 2], origin: [300, 400] },
    ])
  })

  it('exports the artwork alone as .png files', async () => {
    const { parks: id } = await parks()
    const exported = await exportFolder(null, surface, id, 'png')

    expect(await paths(exported.file)).toEqual([
      'Empty/',
      'Rooms (2)/',
      'Rooms (2)/a_b_ lily.png',
      'Rooms/',
      'Rose.png',
    ])
    expect(await pngSizes(exported.file)).toEqual([
      [2, 2],
      [2, 2],
    ])
  })

  it('exports all of Local from its category', async () => {
    await parks()
    const exported = await exportFolder(null, surface, null, 'wplace')
    expect((await paths(exported.file)).filter((path) => path.endsWith('.wplace'))).toEqual([
      'Other/Outside.wplace',
      'Parks/Rooms (2)/a_b_ lily.wplace',
      'Parks/Rose.wplace',
      'Top.wplace',
    ])
  })

  it('keeps a template apart from a subfolder its file name would take', async () => {
    const parks = folder(null, 'Parks')
    folder(parks, 'Rose.png')
    await add('Rose', parks, 100, 200)
    expect(await paths((await exportFolder(null, surface, parks, 'png')).file)).toEqual([
      'Rose (2).png',
      'Rose.png/',
    ])
  })

  it('names an image still waiting for its first placement', async () => {
    const parks = folder(null, 'Parks')
    await add('Photo', parks, 100, 200, false, 'image')
    expect(await exportFolder(null, surface, parks, 'wplace')).toEqual({
      file: null,
      templates: 0,
      skipped: ['“Photo” was never placed'],
    })
  })

  it.each<ExportFormat>(['wplace', 'png'])(
    'makes no %s archive for a folder without templates',
    async (format) => {
      const { empty } = await parks()
      expect(await exportFolder(null, surface, empty, format)).toEqual({
        file: null,
        templates: 0,
        skipped: [],
      })
    },
  )
})

it('exports a server folder, naming a template whose artwork has not loaded', async () => {
  const url = 'https://export.test'
  // The server's templates were saved without a recipe.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 404 })),
  )
  upsertServer({
    url,
    info: { id: '018f1b8c-7f4e-7a8c-8a01-123456789abc', name: url, auth: 'access_token' },
    token: adminToken,
    status: 'connected',
    isAdmin: true,
    season: 3,
  })
  const server = getState().servers.find((candidate) => candidate.url === url) as ServerConnection
  const node = (id: number) => `018f1b8c-7f4e-7a8c-8234-00000000000${id}`
  const templates = [
    { id: node(5), nodeId: node(2), name: 'Drawn', published: true, version: 'v1' },
    { id: node(6), nodeId: node(1), name: 'Waiting', published: false, version: 'v1' },
    { id: node(7), nodeId: node(3), name: 'Elsewhere', published: true, version: 'v1' },
  ]
  shownRows.set(url, {
    nodes: [
      { id: node(1), parentId: null, name: 'Parks' },
      { id: node(2), parentId: node(1), name: 'Rooms' },
      { id: node(3), parentId: null, name: 'Other' },
    ],
    templates,
  })
  for (const row of [templates[0], templates[2]]) {
    if (row === undefined) continue
    await putTemplateCopy({
      id: serverTemplateKey(url, row.id, surface),
      name: row.name,
      source: 'wplace',
      originX: 10,
      originY: 20,
      width: 2,
      height: 2,
      indices: Uint8Array.from([1, 2, 3, 4]),
      moved: 0,
      opaque: 4,
      surface,
      origin: 'server',
      server,
      serverTemplateId: row.id,
      nodeId: row.nodeId,
      version: row.version,
      unpublished: !row.published,
      wrapX: false,
      tileKeys: ['0/0'],
    })
  }

  const exported = await exportFolder(server, surface, node(1), 'wplace')
  expect(exported).toMatchObject({ templates: 1, skipped: ['“Waiting” has not loaded yet'] })
  expect(await paths(exported.file)).toEqual(['Rooms/', 'Rooms/Drawn.wplace'])
})
