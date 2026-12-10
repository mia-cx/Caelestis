import {
  canvasPixelToLatLng,
  crc32,
  decodePng,
  encodeIndexedPng,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { admitArchive } from '../src/application/import-archive.js'
import { getState, setState } from '../src/settings.js'
import { templateById } from '../src/templates/catalog.js'
import { type ArchiveImport, importArchive, importFile } from '../src/templates/import.js'
import { removeLocalTemplate } from '../src/templates/template-edits.js'
import { installBitmapDecoder } from './image-decoder.js'

// Wplace's module discovery and worker are external. The worker hands back the image it sampled,
// so placement, resize and palette indexing stay production code.
vi.mock('../src/templates/native-store.js', async (original) => {
  const native = await original<typeof import('../src/templates/native-store.js')>()
  const forbiddenWrite = () => {
    throw new Error('File import must not mutate native templates')
  }
  return {
    ...native,
    connectNativeTemplates: async (options: Parameters<typeof native.connectNativeTemplates>[0]) =>
      new native.NativeTemplates(
        {
          templates: [],
          placementSession: false,
          getById: () => undefined,
          add: forbiddenWrite,
          update: forbiddenWrite,
          remove: forbiddenWrite,
          persist: forbiddenWrite,
          commitPendingChanges: forbiddenWrite,
          subscribeChange: () => () => {},
        },
        {
          read: async () => undefined,
          save: async () => forbiddenWrite(),
          remove: async () => forbiddenWrite(),
          subscribe: () => () => {},
          render: async (blob, recipe) => {
            const decoded = await decodePng(new Uint8Array(await blob.arrayBuffer()))
            const image = new ImageData(
              new Uint8ClampedArray(decoded.pixels),
              decoded.width,
              decoded.height,
            )
            const size = native.nativePlacement(recipe)
            if (!options?.resize) throw new Error('Missing native resize contract')
            return await options.resize(image, size.width, size.height)
          },
        },
      ),
  }
})

interface Entry {
  readonly path: string
  readonly bytes: Uint8Array
  /** Store the entry deflated rather than as is. */
  readonly deflate?: boolean
  /** A size header that disagrees with the bytes, as a damaged or hostile archive has. */
  readonly declaredSize?: number
  readonly crc?: number
}

const UTF8_FLAG = 0x0800
const DOS_DATE = 0x0021

const deflated = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  )

/** Ditherette's `zipStored` (mia-cx/ditherette#505) byte for byte, plus deflate for hand-made zips. */
const zip = async (entries: readonly Entry[]): Promise<File> => {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.path)
    const data = entry.deflate === true ? await deflated(entry.bytes) : entry.bytes
    const crc = entry.crc ?? crc32(entry.bytes)
    const size = entry.declaredSize ?? entry.bytes.length
    const method = entry.deflate === true ? 8 : 0
    const local = new Uint8Array(30 + name.length)
    const header = new DataView(local.buffer)
    header.setUint32(0, 0x04034b50, true)
    header.setUint16(4, 20, true)
    header.setUint16(6, UTF8_FLAG, true)
    header.setUint16(8, method, true)
    header.setUint16(12, DOS_DATE, true)
    header.setUint32(14, crc, true)
    header.setUint32(18, data.length, true)
    header.setUint32(22, size, true)
    header.setUint16(26, name.length, true)
    local.set(name, 30)

    const record = new Uint8Array(46 + name.length)
    const view = new DataView(record.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 20, true)
    view.setUint16(8, UTF8_FLAG, true)
    view.setUint16(10, method, true)
    view.setUint16(14, DOS_DATE, true)
    view.setUint32(16, crc, true)
    view.setUint32(20, data.length, true)
    view.setUint32(24, size, true)
    view.setUint16(28, name.length, true)
    view.setUint32(42, offset, true)
    record.set(name, 46)

    parts.push(local, data)
    central.push(record)
    offset += local.length + data.length
  }
  const centralSize = central.reduce((total, record) => total + record.length, 0)
  const end = new Uint8Array(22)
  const trailer = new DataView(end.buffer)
  trailer.setUint32(0, 0x06054b50, true)
  trailer.setUint16(8, entries.length, true)
  trailer.setUint16(10, entries.length, true)
  trailer.setUint32(12, centralSize, true)
  trailer.setUint32(16, offset, true)
  return new File(
    [...parts, ...central, end].map((part) => Uint8Array.from(part)),
    'rooms-ditherette.zip',
    { type: 'application/zip' },
  )
}

const png = (width: number, height: number, first: number) =>
  encodeIndexedPng(
    width,
    height,
    Uint8Array.from({ length: width * height }, (_, index) => first + (index % 5)),
  )

/** Ditherette's `wplaceFile`: named after its path, placed by the bounds of its north-west pixel. */
const wplace = (
  name: string,
  image: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
) => {
  const northWest = canvasPixelToLatLng({ x, y })
  const southEast = canvasPixelToLatLng({ x: x + width, y: y + height })
  return new TextEncoder().encode(
    JSON.stringify({
      id: crypto.randomUUID(),
      schemaVersion: '1',
      name,
      opacity: 0.5,
      image: {
        dataUrl: `data:image/png;base64,${Buffer.from(image).toString('base64')}`,
        width,
        height,
      },
      bounds: {
        north: northWest.lat,
        south: southEast.lat,
        west: northWest.lng,
        east: southEast.lng,
      },
      colorMetric: 'lab',
      dithering: false,
      useLegacyColors: false,
      colorPaletteMode: 'all',
      order: 0,
      locked: false,
      hasPlaced: true,
      visible: true,
    }),
  )
}

const centre = { x: 2_000, y: 3_000 }
let admittedIds: string[] = []

