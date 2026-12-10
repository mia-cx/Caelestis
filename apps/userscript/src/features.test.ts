// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { setFeatureOn } from './feature-switches.js'
import { loadFeatures, startFeatures } from './features.js'
import { observeCharges } from './wplace-charges.js'

vi.mock('./alliance-editor-dom.js', () => ({
  activeAllianceEditorStage: () => null,
  activeAllianceDialog: () => null,
}))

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
