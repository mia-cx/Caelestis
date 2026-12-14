import { TILE_SIZE, TRANSPARENT_INDEX, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import type { PlacedTemplate } from './catalog.js'
import { isOverflowDraft, overflowDrafts } from './overflow.js'
import { cutPixels } from './sparse-pixels.js'

const UNPAINTED = 255

/** A template of `colours` in one row, placed at world (`originX`, 0). */
const template = (id: string, originX: number, colours: readonly number[]): PlacedTemplate => ({
  origin: 'local',
  id,
  name: id,
  surface: WORLD_TEMPLATE_SURFACE,
  source: 'image',
  originX,
  originY: 0,
  width: colours.length,
  height: 1,
  artwork: { pixels: cutPixels(colours.length, 1, Uint8Array.from(colours)) },
  moved: 0,
  opaque: colours.length,
  tiles: new Set(),
  visible: true,
  everPlaced: true,
  appearance: null,
  revision: 0,
  owns: [],
  folderId: null,
})

describe('isOverflowDraft', () => {
  // Proves the rule: a draft is overflow when no visible template still needs its pixel, and an
  // unknown never counts as one.
  it.each([
    ['outside every template', [], null, true],
    ['on a pixel already correct', [5], 5, true],
    ['on a pixel still to paint', [5], UNPAINTED, false],
    ['on a wrongly painted pixel', [5], 7, false],
    ['where one of two overlapping templates still needs it', [5, 7], 5, false],
    ['where both overlapping templates are satisfied', [5, 5], 5, true],
    ['over a template whose pixels are not loaded', null, 5, false],
    ['over a template where the canvas is unknown', [5], null, false],
  ] as const)('a draft %s: %s', (_, asks, served, overflow) => {
    expect(isOverflowDraft(asks, served)).toBe(overflow)
  })
})

describe('overflowDrafts', () => {
  // Proves: drafts are read against the templates and the canvas where they land, a transparent
  // pixel is outside its template, and each overflow names the template whose appearance draws it.
  it('finds the drafts no template needs, and who owns each', () => {
    const owner = template('a', 2, [5, 6, TRANSPARENT_INDEX])
    const served = new Uint8Array(TILE_SIZE).fill(UNPAINTED)
    served[2] = 5 // already correct
    served[3] = 9 // wrong: the draft fixes it
    const found = overflowDrafts({ tile: { x: 0, y: 0 }, offsets: [0, 2, 3, 4] }, [owner], served)
    expect(found).toEqual([
      { offset: 0, owner: null },
      { offset: 2, owner },
      { offset: 4, owner: null },
    ])
  })

  // Proves: a template whose transparent hole lies over another template's pixel never owns it.
  it('gives a draft through a transparent hole to the template beneath', () => {
    const holed = template('holed', 0, [TRANSPARENT_INDEX])
    const beneath = template('beneath', 0, [5])
    const served = new Uint8Array(TILE_SIZE).fill(UNPAINTED)
    served[0] = 5
    const found = overflowDrafts({ tile: { x: 0, y: 0 }, offsets: [0] }, [holed, beneath], served)
    expect(found).toEqual([{ offset: 0, owner: beneath }])
  })
})
