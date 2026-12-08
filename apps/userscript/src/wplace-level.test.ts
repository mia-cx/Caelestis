// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RequestRoute } from './page-requests.js'
import { observePaintRequests, onAcceptedPaint } from './paint-requests.js'
import { timeToGoal } from './ui/level-calculator.js'
import { observeAccountReads } from './wplace-account.js'
import { observeCharges, resetCharges } from './wplace-charges.js'
import {
  addPixelsPainted,
  installLevelTracking,
  levelAt,
  levelEstimate,
  observePixelsPainted,
  observeSignedOut,
  onLevelChange,
  pixelsForLevel,
  resetLevel,
} from './wplace-level.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

const routes = vi.hoisted((): RequestRoute[] => [])
vi.mock('./page-requests.js', () => ({
  observePageRequests: (route: RequestRoute) => {
    routes.push(route)
    return () => {}
  },
}))

afterEach(() => {
  resetLevel()
  resetCharges()
  vi.useRealTimers()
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

// Installed once: listeners outlive each test's reset.
observeAccountReads()
observePaintRequests()
installLevelTracking()

/** Wplace's own `/me` reads and paints, through the real response handlers. */
const wplace = () => {
  const observe = (path: string, init?: RequestInit) => {
    const url = new URL(`${BACKEND_ORIGIN}${path}`)
    const request = {
      raw: url.href,
      url,
      input: url.href,
      init,
      realm: window,
      isGet: () => init?.method === undefined,
      fetch,
    }
    return routes.flatMap((route) => route(request) ?? [])
  }
  const pixelsLeft = () => {
    const estimate = levelEstimate(null)
    return estimate === null || estimate === 'signed-out' ? null : estimate.pixelsLeft
  }
  return {
    pixelsLeft,
    /** Wplace's `/me` answers with `pixels` painted; resolves once it's read. */
    readMe: (pixels: number) =>
      new Promise<void>((read) => {
        const stop = onLevelChange(() => {
          stop()
          read()
        })
        for (const seen of observe('/me')) seen.response?.(Response.json({ pixelsPainted: pixels }))
      }),
    /** Wplace sends a paint of `count` pixels; the returned call delivers the server's reply. */
    paint: (count: number) => {
      const body = {
        season: 0,
        tiles: [
          {
            x: 0,
            y: 0,
            pixels: {
              x: Array.from({ length: count }, (_, i) => i),
              y: Array.from({ length: count }, () => 0),
              colors: Array.from({ length: count }, () => 1),
            },
          },
        ],
      }
      const seen = observe('/paint', { method: 'POST', body: JSON.stringify(body) })
      return () =>
        new Promise<void>((accepted) => {
          const stop = onAcceptedPaint(() => {
            stop()
            accepted()
          })
          for (const each of seen) each.response?.(Response.json({ painted: count }))
        })
    },
  }
}

describe('paints and /me reads in any order', () => {
  // 100 pixels painted; level 4 takes 163.
  it('counts a paint once when /me already counts it before its reply arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplace()
    await page.readMe(100)
    vi.setSystemTime(1_000)
    const reply = page.paint(4)
    // Wplace reads /me while the paint's reply is still on its way, and /me counts it.
    vi.setSystemTime(1_200)
    await page.readMe(104)
    expect(page.pixelsLeft()).toBe(59)
    vi.setSystemTime(1_400)
    await reply()
    expect(page.pixelsLeft()).toBe(59)

    // A paint sent after that read counts on top of it.
    vi.setSystemTime(2_000)
    await page.paint(4)()
    expect(page.pixelsLeft()).toBe(55)
  })

  it('counts a paint once when its reply arrives before a /me read that counts it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplace()
    await page.readMe(100)
    vi.setSystemTime(1_000)
    await page.paint(4)()
    expect(page.pixelsLeft()).toBe(59)
    vi.setSystemTime(1_200)
    await page.readMe(104)
    expect(page.pixelsLeft()).toBe(59)
  })
})

describe('estimated time', () => {
  it.each([
    // The charges on hand cover it, so the rate doesn't come into it.
    [0, 'Ready now'],
    // Rounded up, so it never reads ready early.
    [1, '1 min at your charge rate'],
    [59 * 60_000, '59 min at your charge rate'],
    [(3 * 60 + 12) * 60_000, '3 h 12 min at your charge rate'],
    [(2 * 24 * 60 + 4 * 60 + 30) * 60_000, '2 d 4 h at your charge rate'],
  ])('%i ms reads "%s"', (ms, text) => {
    expect(timeToGoal(ms)).toBe(text)
  })
})
