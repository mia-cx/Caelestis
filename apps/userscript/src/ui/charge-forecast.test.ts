// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcceptedPaint } from '../paint-requests.js'
import {
  chargeForecast,
  installChargeSpending,
  observeCharges,
  resetCharges,
} from '../wplace-charges.js'
import {
  installChargeForecast,
  positionChargeForecast,
  renderChargeForecast,
} from './charge-forecast.js'

const acceptedPaintListeners: Array<(paint: AcceptedPaint) => void> = []
vi.mock('../paint-requests.js', () => ({
  onAcceptedPaint: (listener: (paint: AcceptedPaint) => void) => {
    acceptedPaintListeners.push(listener)
    return () => {}
  },
}))

const chip = (): HTMLElement => document.getElementById('caelestis-charge-forecast') as HTMLElement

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

beforeEach(() => document.body.replaceChildren())
afterEach(() => {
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
    expect(chip().textContent).toBe('Full in 1:00')
    expect(chip().title).toBe('58 of 60 charges')

    vi.setSystemTime(60_000)
    renderChargeForecast()
    expect(chip().textContent).toBe('Charges full')
  })

  it('spends accepted paints from the count regenerated since the reading', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    installChargeSpending()
    installChargeForecast()
    // The read is requested first in the page's event order, then the paint goes out and returns.
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 0, 1)

    vi.setSystemTime(30_000)
    const listener = acceptedPaintListeners.at(-1)
    expect(listener).toBeDefined()
    listener?.({ painted: 4, observedAt: 30, sent: 2, answered: 3 } as AcceptedPaint)

    expect(chargeForecast(30_000)?.count).toBe(7)
    expect(chip().textContent).toBe('Full in 26:30')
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
    expect(chip().textContent).toBe('Full in 0:30')
    expect(observer.takeRecords()).not.toHaveLength(0)
    observer.disconnect()
  })

  it('sits centred above the Paint button and hides when there is none', () => {
    window.innerHeight = 800
    mountPaintDock({ left: 300, top: 740, width: 120, height: 48 })
    positionChargeForecast()
    expect(chip().style.visibility).toBe('')
    expect(chip().style.left).toBe('360px')
    expect(chip().style.bottom).toBe('66px')

    document.body.replaceChildren(chip())
    positionChargeForecast()
    expect(chip().style.visibility).toBe('hidden')
  })
})