afterEach(async () => {
  for (const id of admittedIds) await removeLocalTemplate(id)
  admittedIds = []
  setState({ localFolders: [] })
})

/** A Ditherette batch: two anchored rooms, each PNG beside its `.wplace`, and one lone PNG. */
const ditheretteBatch = async () => {
  const first = await png(4, 3, 1)
  const second = await png(2, 2, 6)
  const firstWplace = wplace('rooms/city/a/1', first, 500, 600, 4, 3)
  const secondWplace = wplace('rooms/city/b/2', second, 900, 700, 2, 2)
  const archive = await zip([
    { path: 'rooms/city/a/1.png', bytes: first },
    { path: 'rooms/city/a/1.wplace', bytes: firstWplace },
    { path: 'rooms/city/b/2.png', bytes: second },
    { path: 'rooms/city/b/2.wplace', bytes: secondWplace },
    { path: 'rooms/lone.png', bytes: await png(3, 3, 11) },
  ])
  return { archive, wplaces: [firstWplace, secondWplace] }
}

const summary = ({ templates }: ArchiveImport) =>
  templates.map(({ template, folder }) => ({
    name: template.name,
    source: template.source,
    folder: folder.join('/'),
  }))

it('imports a Ditherette batch: each .wplace once, at the pixel it imports at alone', async () => {
  installBitmapDecoder()
  const { archive, wplaces } = await ditheretteBatch()
  const imported = await importArchive(archive, centre)

  expect(imported.skipped).toEqual([])
  expect(summary(imported)).toEqual([
    { name: '1', source: 'wplace', folder: 'rooms/city/a' },
    { name: '2', source: 'wplace', folder: 'rooms/city/b' },
    { name: 'lone', source: 'image', folder: 'rooms' },
  ])
  for (const [index, bytes] of wplaces.entries()) {
    const [alone] = await importFile(new File([Uint8Array.from(bytes)], 'room.wplace'), centre)
    const { template } = imported.templates[index] ?? {}
    expect(template).toMatchObject({
      originX: alone?.originX,
      originY: alone?.originY,
      width: alone?.width,
      height: alone?.height,
      indices: alone?.indices,
    })
  }
  // An image without a place sits where a single image import would put it.
  expect(imported.templates[2]?.template).toMatchObject({ originX: 1_999, originY: 2_999 })
})

it('admits a batch into Local folders that follow its directories, reusing them on a re-import', async () => {
  installBitmapDecoder()
  const { archive } = await ditheretteBatch()
  const first = await importArchive(archive, centre)
  const result = await admitArchive(
    first.templates,
    { kind: 'local', folderId: null },
    WORLD_TEMPLATE_SURFACE,
    () => {},
  )
  admittedIds.push(...first.templates.map(({ template }) => template.id))
  expect(result).toEqual({ placed: 3, failures: [] })

  const folders = getState().localFolders
  const pathOf = (id: string | null | undefined): string => {
    const folder = folders.find((candidate) => candidate.id === id)
    return folder === undefined
      ? ''
      : [pathOf(folder.parentId), folder.name].filter(Boolean).join('/')
  }
  expect(folders.map((folder) => pathOf(folder.id)).sort()).toEqual([
    'rooms',
    'rooms/city',
    'rooms/city/a',
    'rooms/city/b',
  ])
  expect(
    first.templates.map(({ template }) => {
      const local = templateById(template.id)
      return pathOf(local?.origin === 'local' ? local.folderId : undefined)
    }),
  ).toEqual(['rooms/city/a', 'rooms/city/b', 'rooms'])
  // The lone PNG has no saved position, so it's kept, hidden, at the centre of the view: it survives
  // a reload without stacking on the others.
  expect(
    first.templates.map(({ template }) => {
      const kept = templateById(template.id)
      return [kept?.everPlaced, kept?.visible]
    }),
  ).toEqual([
    [true, true],
    [true, true],
    [true, false],
  ])

  const again = await importArchive(archive, centre)
  await admitArchive(
    again.templates,
    { kind: 'local', folderId: null },
    WORLD_TEMPLATE_SURFACE,
    () => {},
  )
  admittedIds.push(...again.templates.map(({ template }) => template.id))
  expect(getState().localFolders).toHaveLength(4)
})

it('skips damaged, oversized and foreign entries with a reason, and imports the rest', async () => {
  installBitmapDecoder()
  const room = await png(4, 3, 1)
  const imported = await importArchive(
    await zip([
      { path: 'rooms/1.wplace', bytes: wplace('1', room, 500, 600, 4, 3), deflate: true },
      { path: 'rooms/2.wplace', bytes: new TextEncoder().encode('{"name":') },
      { path: 'rooms/3.png', bytes: room, crc: 0 },
      { path: 'rooms/4.png', bytes: room, declaredSize: 65 * 1024 * 1024 },
      { path: 'rooms/notes.txt', bytes: new TextEncoder().encode('hi') },
      { path: '__MACOSX/rooms/._1.wplace', bytes: new Uint8Array([0]) },
    ]),
    centre,
  )
  expect(summary(imported)).toEqual([{ name: '1', source: 'wplace', folder: 'rooms' }])
  expect(imported.skipped.map(({ path }) => path)).toEqual([
    'rooms/2.wplace',
    'rooms/3.png',
    'rooms/4.png',
    'rooms/notes.txt',
  ])
  expect(imported.skipped[1]?.reason).toBe('the archive is damaged')
  expect(imported.skipped[2]?.reason).toBe('the file is too large to import safely')
})

it('refuses a file that is not a ZIP archive', async () => {
  await expect(importArchive(new File([new Uint8Array(64)], 'rooms.zip'), centre)).rejects.toThrow(
    'not a ZIP archive',
  )
})
