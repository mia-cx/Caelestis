import { describe, expect, it } from 'vitest'
import { chargesToWait, levelAt, pixelsForLevel, pixelsPerCharge } from './wplace-rules.js'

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

describe('spending droplets', () => {
  // Level 500 takes 1,310 pixels to the next level, so 1,000 pixels from its start cross none.
  const level500 = pixelsForLevel(500)

  it.each([
    // Unspent droplets change nothing; a flag spends 0.9 of a charge a pixel.
    ['none', level500, false, 900 + 100],
    ['none', level500, true, 900],
    // Pixel 500 buys 30 charges; the 500 droplets of pixel 1,000 come too late to paint.
    ['charges', level500, false, 1_000 - 30],
    ['charges', level500, true, 900 - 30],
    // Pixel 1 levels up: its 501 droplets buy 30 charges, and pixel 500 tops them up for 30 more.
    ['charges', pixelsForLevel(501) - 1, false, 1_000 - 60],
    // Level 500 holds 1,058 max charges, short of a day's 2,880, so every droplet buys max charges.
    ['realistic', level500, true, 900],
    // A flag's 20,000 droplets never come in 1,000 pixels, so the fastest buys paint charges only.
    ['optimal', level500, false, 1_000 - 30],
  ] as const)(
    '%s from %i pixels painted, owning the flag: %s, waits %d charges for 1,000 pixels',
    (spend, painted, flag, charges) => {
      expect(chargesToWait(1_000, { painted, flag, spend })).toBeCloseTo(charges, 9)
    },
  )

  it('keeps whole charges exact across level ups', () => {
    // 240 pixels from 14 cross four levels, and 0.9 of a charge each is exactly 216.
    expect(chargesToWait(240, { painted: 14, flag: true, spend: 'none' })).toBe(216)
    expect(chargesToWait(240, { painted: 14, flag: true, spend: 'realistic' })).toBe(216)
  })

  it('keeps the longest wait across several level ups', () => {
    // Level 100 to 104, flag owned, buying paint charges: stepping pixel by pixel gives 1,783.5.
    expect(chargesToWait(2_216, { painted: 35_265, flag: true, spend: 'charges' })).toBe(1_783.5)
  })

  it('skips max charges a painter already holds', () => {
    // A day's worth held and the flag owned, Realistic buys only paint charges, as Optimal does.
    const job = { painted: level500, flag: true, maxCharges: 2_880 }
    expect(chargesToWait(1_000, { ...job, spend: 'realistic' })).toBe(900 - 30)
    expect(chargesToWait(1_000, { ...job, spend: 'optimal' })).toBe(900 - 30)
  })

  it('buys a flag first when it pays back before the end', () => {
    const job = { painted: level500, flag: false }
    expect(chargesToWait(2_000_000, { ...job, spend: 'optimal' })).toBeLessThan(
      chargesToWait(2_000_000, { ...job, spend: 'charges' }),
    )
  })
})
