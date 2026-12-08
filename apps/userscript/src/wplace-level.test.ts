// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { formatDuration } from './ui/level-calculator.js'
import { observeCharges, resetCharges } from './wplace-charges.js'
import {
  addPixelsPainted,
  levelAt,
  levelEstimate,
  observePixelsPainted,
  observeSignedOut,
  pixelsForLevel,
  resetLevel,
} from './wplace-level.js'

afterEach(() => {
  resetLevel()
  resetCharges()
})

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

describe('level estimate', () => {
  it('is unknown until Wplace reports the account, and says so when it refuses it', () => {
    expect(levelEstimate(null)).toBeNull()
    observeSignedOut()
    expect(levelEstimate(null)).toBe('signed-out')
  })

  it('aims at the next level, and at a goal only while the goal is still ahead', () => {
    observePixelsPainted(100, 0)
    // 100 pixels is level 3.18; level 4 takes 163.
    expect(levelEstimate(null, 0)).toMatchObject({ target: 4, pixelsLeft: 63 })
    expect(levelEstimate(2, 0)).toMatchObject({ target: 4, pixelsLeft: 63 })
    expect(levelEstimate(5, 0)).toMatchObject({ target: 5, pixelsLeft: 154 })
  })

  it('spends the charges on hand first, then waits one cooldown per pixel', () => {
    observePixelsPainted(100, 0)
    observeCharges({ count: 14, max: 60, cooldownMs: 30_000 }, 0)
    // 63 pixels left, 14 painted now, 49 more at 30 s each.
    expect(levelEstimate(null, 0)).toMatchObject({ inMs: 49 * 30_000 })
    // A minute later two more charges have come in.
    expect(levelEstimate(null, 60_000)).toMatchObject({ inMs: 47 * 30_000 })
    observeCharges({ count: 80, max: 100, cooldownMs: 30_000 }, 0)
    expect(levelEstimate(null, 0)).toMatchObject({ inMs: 0 })
  })

  it('has no time until Wplace reports charges', () => {
    observePixelsPainted(100, 0)
    expect(levelEstimate(null, 0)).toMatchObject({ pixelsLeft: 63, inMs: null })
  })

  it('counts accepted paints, but not ones a newer reading already includes', () => {
    observePixelsPainted(100, 10_000)
    addPixelsPainted(4, 12_000)
    expect(levelEstimate(null, 12_000)).toMatchObject({ pixelsLeft: 59 })
    addPixelsPainted(4, 5_000)
    expect(levelEstimate(null, 12_000)).toMatchObject({ pixelsLeft: 59 })
  })
})

describe('estimated time', () => {
  it.each([
    [0, 'ready now'],
    // Rounded up, so it never reads ready early.
    [1, '1 min'],
    [59 * 60_000, '59 min'],
    [(3 * 60 + 12) * 60_000, '3 h 12 min'],
    [(2 * 24 * 60 + 4 * 60 + 30) * 60_000, '2 d 4 h'],
  ])('%i ms reads "%s"', (ms, text) => {
    expect(formatDuration(ms)).toBe(text)
  })
})
