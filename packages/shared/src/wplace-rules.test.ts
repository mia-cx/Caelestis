import { describe, expect, it } from 'vitest'
import { levelAt, pixelsForLevel, pixelsPerCharge } from './wplace-rules.js'

describe('Wplace levels', () => {
  it.each([
    // A new account starts at level 1.
    [0, 1],
    // The first level up.
    [30, 2],
    // A live /me reading: Wplace's own level for that count, to the last digit.
    [1_080_239, 916.5015599211556],
  ])('%i pixels painted is level %d', (pixels, level) => {
    expect(levelAt(pixels)).toBeCloseTo(level, 12)
  })

  it('needs exactly pixelsForLevel(n) pixels to reach level n, and one fewer falls short', () => {
    for (let level = 2; level <= 3_000; level++) {
      const pixels = pixelsForLevel(level)
      expect(Math.floor(levelAt(pixels))).toBeGreaterThanOrEqual(level)
      expect(levelAt(pixels - 1)).toBeLessThan(level)
    }
  })
})

describe('flags', () => {
  it('make 90 charges paint 100 pixels, since the tenth given back paints too', () => {
    expect(90 * pixelsPerCharge(true)).toBeCloseTo(100, 12)
    expect(90 * pixelsPerCharge(false)).toBe(90)
  })
})
