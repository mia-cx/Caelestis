import { TRANSPARENT_INDEX } from '@caelestis/shared'
import { afterEach, describe, expect, it } from 'vitest'
import {
  displayTemplates,
  type PlacedTemplate,
  stackedTemplates,
} from '../src/templates/catalog.js'
import { pixelAccounting } from '../src/templates/mismatch.js'
import { uncovered, uncoveredTemplate } from '../src/templates/occlusion.js'
import { dropPixels } from '../src/templates/residency.js'
import { pixelAt } from '../src/templates/sparse-pixels.js'
import {
  addLocalTemplate,
  placeLocalTemplate,
  removeLocalTemplate,
  setAppearance,
  setLocalVisible,
  setOwnsGroup,
} from '../src/templates/template-edits.js'

const ORIGIN = { x: 5_000, y: 7_000 }
const _ = TRANSPARENT_INDEX

/** A one-row template, at the shared origin unless `offset` moves it right. */
const addRow = async (id: string, row: readonly number[], offset = 0): Promise<void> => {
  await addLocalTemplate(
    {
      id,
      name: id,
      source: 'wplace',
      originX: ORIGIN.x + offset,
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

  it('follow the lower template when it moves under the same top one', async () => {
    await stack()
    expect(row(counted('bottom'))).toEqual([1, _, _, 1])
    await placeLocalTemplate('bottom', ORIGIN.x + 1, ORIGIN.y)
    expect(row(counted('bottom'))).toEqual([_, _, 1, 1])
  })

  it('give back the same copy when a counted template is counted again', async () => {
    await stack()
    const bottom = counted('bottom')
    expect(uncoveredTemplate(bottom)).toBe(bottom)
  })

  it('keep what the top template covers while its pixels are out of memory', async () => {
    await stack()
    const top = saved('top')
    if (top === undefined) throw new Error('no top')
    counted('bottom')
    dropPixels(top)
    const bottom = saved('bottom')
    if (bottom === undefined) throw new Error('no bottom')
    expect(row(uncoveredTemplate(bottom))).toEqual([1, _, _, 1])
  })

  it('let a colour switched off by hand on the top template cover nothing', async () => {
    await stack()
    await setOwnsGroup('top', 'colours', true)
    await setAppearance('top', { hiddenColours: [2] })
    expect(counted('bottom')).toBe(saved('bottom'))
  })

  it('cover across painted chunk edges', async () => {
    await addRow(
      'bottom',
      Array.from({ length: 1_500 }, () => 1),
    )
    await addRow(
      'top',
      Array.from({ length: 20 }, () => 2),
      990,
    )
    const bottom = row(counted('bottom'))
    expect(bottom.slice(988, 1_012)).toEqual([1, 1, ...Array.from({ length: 20 }, () => _), 1, 1])
    expect(counted('bottom').opaque).toBe(1_480)
  })
})
