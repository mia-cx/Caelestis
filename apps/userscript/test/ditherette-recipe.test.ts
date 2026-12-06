import {
  type DitheretteTemplateRecipe,
  encodeIndexedPng,
  PALETTE_RGB,
  sha256Hex,
  TRANSPARENT_INDEX,
} from '@caelestis/shared'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ditheretteAvailable } from '../src/templates/ditherette.js'
import { processRecipe } from '../src/templates/import.js'
import { installBitmapDecoder } from './image-decoder.js'

const T = TRANSPARENT_INDEX

/** Palette art, 6 × 4, every pixel its own colour but a transparent hole on the right. */
const art = {
  width: 6,
  height: 4,
  indices: Uint8Array.from(
    [
      [1, 2, 3, 4, 5, 6],
      [7, 8, 9, 10, 11, 12],
      [13, 14, 15, 16, T, T],
      [17, 18, 19, 20, T, T],
    ].flat(),
  ),
}

const artwork = async () => {
  const png = Uint8Array.from(await encodeIndexedPng(art.width, art.height, art.indices))
  return { source: new Blob([png], { type: 'image/png' }), sha256: await sha256Hex(png) }
}

const recipeFor = (
  sha256: string,
  changes: Partial<Pick<DitheretteTemplateRecipe, 'crop' | 'palette' | 'width' | 'height'>> = {},
  dither: DitheretteTemplateRecipe['ditherette']['dither'] = { family: 'none' },
): DitheretteTemplateRecipe => {
  const crop = changes.crop ?? { x: 0, y: 0, width: art.width, height: art.height }
  const width = changes.width ?? crop.width
  const height = changes.height ?? crop.height
  return {
    format: 1,
    processor: 'ditherette',
    processorVersion: 1,
    source: { sha256, width: art.width, height: art.height },
    crop,
    width,
    height,
    palette: changes.palette ?? PALETTE_RGB.map((_, index) => index),
    engine: 'cpu',
    ditherette: {
      version: 2,
      effects: [],
      output: { width, height, resize: { algorithm: 'nearest', anchor: 'top-left' } },
      alpha: { mode: 'preserve', threshold: 128 },
      match: 'oklab-euclidean',
      dither,
    },
  }
}

const origin = { originX: 0, originY: 0 }

/** The art's middle two by three: one row painted, one half in the hole. */
const crop = { x: 2, y: 1, width: 3, height: 2 }
const cropped = [9, 10, 11, 15, 16, T]

describe('Ditherette recipes', () => {
  // The WebAssembly compile happens once; no single test should pay for it.
  beforeAll(async () => {
    if (!(await ditheretteAvailable())) throw new Error('Ditherette did not compile')
  })
  beforeEach(() => {
    installBitmapDecoder()
  })

  it('crops before processing', async () => {
    const { source, sha256 } = await artwork()
    const processed = await processRecipe(source, recipeFor(sha256, { crop }), origin)
    expect([...processed.indices]).toEqual(cropped)
  })

  it('chooses only colours in the palette, and keeps transparency', async () => {
    const { source, sha256 } = await artwork()
    const palette = [0, 4, 9, 20]
    const processed = await processRecipe(
      source,
      recipeFor(
        sha256,
        { palette },
        {
          family: 'diffusion',
          kernel: 'floyd-steinberg',
          feedback: 'srgb-bytes',
          strength: 1,
          serpentine: true,
          placement: { mode: 'everywhere' },
        },
      ),
      origin,
    )
    const opaque = [...processed.indices].filter((index) => index !== T)
    expect(opaque.every((index) => palette.includes(index))).toBe(true)
    // The hole stays exactly where it was, and nothing else turns transparent.
    expect([...processed.indices].map((index) => index === T)).toEqual(
      [...art.indices].map((index) => index === T),
    )
  })

  it('finishes recipes started together, such as an import during a restore', async () => {
    const { source, sha256 } = await artwork()
    const [whole, part] = await Promise.all([
      processRecipe(source, recipeFor(sha256), origin),
      processRecipe(source, recipeFor(sha256, { crop }), origin),
    ])
    expect([...whole.indices]).toEqual([...art.indices])
    expect(whole.opaque).toBe(20)
    expect([...part.indices]).toEqual(cropped)
  })

  it('scales to the recipe size', async () => {
    const { source, sha256 } = await artwork()
    // Twice as wide, as tall as it was: each pixel doubles along its row.
    const processed = await processRecipe(source, recipeFor(sha256, { width: 12 }), origin)
    expect([...processed.indices]).toEqual(
      [
        [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6],
        [7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12],
        [13, 13, 14, 14, 15, 15, 16, 16, T, T, T, T],
        [17, 17, 18, 18, 19, 19, 20, 20, T, T, T, T],
      ].flat(),
    )
  })
})
