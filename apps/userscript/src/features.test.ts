// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { setFeatureOn } from './feature-switches.js'
import { featureSettingsModel, loadFeatures, startFeatures } from './features.js'
import { observeCharges } from './wplace-charges.js'

vi.mock('./alliance-editor-dom.js', () => ({
  activeAllianceEditorStage: () => null,
  activeAllianceDialog: () => null,
}))

afterEach(() => {
  vi.useRealTimers()
})

const countdown = (): HTMLElement | null => document.getElementById('caelestis-charge-forecast')

/** Wplace's territory event Paint panel, which gets an Erase button. */
const openEventPanel = (): void => {
  document.body.innerHTML = `
    <canvas class="maplibregl-canvas"></canvas>
    <div class="paint-arena">
      <div>Green 60/60</div>
      <div class="grid"><button>Cancel</button><button>Paint</button></div>
    </div>`
}
const eraseButton = (): HTMLElement | null => document.querySelector('button[aria-label="Eraser"]')

it('takes a switched-off feature away live, and brings it back when switched on', () => {
  openEventPanel()
  observeCharges({ count: 58, max: 60, cooldownMs: 30_000 }, Date.now())
  loadFeatures()
  startFeatures()
  expect(countdown()?.hidden).toBe(false)
  expect(eraseButton()).not.toBeNull()

  setFeatureOn('charge-countdown', false)
  setFeatureOn('event-erase', false)
  expect(countdown()).toBeNull()
  expect(eraseButton()).toBeNull()

  // Switching one back on leaves the other off.
  setFeatureOn('charge-countdown', true)
  expect(countdown()?.hidden).toBe(false)
  expect(eraseButton()).toBeNull()

  setFeatureOn('event-erase', true)
  expect(eraseButton()).not.toBeNull()
})

it('takes the Christmas challenges away for good when 2027 starts, in a tab left open', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 31, 23, 58, 30))
  document.body.replaceChildren()
  loadFeatures()
  startFeatures()
  const shown = () => document.querySelector('caelestis-challenges') !== null
  const listed = () =>
    featureSettingsModel().some(({ features }) =>
      features.some(({ id }) => id === 'event-challenges'),
    )
  setFeatureOn('event-challenges', false)
  setFeatureOn('event-challenges', true)
  expect([shown(), listed()]).toEqual([true, true])

  vi.advanceTimersByTime(89_000)
  expect([shown(), listed()]).toEqual([true, true])
  vi.advanceTimersByTime(1_000)
  expect([shown(), listed()]).toEqual([false, false])

  // The switch can't bring it back.
  setFeatureOn('event-challenges', false)
  setFeatureOn('event-challenges', true)
  expect(shown()).toBe(false)
})
