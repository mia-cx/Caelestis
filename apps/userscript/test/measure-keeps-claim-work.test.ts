import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  claimModeModel,
  handleClaimModeIntent,
  installClaimEditor,
  isCaptureModeActive,
  isClaimModeActive,
  startCaptureMode,
  startClaimMode,
  stopClaimMode,
} from '../src/claim-editor.js'
import { isMeasuring, stopMeasuring } from '../src/measure.js'
import { panelToggle } from '../src/ui/rail.js'

vi.mock('../src/map-view.js', () => ({
  canvasPixelAt: (x: number, y: number) => ({ x, y }),
  isMapInteractionTarget: (target: EventTarget | null) => target instanceof HTMLCanvasElement,
  screenProjection: () => null,
  requestMapFrame: () => {},
}))
vi.mock('../src/map-handle.js', () => ({ getMap: () => null, onMapAttached: () => {} }))
vi.mock('../src/ui/theme.js', () => ({ applyWplaceTheme: () => {} }))
vi.mock('../src/wplace-pixel-card.js', () => ({ dismissWplacePixelCard: () => {} }))

beforeEach(() => {
  installClaimEditor({
    myRegions: () => [],
    templateFor: () => null,
    save: async () => ({ ids: [], error: null }),
  })
})

afterEach(() => {
  stopMeasuring()
  stopClaimMode()
  document.body.replaceChildren()
})

/** Drag a rectangle across the map. */
const draw = () => {
  const canvas = document.body.appendChild(document.createElement('canvas'))
  for (const [type, x] of [
    ['pointerdown', 10],
    ['pointermove', 20],
    ['pointerup', 20],
  ] as const) {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: 10,
      }),
    )
  }
}

const clickMeasure = () => panelToggle('measure').click()

it('leaves a pending capture and its selection alone', () => {
  let signal: AbortSignal | undefined
  startCaptureMode({
    purpose: 'capture',
    capture: (_selection, _action, cancellation) => {
      signal = cancellation
      return new Promise(() => {})
    },
  })
  draw()
  handleClaimModeIntent({ type: 'capture', action: 'template' })
  const capturing = claimModeModel()

  clickMeasure()

  expect(isMeasuring()).toBe(false)
  expect(isCaptureModeActive()).toBe(true)
  expect(claimModeModel()).toEqual(capturing)
  expect(signal?.aborted).toBe(false)
})

it('leaves unsaved claim shapes alone', () => {
  startClaimMode('rectangle')
  draw()
  const drawn = claimModeModel()
  expect(drawn?.pixels).toBeGreaterThan(0)

  clickMeasure()

  expect(isMeasuring()).toBe(false)
  expect(claimModeModel()).toEqual(drawn)
})

it('takes over from claim mode when it holds nothing unsaved', () => {
  startClaimMode()

  clickMeasure()

  expect(isMeasuring()).toBe(true)
  expect(isClaimModeActive()).toBe(false)
})
