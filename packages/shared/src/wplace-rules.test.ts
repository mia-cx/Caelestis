import { describe, expect, it } from 'vitest'
import {
  chargesToWait,
  DROPLET_PACKS,
  levelAt,
  PAINT_CHARGES_PACK,
  paintAtOnce,
  pixelsForLevel,
  pixelsPerCharge,
} from './wplace-rules.js'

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

describe('painting at once', () => {
  const held = { maxCharges: 0, droplets: 0 }

  it('buys nothing when waiting fills enough charges', () => {
    expect(paintAtOnce(2_880, { ...held, maxCharges: 3_000 })).toMatchObject({
      chargePacks: 0,
      droplets: 0,
      cents: 0,
    })
  })

  it('buys only the charges past max charges, spending held droplets first', () => {
    // 1,000 past 2,000 max charges is 34 packs of 30, 17,000 droplets; 5,000 held leaves 12,000.
    const buy = paintAtOnce(3_000, { maxCharges: 2_000, droplets: 5_000 })
    expect(buy).toMatchObject({ chargePacks: 34, droplets: 12_000, cents: 500 })
    expect(buy.packs).toEqual([1, 0, 0, 0, 0, 0])
  })

  it('waits for every charge past max charges when buying none', () => {
    // 3,000 pixels from 60 max charges: 2,940 charges, 30 seconds each.
    expect(paintAtOnce(3_000, { maxCharges: 60, droplets: 5_000 }, 0)).toMatchObject({
      chargePacks: 0,
      cents: 0,
      waitMs: 2_940 * 30_000,
    })
  })

  it('buys a share of the charges and waits for the rest', () => {
    // Half of 2,940 is 49 packs of 30; the other 1,470 charges are waited for.
    expect(paintAtOnce(3_000, { maxCharges: 60, droplets: 0 }, 50)).toMatchObject({
      chargePacks: 49,
      droplets: 24_500,
      cents: 500,
      waitMs: 1_470 * 30_000,
    })
  })

  it('buys exactly the packs a share holds, with no extra from rounding', () => {
    // 55% of 1,800 is exactly 990 charges, 33 packs; 16,500 held droplets pay for all of them.
    expect(paintAtOnce(1_860, { maxCharges: 60, droplets: 16_500 }, 55)).toMatchObject({
      chargePacks: 33,
      cents: 0,
    })
  })

  it('takes one bigger pack over several smaller ones that cost more', () => {
    // 165,000 droplets: the $30 pack, not 2 × 78,750 + 25,000 for $35.
    const buy = paintAtOnce(9_900, held)
    expect(buy).toMatchObject({ droplets: 165_000, cents: 3_000 })
    expect(buy.packs).toEqual([0, 0, 1, 0, 0, 0])
  })

  it('takes the fewest packs of equally cheap ones', () => {
    // 167,000 droplets for $35: 165,000 + 25,000, not 7 × 25,000.
    const buy = paintAtOnce(10_000, held)
    expect(buy).toMatchObject({ droplets: 167_000, cents: 3_500 })
    expect(buy.packs).toEqual([1, 0, 1, 0, 0, 0])
  })

  it('finds the cheapest packs for every amount, as a search over every combination does', () => {
    const step = 1_250
    const most = 8_000_000 / step
    const cheapest = [0]
    for (let s = 1; s <= most; s++) {
      cheapest[s] = Math.min(
        ...DROPLET_PACKS.map(
          (pack) => cheapest[Math.max(0, s - pack.droplets / step)]! + pack.cents,
        ),
      )
    }
    for (let s = 0; s <= most; s += 7) {
      const charges =
        Math.ceil((s * step) / PAINT_CHARGES_PACK.droplets) * PAINT_CHARGES_PACK.charges
      const buy = paintAtOnce(charges, held)
      const bought = buy.packs.reduce(
        (sum, count, i) => sum + count * DROPLET_PACKS[i]!.droplets,
        0,
      )
      expect(buy.cents).toBe(cheapest[Math.ceil(buy.droplets / step)])
      expect(bought).toBeGreaterThanOrEqual(buy.droplets)
    }
  })
})
