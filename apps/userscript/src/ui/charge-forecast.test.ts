// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaintCharge } from '../paint-requests.js'
import {
  chargeForecast,
  installChargeSpending,
  observeCharges,
  resetCharges,
} from '../wplace-charges.js'
import {
  positionChargeForecast,
  renderChargeForecast,
  startChargeForecast,
} from './charge-forecast.js'

const paintChargeListeners: Array<(event: PaintCharge) => void> = []
vi.mock('../paint-requests.js', () => ({
  onPaintCharge: (listener: (event: PaintCharge) => void) => {
    paintChargeListeners.push(listener)
    return () => {}
  },
}))

const chip = (): HTMLElement => document.getElementById('caelestis-charge-forecast') as HTMLElement

/** What a screen reader announces: the chip's text, less any part that's hidden. */
const accessibleName = (): string =>
  [...chip().childNodes]
    .filter((node) => !(node instanceof HTMLElement && node.hidden))
    .map((node) => node.textContent ?? '')
    .join('')

const mountPaintDock = (rect: Partial<DOMRect>): HTMLButtonElement => {
  const dock = document.createElement('div')
  // Wplace's dock as rendered for a French reader; the label is translated after load.
  dock.className = 'bottom-safe-min-3 absolute left-1/2 z-30 -translate-x-1/2'
  const button = document.createElement('button')
  button.className = 'btn btn-lg sm:btn-xl relative btn-primary z-30 pixel-ui'
  button.textContent = 'Peindre'
  button.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 0, height: 0, ...rect }) as DOMRect
  dock.append(button)
  document.body.append(dock)
  return button
}

let stop = (): void => {}

beforeEach(() => document.body.replaceChildren())
afterEach(() => {
  stop()
  stop = () => {}
  resetCharges()
  vi.useRealTimers()
})

describe('charge forecast chip', () => {
  it('stays hidden until Wplace reports charges, then counts down to full', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    renderChargeForecast()
    expect(chip().hidden).toBe(true)

    observeCharges({ count: 58, max: 60, cooldownMs: 30_000 }, 0)
    renderChargeForecast()
    expect(chip().hidden).toBe(false)
    expect(accessibleName()).toBe('Full in 1:00, add to calendar')
    expect(chip().title).toBe('58 of 60 charges')

    vi.setSystemTime(60_000)
    renderChargeForecast()
    expect(accessibleName()).toBe('Charges full')
  })

  it('counts down from charges spent on a paint as Wplace sends it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    installChargeSpending()
    stop = startChargeForecast()
    // The read is requested first in the page's event order, then the paint goes out.
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 0, 1)

    vi.setSystemTime(30_000)
    const listener = paintChargeListeners.at(-1)
    expect(listener).toBeDefined()
    listener?.({ kind: 'sent', identity: {}, painted: 4, order: 2, at: 30_000 })

    expect(chargeForecast(30_000)?.count).toBe(7)
    expect(accessibleName()).toBe('Full in 26:30, add to calendar')
  })

  it('leaves the DOM alone while the countdown reads the same', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    observeCharges({ count: 58, max: 60, cooldownMs: 30_000 }, 0)
    renderChargeForecast()
    const observer = new MutationObserver(() => {})
    observer.observe(chip(), { childList: true, characterData: true, subtree: true })

    vi.setSystemTime(400)
    renderChargeForecast()
    expect(observer.takeRecords()).toHaveLength(0)

    vi.setSystemTime(30_000)
    renderChargeForecast()
    expect(accessibleName()).toBe('Full in 0:30, add to calendar')
    expect(observer.takeRecords()).not.toHaveLength(0)
    observer.disconnect()
  })

  it('saves the moment charges are full as a calendar event, and offers nothing once full', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 8, 12, 0, 0))
    const saved: Array<{ href: string; download: string }> = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ href: this.href, download: this.download })
    })
    // 61:40 to full, which rounds up to 13:02 so the alert never comes early.
    observeCharges({ count: 57.5, max: 60, cooldownMs: 1_480_000 }, Date.now())
    renderChargeForecast()

    chip().click()
    expect(saved).toHaveLength(1)
    expect(saved[0]?.download).toBe('wplace-charges-full.ics')
    const [type, body] = saved[0]?.href.split(',') ?? []
    expect(type).toBe('data:text/calendar;charset=utf-8')
    const ics = decodeURIComponent(body ?? '')
    expect(ics).toContain('\r\nDTSTART:20261208T130200Z\r\n')
    expect(ics).toContain('\r\nSUMMARY:Wplace charges full\r\n')

    vi.setSystemTime(Date.UTC(2026, 11, 8, 13, 5, 0))
    renderChargeForecast()
    expect(accessibleName()).toBe('Charges full')
    expect(chip().hasAttribute('disabled')).toBe(true)
  })

  it('leaves the screen when switched off and counts down again when switched on', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    observeCharges({ count: 58, max: 60, cooldownMs: 30_000 }, 0)
    stop = startChargeForecast()
    stop()
    stop = () => {}
    expect(chip()).toBeNull()

    // Nothing it followed brings it back while it's off: a tick, new charges, or the layout.
    vi.advanceTimersByTime(5_000)
    observeCharges({ count: 59, max: 60, cooldownMs: 30_000 }, 5_000)
    mountPaintDock({ left: 300, top: 740, width: 120, height: 48 })
    positionChargeForecast()
    expect(chip()).toBeNull()

    stop = startChargeForecast()
    expect(accessibleName()).toBe('Full in 0:30, add to calendar')
  })

  it('sits centred above the Paint button and hides when there is none', () => {
    window.innerHeight = 800
    mountPaintDock({ left: 300, top: 740, width: 120, height: 48 })
    stop = startChargeForecast()
    positionChargeForecast()
    expect(chip().style.visibility).toBe('')
    expect(chip().style.left).toBe('360px')
    expect(chip().style.bottom).toBe('66px')

    document.body.replaceChildren(chip())
    positionChargeForecast()
    expect(chip().style.visibility).toBe('hidden')
  })
})
