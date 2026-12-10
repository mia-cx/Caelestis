// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { PaintCharge } from '../paint-requests.js'
import type { NotificationRequest } from '../storage-bridge/protocol.js'

/**
 * The chip with an app behind the bridge, as in Safari. happy-dom can't hand a port across
 * `postMessage`, so a fake app stands at the bridge. Like the real one
 * (`SafariWebExtensionHandler.swift`), it holds one pending time, takes a request only when it's no
 * older than the last it took, and answers whether the painter has the kind on. Each Wplace tab is
 * its own copy of the page's modules, since the chip keeps its state for the page's lifetime.
 */
const app = {
  on: true,
  newest: Number.NEGATIVE_INFINITY,
  pending: null as number | null,
  received: [] as NotificationRequest[],
}

vi.mock('../storage-bridge/connect.js', () => ({
  bridgedNotification: async (request: NotificationRequest): Promise<boolean> => {
    app.received.push(request)
    if (request.observed < app.newest) return app.on
    app.newest = request.observed
    if (app.on) app.pending = request.action === 'schedule' ? request.at : null
    return app.on
  },
}))

const paintListeners: Array<(event: PaintCharge) => void> = []
vi.mock('../paint-requests.js', () => ({
  onPaintCharge: (listener: (event: PaintCharge) => void) => {
    paintListeners.push(listener)
    return () => {}
  },
}))

const chip = (): HTMLElement => document.getElementById('caelestis-charge-forecast') as HTMLElement

const accessibleName = (): string =>
  [...chip().childNodes]
    .filter((node) => !(node instanceof HTMLElement && node.hidden))
    .map((node) => node.textContent ?? '')
    .join('')

const time = (hours: number, minutes: number, seconds = 0): number =>
  Date.UTC(2026, 11, 8, hours, minutes, seconds)
const NOON = time(12, 0)
/** 61:40 to full from noon, which rounds up to 13:02 so the notification never comes early. */
const NEARLY_FULL = { count: 57.5, max: 60, cooldownMs: 1_480_000 }

let documentListeners: MockInstance<typeof document.addEventListener>
const openTabs: Array<() => void> = []

/** A new Wplace tab with the chip installed. `close` removes what it listens to on the document. */
const openTab = async () => {
  vi.resetModules()
  const charges = await import('../wplace-charges.js')
  const { installChargeForecast } = await import('./charge-forecast.js')
  const before = documentListeners.mock.calls.length
  charges.installChargeSpending()
  installChargeForecast()
  const own = documentListeners.mock.calls.slice(before)
  const paint = paintListeners.at(-1)
  if (paint === undefined) throw new Error('the tab spends no charges')
  const close = (): void => {
    for (const [type, listener, options] of own)
      document.removeEventListener(type, listener, options)
  }
  openTabs.push(close)
  return { ...charges, paint, close }
}

/** The painter comes back to Wplace, from the app or another tab. */
const comeBack = (): void => {
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  // `waitFor` keeps the real timers; each tab's countdown interval is cleared after.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOON)
  documentListeners = vi.spyOn(document, 'addEventListener')
  document.body.replaceChildren()
  Object.assign(app, { on: true, newest: Number.NEGATIVE_INFINITY, pending: null, received: [] })
})

afterEach(() => {
  for (const close of openTabs.splice(0)) close()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('charge forecast with the Safari app', () => {
  it('keeps the notification on the forecast, and offers no calendar while the app has it', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    await vi.waitFor(() => expect(accessibleName()).toBe("Full in 1:01:40, you'll be notified"))
    expect(app.pending).toBe(time(13, 2))
    expect(chip().hasAttribute('disabled')).toBe(true)

    // The same forecast again sends nothing; a new one moves the notification.
    tab.observeCharges(NEARLY_FULL, NOON)
    tab.observeCharges({ ...NEARLY_FULL, count: 59.5 }, NOON)
    expect(app.received).toHaveLength(2)
    expect(app.pending).toBe(time(12, 13))
  })

  it('offers the calendar once the painter turns the notification off in the app', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))

    app.on = false
    comeBack()
    await vi.waitFor(() => expect(accessibleName()).toBe('Full in 1:01:40, add to calendar'))
    expect(chip().hasAttribute('disabled')).toBe(false)
  })

  it('withdraws the notification when the painter signs out', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    tab.forgetCharges()
    expect(app.pending).toBeNull()
  })

  it('withdraws it when a refused paint leaves charges full, and keeps it when they fill on time', async () => {
    const tab = await openTab()
    const FULL = { count: 60, max: 60, cooldownMs: 30_000 }
    tab.observeCharges(FULL, NOON, 1)
    const refused = {}
    tab.paint({ kind: 'sent', identity: refused, painted: 1, order: 2, at: NOON })
    expect(app.pending).toBe(time(12, 1))
    tab.paint({ kind: 'refused', identity: refused })
    expect(app.pending).toBeNull()

    const accepted = {}
    tab.paint({ kind: 'sent', identity: accepted, painted: 1, order: 3, at: NOON })
    tab.paint({ kind: 'answered', identity: accepted, order: 4, painted: 1 })
    expect(app.pending).toBe(time(12, 1))
    // Thirty seconds on the charge is back, as forecast, and a read confirms it.
    vi.setSystemTime(time(12, 0, 30))
    tab.observeCharges(FULL, time(12, 0, 30), 5)
    expect(app.pending).toBe(time(12, 1))
  })

  it("keeps a newer tab's time when the painter returns to an older tab", async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    // Half an hour on, the painter paints in a second tab, which moves the notification later.
    vi.setSystemTime(time(12, 30))
    const second = await openTab()
    second.observeCharges({ ...NEARLY_FULL, count: 56 }, time(12, 30))
    expect(app.pending).toBe(time(14, 9))

    second.close()
    comeBack()
    expect(app.pending).toBe(time(14, 9))
  })
})
