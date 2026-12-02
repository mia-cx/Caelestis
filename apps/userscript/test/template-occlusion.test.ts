import { TRANSPARENT_INDEX, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  displayTemplates,
  type PlacedTemplate,
  stackedTemplates,
} from '../src/templates/catalog.js'
import { pixelAccounting } from '../src/templates/mismatch.js'
import { uncovered, uncoveredChunks, uncoveredTemplate } from '../src/templates/occlusion.js'
import {
  dropPixels,
  holdPendingPixels,
  MAX_RESIDENT_PIXELS,
  noteTemplatesInView,
  registerPixelLoader,
} from '../src/templates/residency.js'
import { pixelAt, type SparsePixels } from '../src/templates/sparse-pixels.js'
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

/** Evicted pixels by template id, read back by the Local loader. */
const disk = new Map<string, SparsePixels>()
/** While set, the disk fails every read. */
let diskFails = false
/** Reads so far, and how many of them failed. */
let reads = 0
let failedReads = 0
registerPixelLoader('local', async ({ id }) => {
  reads++
  if (diskFails) {
    failedReads++
    throw new Error('disk unavailable')
  }
  const pixels = disk.get(id)
  if (pixels === undefined) throw new Error(`nothing stored for ${id}`)
  return pixels
})

/** Drop a template's pixels from memory, keeping them where the loader finds them. */
const evict = (id: string): void => {
  const template = saved(id)
  if (template?.artwork.pixels == null) throw new Error(`no pixels for ${id}`)
  disk.set(id, template.artwork.pixels)
  dropPixels(template)
}

afterEach(async () => {
  for (const { id } of stackedTemplates()) await removeLocalTemplate(id)
  disk.clear()
  diskFails = false
  reads = 0
  failedReads = 0
  vi.restoreAllMocks()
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
    counted('bottom')
    evict('top')
    const bottom = saved('bottom')
    if (bottom === undefined) throw new Error('no bottom')
    expect(row(uncoveredTemplate(bottom))).toEqual([1, _, _, 1])
  })

  it('load the top template back each time it is needed after leaving memory', async () => {
    await stack()
    evict('top')
    await placeLocalTemplate('bottom', ORIGIN.x + 1, ORIGIN.y)
    await vi.waitFor(() => expect(row(counted('bottom'))).toEqual([_, _, 1, 1]))
    evict('top')
    await placeLocalTemplate('bottom', ORIGIN.x, ORIGIN.y)
    await vi.waitFor(() => expect(row(counted('bottom'))).toEqual([1, _, _, 1]))
  })

  it('ask again for a top template that failed to load once the wait is over', async () => {
    await stack()
    evict('top')
    diskFails = true
    await placeLocalTemplate('bottom', ORIGIN.x + 1, ORIGIN.y)
    expect(row(counted('bottom'))).toEqual([1, 1, 1, 1])
    await vi.waitFor(() => expect(failedReads).toBe(1))
    // Let the failed read settle before reading the clock again.
    await new Promise((resolve) => setTimeout(resolve))
    // Within the wait, the failed read is not repeated.
    counted('bottom')
    expect(failedReads).toBe(1)
    diskFails = false
    const now = performance.now()
    vi.spyOn(performance, 'now').mockReturnValue(now + 31_000)
    await vi.waitFor(() => expect(row(counted('bottom'))).toEqual([_, _, 1, 1]))
  })

  it('cover with a top template read back once even when memory cannot keep it', async () => {
    await stack()
    evict('top')
    // The bottom template is on screen and the budget is taken, so the top one cannot stay.
    noteTemplatesInView(WORLD_TEMPLATE_SURFACE, new Set(['bottom']))
    const release = holdPendingPixels(MAX_RESIDENT_PIXELS)
    try {
      await placeLocalTemplate('bottom', ORIGIN.x + 1, ORIGIN.y)
      await vi.waitFor(() => expect(row(counted('bottom'))).toEqual([_, _, 1, 1]))
      counted('bottom')
      expect(saved('top')?.artwork.pixels).toBeNull()
      expect(reads).toBe(1)
    } finally {
      release()
      noteTemplatesInView(WORLD_TEMPLATE_SURFACE, new Set())
    }
  })

  it('settle the list once its only missing cover is hidden', async () => {
    await stack()
    // A second pair elsewhere, so the list holds a copy.
    await addRow('under', [1, 1], 100)
    await addRow('over', [2, _], 100)
    evict('top')
    diskFails = true
    await placeLocalTemplate('bottom', ORIGIN.x + 1, ORIGIN.y)
    counted('bottom')
    await setLocalVisible('top', false)
    const list = displayTemplates()
    expect(uncovered(list)).toBe(uncovered(list))
  })

  it('read covered pixels as transparent for a search, loading the top template first', async () => {
    await stack()
    const bottom = saved('bottom')
    if (bottom === undefined) throw new Error('no bottom')
    evict('top')
    const pixels = await uncoveredChunks(bottom)
    expect(Array.from({ length: 4 }, (_, x) => pixelAt(pixels, x, 0))).toEqual([1, _, _, 1])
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
