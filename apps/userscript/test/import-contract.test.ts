import { encodeIndexedPng, TRANSPARENT_INDEX } from '@caelestis/shared'
import { describe, expect, it, vi } from 'vitest'
import { installBitmapDecoder } from './image-decoder.js'

const T = TRANSPARENT_INDEX

/**
 * A tile as Blue Marble embeds it: drawn three times larger, each pixel's colour at the centre of
 * its three by three block and the rest transparent.
 */
const marbleTile = async (width: number, rows: readonly (readonly number[])[]) => {
  const stamped = new Uint8Array(width * 3 * rows.length * 3).fill(T)
  for (const [y, row] of rows.entries())
    for (const [x, index] of row.entries()) stamped[(y * 3 + 1) * width * 3 + x * 3 + 1] = index
  const png = await encodeIndexedPng(width * 3, rows.length * 3, stamped)
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`
}

/**
 * One template starting two pixels before the edge of tile (10, 20) and running on into tile
 * (11, 20): two columns in the first tile, three in the next, with transparent gaps in both.
 */
const marbleExport = async () => ({
  whoami: 'BlueMarble',
  schemaVersion: '1.0.0',
  templateCount: 1,
  templates: {
    '10, 20, 998, 5': {
      name: 'Across the seam',
      coords: '10, 20, 998, 5',
      tiles: {
        '0010,0020,998,005': await marbleTile(2, [
          [1, 2],
          [T, 3],
        ]),
        '0011,0020,000,005': await marbleTile(3, [
          [4, T, 5],
          [6, 7, 8],
        ]),
      },
    },
  },
})

/** The template both tiles make, stitched at the seam. */
const stitched = {
  name: 'Across the seam',
  source: 'marble',
  originX: 10_998,
  originY: 20_005,
  width: 5,
  height: 2,
  opaque: 8,
  moved: 0,
}
const stitchedIndices = [
  [1, 2, 4, T, 5],
  [T, 3, 6, 7, 8],
].flat()

describe('Blue Marble import contract', () => {
  it('imports a template across a tile seam and restores its pixels from IndexedDB', async () => {
    installBitmapDecoder()
    const { importFile } = await import('../src/templates/import.js')
    const edits = await import('../src/templates/template-edits.js')
    const [imported] = await importFile(
      new File([JSON.stringify(await marbleExport())], 'seam.json', { type: 'application/json' }),
      { x: 0, y: 0 },
    )

    expect(imported).toMatchObject(stitched)
    if (imported === undefined) throw new Error('the export imported no template')
    expect([...imported.indices]).toEqual(stitchedIndices)

    const admitted = await edits.addLocalTemplate(imported, undefined, true)
    vi.resetModules()
    const catalog = await import('../src/templates/catalog.js')
    const residency = await import('../src/templates/residency.js')
    const restore = await import('../src/templates/restore.js')
    const restoredEdits = await import('../src/templates/template-edits.js')
    ;(await import('../src/templates/pixel-loaders.js')).installPixelLoaders()
    try {
      await restore.restoreLocalTemplates()
      const restored = catalog.templateById(admitted.id)
      expect(restored).toMatchObject({ ...stitched, everPlaced: true })
      if (restored === undefined) throw new Error('the saved template did not restore')
      expect([...(await residency.templatePixels(restored))]).toEqual(stitchedIndices)
    } finally {
      await restoredEdits.removeLocalTemplate(admitted.id)
    }
  })

  // Proves a Blue Marble 0.88+ export, which has no coords, lands where its tile keys put it.
  it('places a schema 2 template from its tile keys', async () => {
    installBitmapDecoder()
    const { importFile } = await import('../src/templates/import.js')
    const { schemaVersion: _, templates, ...meta } = await marbleExport()
    const { coords: __, ...template } = templates['10, 20, 998, 5']
    const schema2 = {
      ...meta,
      scriptVersion: '0.96.0',
      schemaVersion: '2.0.0',
      templates: {
        '0 $Z': { ...template, enabled: true, pixels: { total: 10, colors: { '-2': 2, '1': 8 } } },
      },
    }
    const [imported] = await importFile(
      new File([JSON.stringify(schema2)], 'BlueMarble.json', { type: 'application/json' }),
      { x: 0, y: 0 },
    )

    expect(imported).toMatchObject(stitched)
    expect([...(imported?.indices ?? [])]).toEqual(stitchedIndices)
  })
})
