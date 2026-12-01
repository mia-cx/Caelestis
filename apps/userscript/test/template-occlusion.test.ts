import { TRANSPARENT_INDEX } from '@caelestis/shared'
import { afterEach, describe, expect, it } from 'vitest'
import {
  displayTemplates,
  type PlacedTemplate,
  stackedTemplates,
} from '../src/templates/catalog.js'
import { pixelAccounting } from '../src/templates/mismatch.js'
import { uncovered } from '../src/templates/occlusion.js'
import { pixelAt } from '../src/templates/sparse-pixels.js'
import {
  addLocalTemplate,
  removeLocalTemplate,
  setLocalVisible,
} from '../src/templates/template-edits.js'

const ORIGIN = { x: 5_000, y: 7_000 }
const _ = TRANSPARENT_INDEX

/** A one-row template at the shared origin. */
const addRow = async (id: string, row: readonly number[]): Promise<void> => {
  await addLocalTemplate(
    {
      id,
      name: id,
      source: 'wplace',
      originX: ORIGIN.x,
      originY: ORIGIN.y,
      width: row.length,
      height: 1,
      indices: Uint8Array.from(row),
      moved: 0,
      opaque: row.filter((index) => index !== _).length,
    },
    undefined,
    true,
  )
}

/** The template as the canvas draws and measures it. */
const counted = (id: string): PlacedTemplate => {
  const template = uncovered(displayTemplates()).find((candidate) => candidate.id === id)
  if (template === undefined) throw new Error(`no template ${id}`)
  return template
}

const saved = (id: string): PlacedTemplate | undefined =>
  displayTemplates().find((candidate) => candidate.id === id)

const row = (template: PlacedTemplate | undefined): number[] => {
  const pixels = template?.artwork.pixels
  if (pixels == null || template === undefined) throw new Error('no pixels')
  return Array.from({ length: template.width }, (_, x) => pixelAt(pixels, x, 0))
}

afterEach(async () => {
  for (const { id } of stackedTemplates()) await removeLocalTemplate(id)
})

describe('overlapping templates', () => {
  /** `top`, added last, paints its middle two pixels over `bottom`. */
  const stack = async (): Promise<void> => {
    await addRow('bottom', [1, 1, 1, 1])
    await addRow('top', [_, 2, 2, _])
    expect(stackedTemplates().map(({ id }) => id)).toEqual(['bottom', 'top'])
  }

  it('count only the top template where both paint', async () => {
    await stack()
    expect(row(counted('bottom'))).toEqual([1, _, _, 1])
    expect(counted('bottom').opaque).toBe(2)
    expect(counted('top')).toBe(saved('top'))
  })

  it('measure the lower template only by the pixels it shows', async () => {
    await stack()
    const bottom = saved('bottom')
    if (bottom === undefined) throw new Error('no bottom')
    expect(pixelAccounting.read(bottom).progress.total).toBe(2)
  })

  it("leave the lower template's own pixels alone", async () => {
    await stack()
    counted('bottom')
    expect(row(saved('bottom'))).toEqual([1, 1, 1, 1])
  })

  it('count the lower template whole again once the top one is hidden', async () => {
    await stack()
    await setLocalVisible('top', false)
    expect(counted('bottom')).toBe(saved('bottom'))
  })
})
