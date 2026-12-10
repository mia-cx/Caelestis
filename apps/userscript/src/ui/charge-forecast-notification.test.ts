// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { PaintCharge } from '../paint-requests.js'
import type { NotificationRequest } from '../storage-bridge/protocol.js'

/**
 * The chip with an app behind the bridge, as in Safari. happy-dom can't hand a port across
 * `postMessage`, so a fake app stands at the bridge. Like the real one
 * (`SafariWebExtensionHandler.swift` and `NotificationSettings.swift`), it keeps the newest request
 * whether or not the painter has the kind on, holds one pending time that follows that request while
 * it's on, and answers whether one is pending. Each Wplace tab is its own copy of the page's modules,
 * since the chip keeps its state for the page's lifetime.
 */
const app = {
  on: true,
  newest: Number.NEGATIVE_INFINITY,
  /** The newest request's time, or `null` when it withdrew the notification. */
  at: null as number | null,
  /** When that request's charges were due full, unrounded. */
  due: null as number | null,
  pending: null as number | null,
  received: [] as NotificationRequest[],
  /** While set, answers wait for it, as from a slow app; requests are still kept in order. */
  gate: null as Promise<void> | null,
  /** Make the pending notification follow the newest request. Returns whether one is pending. */
  apply(): boolean {
    app.pending = app.at !== null && app.at > Date.now() ? app.at : null
    return app.pending !== null
  },
  /** The painter turns the kind on in the app. */
  turnOn(): void {
    app.on = true
    app.apply()
  },
  /** The painter turns the kind off in the app. */
  turnOff(): void {
    app.on = false
    app.pending = null
  },
}

