import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, expect, it } from 'vitest'
import { backUpEnvironment } from '../src/application/environment-backup.js'
import { admitArchive } from '../src/application/import-archive.js'
import { createLocalFolder, setLocalFolderVisible } from '../src/local-folders.js'
import { getState, setState } from '../src/settings.js'
import { BACKUP_MANIFEST } from '../src/templates/backup.js'
import { type LocalTemplate, localTemplates } from '../src/templates/catalog.js'
import { importArchive } from '../src/templates/import.js'
import { templatePixels } from '../src/templates/residency.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  setAppearance,
  setLocalVisible,
  setOwnsGroup,
  setTemplateFolder,
} from '../src/templates/template-edits.js'
import { zipArchive } from '../src/templates/zip.js'

const surface = WORLD_TEMPLATE_SURFACE
const centre = { x: 0, y: 0 }

const mine = (): LocalTemplate[] =>
  localTemplates().filter((template): template is LocalTemplate => template.origin === 'local')

afterEach(async () => {
  for (const template of mine()) await removeLocalTemplate(template.id)
  setState({ localFolders: [] })
})

const folder = (parentId: string | null, name: string): string => {
  const made = createLocalFolder(parentId, name, surface)
  if (made === null) throw new Error(`could not make ${name}`)
  return made.id
}

const add = async (name: string, x: number, y: number, indices: readonly number[]) => {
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
    true,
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
  expect(backup).toMatchObject({ templates: 3, left: [] })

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
