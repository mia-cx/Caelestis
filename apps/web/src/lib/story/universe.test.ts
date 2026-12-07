import { WPLACE_PALETTE } from '@caelestis/shared'
import { expect, test } from 'vitest'
import type { Cell } from '../demo/artwork.js'
import { POINT_GAIN, Sky, TILE_SIZE, toned } from './sky.js'
import { GALAXIES, NEBULAE } from './universe.js'

const PALETTE = new Set(WPLACE_PALETTE.map(({ hex }) => hex.toUpperCase()))
const hexAt = (pixels: Uint8ClampedArray, at: number) =>
  `#${[0, 1, 2].map((channel) => (pixels[at + channel] ?? 0).toString(16).padStart(2, '0')).join('')}`.toUpperCase()

test('deep space is drawn in Wplace colours only, cell by cell and tile by tile', () => {
  const sky = new Sky([])
  const nebula = NEBULAE[0]
  if (!nebula) throw new Error('deep space has no nebulae')
  const off = new Set<string>()
  for (const g of GALAXIES.slice(0, 12)) {
    for (const cell of sky.within(g.x - 400, g.y - 400, g.x + 400, g.y + 400)) {
      if (!PALETTE.has(cell.colour.toUpperCase())) off.add(cell.colour)
    }
  }
  for (const level of [0, 2, 5, 7]) {
    for (const { x, y } of [...GALAXIES.slice(0, 2), nebula]) {
      const span = TILE_SIZE << level
      const pixels = sky.pixels(level, Math.floor(x / span), Math.floor(y / span))
      for (let at = 0; at < pixels.length; at += 4) {
        const alpha = pixels[at + 3] ?? 0
        if (alpha !== 0 && alpha !== 255) off.add(`alpha ${alpha}`)
        if (alpha === 255 && !PALETTE.has(hexAt(pixels, at))) off.add(hexAt(pixels, at))
      }
    }
  }

  expect([...off]).toEqual([])
})

const galaxy = GALAXIES.find((g) => g.kind === 'spiral' && g.radius >= 6000)
if (!galaxy) throw new Error('deep space has no large spiral')

test('deep stars come out the same whatever was generated before them', () => {
  const box = [galaxy.x - 300, galaxy.y - 300, galaxy.x + 300, galaxy.y + 300] as const

  const fresh = new Sky([]).within(...box)
  const warmed = new Sky([])
  warmed.within(galaxy.x - 2000, galaxy.y + 500, galaxy.x + 1000, galaxy.y + 1500)
  const after = warmed.within(...box)

  expect(fresh.length).toBeGreaterThan(100)
  expect(after).toEqual(fresh)
})

/** Mean alpha and colour of a tile's pixels, weighting colour by alpha. */
function summary(pixels: Uint8ClampedArray) {
  let alpha = 0
  const rgb = [0, 0, 0]
  for (let at = 0; at < pixels.length; at += 4) {
    const a = pixels[at + 3] ?? 0
    alpha += a
    for (let channel = 0; channel < 3; channel++) {
      rgb[channel] = (rgb[channel] ?? 0) + (pixels[at + channel] ?? 0) * a
    }
  }
  return { alpha: alpha / (pixels.length / 4), rgb: rgb.map((sum) => sum / alpha) }
}

/**
 * A tile box-filtered by hand from the generated cells under it, as the sky does its home cells,
 * its mean colours toned by brightness as the sky tones them.
 */
function boxFiltered(cells: readonly Cell[], level: number, left: number, top: number) {
  const per = 1 << level
  const sums = new Float64Array(TILE_SIZE * TILE_SIZE * 4)
  for (const cell of cells) {
    const at = (((cell.y - top) >> level) * TILE_SIZE + ((cell.x - left) >> level)) * 4
    const hex = Number.parseInt(cell.colour.slice(1), 16)
    sums[at] = (sums[at] ?? 0) + (hex >> 16)
    sums[at + 1] = (sums[at + 1] ?? 0) + ((hex >> 8) & 255)
    sums[at + 2] = (sums[at + 2] ?? 0) + (hex & 255)
    sums[at + 3] = (sums[at + 3] ?? 0) + 1
  }
  const pixels = new Uint8ClampedArray(sums.length)
  for (let at = 0; at < sums.length; at += 4) {
    const count = sums[at + 3] ?? 0
    if (count === 0) continue
    const brightness = (POINT_GAIN * count) / per
    const mean = [0, 1, 2].map((channel) => (sums[at + channel] ?? 0) / count)
    toned(mean as [number, number, number], brightness).forEach((value, channel) => {
      pixels[at + channel] = value
    })
    pixels[at + 3] = Math.min(1, brightness) * 255
  }
  return pixels
}

test('a far deep tile drawn from the formulas looks like its generated stars box-filtered', () => {
  const sky = new Sky([])
  const level = 4
  const span = TILE_SIZE << level
  // The tile just off the core, where arms, disc and bulge all reach.
  const tx = Math.floor((galaxy.x + galaxy.radius * 0.2) / span)
  const ty = Math.floor(galaxy.y / span)
  const left = tx * span
  const top = ty * span

  const formula = summary(sky.pixels(level, tx, ty))
  const stars = summary(
    boxFiltered(sky.within(left, top, left + span, top + span), level, left, top),
  )

  expect(stars.alpha).toBeGreaterThan(20)
  expect(formula.alpha).toBeGreaterThan(stars.alpha * 0.85)
  expect(formula.alpha).toBeLessThan(stars.alpha * 1.15)
  // The sky snaps each pixel to a palette colour; the hand filter keeps the exact mean.
  formula.rgb.forEach((channel, index) => {
    expect(Math.abs(channel - (stars.rgb[index] ?? 0))).toBeLessThan(25)
  })
})
