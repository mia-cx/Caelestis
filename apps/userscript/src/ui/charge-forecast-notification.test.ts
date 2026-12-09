// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { NotificationKind } from '../storage-bridge/protocol.js'
import { observeCharges, resetCharges } from '../wplace-charges.js'
import { installChargeForecast } from './charge-forecast.js'

/**
 * The chip with an app behind the bridge, as in Safari. The app (`SafariWebExtensionHandler.swift`)
 * is a fake that answers whether the painter has the kind on; happy-dom can't hand a port across
 * `postMessage`, so the fake stands at the bridge. Its own file, since the chip keeps the app's last
 * answer for the page's lifetime.
 */

const requests: Array<{ kind: NotificationKind; at: number }> = []
let appHasItOn = true

vi.mock('../storage-bridge/connect.js', () => ({
  bridgedNotification: async (kind: NotificationKind, at: number): Promise<boolean> => {
    requests.push({ kind, at })
    return appHasItOn
  },
}))

const chip = (): HTMLElement => document.getElementById('caelestis-charge-forecast') as HTMLElement

const accessibleName = (): string =>
  [...chip().childNodes]
    .filter((node) => !(node instanceof HTMLElement && node.hidden))
    .map((node) => node.textContent ?? '')
    .join('')

const NOON = Date.UTC(2026, 11, 8, 12, 0, 0)

beforeAll(() => {
  // Only Date: `waitFor` runs on real timers.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOON)
  installChargeForecast()
})

afterEach(() => {
  resetCharges()
  requests.length = 0
})

describe('charge forecast with the Safari app', () => {
  it('keeps the notification on the forecast, and offers no calendar while the app has it', async () => {
    // 61:40 to full, which rounds up to 13:02 so the notification never comes early.
    observeCharges({ count: 57.5, max: 60, cooldownMs: 1_480_000 }, NOON)
    await vi.waitFor(() => expect(accessibleName()).toBe("Full in 1:01:40, you'll be notified"))
    expect(requests).toEqual([{ kind: 'chargesFull', at: Date.UTC(2026, 11, 8, 13, 2, 0) }])
    expect(chip().hasAttribute('disabled')).toBe(true)

    // The same forecast again sends nothing; a new one moves the notification.
    observeCharges({ count: 57.5, max: 60, cooldownMs: 1_480_000 }, NOON)
    observeCharges({ count: 59.5, max: 60, cooldownMs: 1_480_000 }, NOON)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toEqual({ kind: 'chargesFull', at: Date.UTC(2026, 11, 8, 12, 13, 0) })
  })

  it('offers the calendar once the painter turns the notification off in the app', async () => {
    appHasItOn = true
    observeCharges({ count: 57.5, max: 60, cooldownMs: 1_480_000 }, NOON)
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))

    // Back from the app, the page asks again.
    appHasItOn = false
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(accessibleName()).toBe('Full in 1:01:40, add to calendar'))
    expect(chip().hasAttribute('disabled')).toBe(false)
  })
})
