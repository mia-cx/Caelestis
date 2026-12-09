import { WORLD_PIXELS } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { measureLine, measureText, nearestCopy } from './measure.js'

describe('a measured line', () => {
  it('reads across, down, straight-line and in tiles between pixel centres', () => {
    const measured = measureLine({ from: { x: 1040, y: 520 }, to: { x: 1280, y: 445 } })
    expect(measureText(measured)).toBe('240 × 75 · 251.4 px · 0.25 tiles')
  })

  it('is one pixel long from a pixel to its neighbour', () => {
    const measured = measureLine({ from: { x: 7, y: 7 }, to: { x: 8, y: 7 } })
    expect(measured.distance).toBe(1)
  })

  it('reads one tile for 1,000 pixels across', () => {
    const measured = measureLine({ from: { x: 0, y: 0 }, to: { x: 1000, y: 0 } })
    expect(measureText(measured)).toBe('1,000 × 0 · 1,000 px · 1 tile')
  })

  it('measures across the antimeridian the short way round', () => {
    const from = { x: WORLD_PIXELS - 5, y: 300 }
    const to = { x: nearestCopy(4, from.x), y: 300 }
    expect(measureLine({ from, to }).dx).toBe(9)
  })
})
