// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { wplaceTraffic } from '../test/wplace-traffic.js'
import type { RequestRoute } from './page-requests.js'
import { observePaintRequests } from './paint-requests.js'
import { observeAccountReads } from './wplace-account.js'
import {
  chargeForecast,
  forgetCharges,
  formatCountdown,
  installChargeSpending,
  observeCharges,
  onChargesChange,
  resetCharges,
  spendCharges,
} from './wplace-charges.js'

const routes = vi.hoisted((): RequestRoute[] => [])
vi.mock('./page-requests.js', () => ({
  observePageRequests: (route: RequestRoute) => {
    routes.push(route)
    return () => {}
  },
}))

// Installed once: listeners outlive each test's reset.
observeAccountReads()
observePaintRequests()
installChargeSpending()

afterEach(() => {
  resetCharges()
  vi.useRealTimers()
})

describe('charges and /me reads in any order', () => {
  const charges = (count: number) => ({ count, max: 60, cooldownMs: 30_000 })

  it('spends a paint once when it was sent in the same millisecond /me arrived with it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    // The clock doesn't move: the paint goes out, then /me arrives with its charges already spent.
    const reply = page.paint(4)
    await page.readMe({ charges: charges(6) })
    await reply()
    expect(chargeForecast()?.count).toBe(6)

    // A paint sent after that read spends from it.
    await page.paint(4)()
    expect(chargeForecast()?.count).toBe(2)
  })
})

describe('charge forecast', () => {
  it('projects regeneration from one reading', () => {
    expect(observeCharges({ count: 10.5, max: 60, cooldownMs: 30_000 }, 0)).toBe(true)

    expect(chargeForecast(0)).toMatchObject({
      count: 10.5,
      max: 60,
      full: false,
      fullInMs: 1_485_000,
    })
    expect(chargeForecast(60_000)?.count).toBe(12.5)
    expect(chargeForecast(10_000_000)).toMatchObject({
      count: 60,
      max: 60,
      full: true,
      fullInMs: 0,
    })
  })

  it('spends accepted paints against the projected count', () => {
    const changed = vi.fn()
    onChargesChange(changed)
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 0, 1)
    spendCharges(4, 2, 30_000)

    expect(chargeForecast(30_000)?.count).toBe(7)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('does not spend a paint sent before the reading arrived', () => {
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 5_000, 10)
    // Sent after the reading arrived: the reading can't include it.
    spendCharges(1, 11, 5_000)
    expect(chargeForecast(5_000)?.count).toBe(9)
    // Sent before: the reading may already reflect it.
    spendCharges(1, 9, 5_000)
    expect(chargeForecast(5_000)?.count).toBe(9)
  })

  it('forgets the reading and tells listeners once', () => {
    const changed = vi.fn()
    onChargesChange(changed)
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 0)
    forgetCharges()
    forgetCharges()

    expect(chargeForecast()).toBeNull()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('ignores readings that are missing or malformed', () => {
    expect(observeCharges(undefined)).toBe(false)
    expect(observeCharges({ count: 'ten', max: 60, cooldownMs: 30_000 })).toBe(false)
    expect(observeCharges({ count: 1, max: 0, cooldownMs: 30_000 })).toBe(false)
    expect(chargeForecast()).toBeNull()
    spendCharges(1, 1)
    expect(chargeForecast()).toBeNull()
  })

  it('formats countdowns rounded up to the second', () => {
    expect(formatCountdown(0)).toBe('0:00')
    expect(formatCountdown(1)).toBe('0:01')
    expect(formatCountdown(1_485_000)).toBe('24:45')
    expect(formatCountdown(3_661_000)).toBe('1:01:01')
  })
})