vi.mock('../storage-bridge/connect.js', () => ({
  bridgedNotification: async (request: NotificationRequest): Promise<boolean> => {
    app.received.push(request)
    if (request.observed >= app.newest) {
      app.newest = request.observed
      if (request.action === 'schedule') Object.assign(app, { at: request.at, due: request.due })
      // Full charges keep a notification they reached when due, and withdraw one they beat.
      else if (request.action === 'cancel' || request.observed < (app.due ?? Infinity))
        Object.assign(app, { at: null, due: null })
    }
    const pending = app.on && app.apply()
    await app.gate
    return pending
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
  const { startChargeForecast, startChargeNotification } = await import('./charge-forecast.js')
  const before = documentListeners.mock.calls.length
  charges.installChargeSpending()
  startChargeNotification()
  const stop = startChargeForecast()
  const own = documentListeners.mock.calls.slice(before)
  const paint = paintListeners.at(-1)
  if (paint === undefined) throw new Error('the tab spends no charges')
  const close = (): void => {
    stop()
    for (const [type, listener, options] of own)
      document.removeEventListener(type, listener, options)
  }
  openTabs.push(close)
  return { ...charges, paint, close, stopCountdown: stop }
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
  Object.assign(app, {
    on: true,
    newest: Number.NEGATIVE_INFINITY,
    at: null,
    due: null,
    pending: null,
    received: [],
    gate: null,
  })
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

    // A new forecast moves the notification.
    tab.observeCharges({ ...NEARLY_FULL, count: 59.5 }, NOON)
    expect(app.pending).toBe(time(12, 13))
  })

  it('shows only the answer to the latest request, however late an earlier one comes', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))

    let answer = () => {}
    app.gate = new Promise((resolve) => {
      answer = resolve
    })
    tab.observeCharges({ ...NEARLY_FULL, count: 59.5 }, NOON)
    app.gate = null
    app.turnOff()
    comeBack()
    await vi.waitFor(() => expect(accessibleName()).toContain('add to calendar'))
    // The answer from before the painter turned it off arrives now, saying one was pending.
    answer()
    await Promise.resolve()
    await Promise.resolve()
    expect(accessibleName()).toContain('add to calendar')
  })

  it('withdraws what it scheduled once its reading is lost; a page with no reading sends nothing', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    // A signed-in read with no usable charges.
    tab.forgetCharges()
    expect(app.pending).toBeNull()
    expect(app.received.at(-1)?.action).toBe('cancel')

    const next = await openTab()
    next.forgetCharges()
    expect(app.received).toHaveLength(2)
  })

  it('offers the calendar once the painter turns the notification off in the app', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))

    app.turnOff()
    comeBack()
    await vi.waitFor(() => expect(accessibleName()).toBe('Full in 1:01:40, add to calendar'))
    expect(chip().hasAttribute('disabled')).toBe(false)
  })

  it('withdraws the notification when the painter signs out', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    tab.observeChargesSignedOut()
    expect(app.pending).toBeNull()
  })

  it('keeps the notification current with the countdown switched off', async () => {
    const tab = await openTab()
    tab.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    tab.stopCountdown()
    tab.observeCharges({ ...NEARLY_FULL, count: 59.5 }, NOON)
    expect(app.pending).toBe(time(12, 13))
    tab.observeChargesSignedOut()
    expect(app.pending).toBeNull()
  })

  it('withdraws the notification a closed tab left when the next page finds the painter signed out', async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))
    first.close()

    vi.setSystemTime(time(12, 10))
    const next = await openTab()
    next.observeChargesSignedOut()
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

  it('withdraws the notification a closed tab left when the next page reads charges full before it', async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))
    first.close()

    vi.setSystemTime(time(12, 10))
    const next = await openTab()
    next.observeCharges({ ...NEARLY_FULL, count: 60 }, time(12, 10))
    expect(app.pending).toBeNull()
  })

  it('schedules again when a fresh reading confirms the time another tab withdrew', async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))

    vi.setSystemTime(time(12, 5))
    const second = await openTab()
    second.observeChargesSignedOut()
    expect(app.pending).toBeNull()
    second.close()

    // Signed in again, the first tab reads the same charges, still full at 13:02.
    vi.setSystemTime(time(12, 10))
    first.observeCharges(NEARLY_FULL, NOON)
    expect(app.pending).toBe(time(13, 2))
  })

  it("keeps a newer tab's time when an older tab's paint is acknowledged at the count it spent", async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON, 1)
    const paint = {}
    first.paint({ kind: 'sent', identity: paint, painted: 1, order: 2, at: NOON })
    const firstTime = app.pending

    // Before the paint's answer comes, a second tab reads charges that put the time later.
    vi.setSystemTime(time(12, 5))
    const second = await openTab()
    second.observeCharges({ ...NEARLY_FULL, count: 55 }, time(12, 5), 3)
    const secondTime = app.pending
    expect(secondTime).not.toBe(firstTime)

    // The answer confirms what the first tab already spent, so its forecast is unchanged.
    first.paint({ kind: 'answered', identity: paint, order: 4, painted: 1 })
    expect(app.pending).toBe(secondTime)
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

  it('notifies at the newest forecast once turned on, and an older tab shows the bell for it', async () => {
    app.on = false
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    vi.setSystemTime(time(12, 30))
    const second = await openTab()
    second.observeCharges({ ...NEARLY_FULL, count: 56 }, time(12, 30))
    await vi.waitFor(() => expect(accessibleName()).toContain('add to calendar'))
    expect(app.pending).toBeNull()

    second.close()
    app.turnOn()
    expect(app.pending).toBe(time(14, 9))
    comeBack()
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))
    expect(app.pending).toBe(time(14, 9))
  })

  it('offers the calendar in an older tab when the newest request withdrew the notification', async () => {
    const first = await openTab()
    first.observeCharges(NEARLY_FULL, NOON)
    await vi.waitFor(() => expect(accessibleName()).toContain("you'll be notified"))

    vi.setSystemTime(time(12, 30))
    const second = await openTab()
    second.observeChargesSignedOut()
    second.close()
    comeBack()
    await vi.waitFor(() => expect(accessibleName()).toContain('add to calendar'))
    expect(app.pending).toBeNull()
  })
})
