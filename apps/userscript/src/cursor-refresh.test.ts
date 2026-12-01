// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ActiveAllianceSurface } from './alliance-surface.js'
import { installCursorRefresh, refreshPaintTarget, syncCursorRefreshMap } from './cursor-refresh.js'
import type { MapLike } from './map-handle.js'
import { forwardPaintKey, installHeldKeyTracker, isForwardedEvent } from './simulated-input.js'

const harness = vi.hoisted(() => ({
  open: true,
  refresh: false,
  alliance: null as ActiveAllianceSurface | null,
}))
vi.mock('./wplace-paint.js', () => ({ isPaintOpen: () => harness.open }))
vi.mock('./alliance-editor-dom.js', () => ({
  activeAllianceEditorStage: () => harness.alliance?.stage ?? null,
  activeAllianceDialog: () => harness.alliance?.stage?.closest('dialog[open]') ?? null,
}))
vi.mock('./alliance-surface.js', () => ({
  activeAllianceSurface: () => harness.alliance,
  currentSurface: () => ({ kind: harness.alliance === null ? 'world' : 'alliance-headquarters' }),
}))
vi.mock('./settings.js', () => ({
  getState: () => ({ simulatedInput: harness.refresh ? { 'cursor-refresh': true } : {} }),
}))

type CameraListener = () => void

/** What Wplace's own handlers receive: Space presses on `document`, moves on `window`. */
let received: string[]
let settledListeners: Set<CameraListener>
let teardown: (() => void)[]

const canvas = document.createElement('canvas')
const map = {
  getCanvas: () => canvas,
  on: (_type: 'moveend', listener: CameraListener) => settledListeners.add(listener),
  off: (_type: 'moveend', listener: CameraListener) => settledListeners.delete(listener),
} as unknown as MapLike
/** A flight, jump, or pan coming to rest. */
const settleCamera = (): void => {
  for (const listener of settledListeners) listener()
}
const key = (type: 'keydown' | 'keyup'): void => {
  document.dispatchEvent(
    new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true }),
  )
}
/** The painter's real mouse over `target`. */
const realMove = (target: Element = canvas): void => {
  target.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerType: 'mouse',
      clientX: 5,
      clientY: 5,
    }),
  )
}
const listen = (target: EventTarget, type: string): void => {
  const record = (event: Event): void => {
    received.push(type === 'keydown' ? `${type}:${(event as KeyboardEvent).code}` : type)
  }
  target.addEventListener(type, record)
  teardown.push(() => target.removeEventListener(type, record))
}

beforeEach(() => {
  harness.open = true
  harness.refresh = false
  harness.alliance = null
  received = []
  settledListeners = new Set()
  document.body.append(canvas)
  document.elementFromPoint = () => canvas
  teardown = [installHeldKeyTracker(), installCursorRefresh()]
  syncCursorRefreshMap(map)
  listen(document, 'keydown')
  listen(window, 'mousemove')
  listen(window, 'pointermove')
})

afterEach(() => {
  for (const undo of teardown.reverse()) undo()
  document.body.innerHTML = ''
})

it("leaves Wplace's own input alone, so Space held through a pan draws its line on the next move", () => {
  key('keydown')
  settleCamera()
  realMove()
  expect(received).toEqual(['keydown:Space', 'pointermove'])
})

it('puts the paint target under the still mouse after a flight only with its own switch on', () => {
  const forwarded: boolean[] = []
  const record = (event: Event): void => {
    forwarded.push(isForwardedEvent(event))
  }
  window.addEventListener('mousemove', record)
  teardown.push(() => window.removeEventListener('mousemove', record))

  realMove()
  settleCamera()
  expect(forwarded).toEqual([])

  harness.refresh = true
  settleCamera()
  expect(forwarded).toEqual([true])
  expect(received).toEqual(['pointermove', 'mousemove'])
})

it("never refreshes while Space is physically held, even after shift-paint's forwarded release", () => {
  harness.refresh = true
  realMove()
  key('keydown')
  // Shift-paint pauses Wplace's hold with a forwarded release while the key stays down.
  forwardPaintKey('keyup')
  settleCamera()
  expect(received).toEqual(['pointermove', 'keydown:Space'])

  key('keyup')
  settleCamera()
  expect(received).toEqual(['pointermove', 'keydown:Space', 'mousemove'])
})

it('refreshes the HQ artboard after a jump with its switch off, since HQ checks no input', () => {
  const stage = document.createElement('div')
  const frame = document.createElement('div')
  stage.append(frame)
  document.body.append(stage)
  harness.alliance = { stage, frame } as unknown as ActiveAllianceSurface
  document.elementFromPoint = () => frame
  realMove(frame)
  received.length = 0
  refreshPaintTarget(frame, 'pointermove')
  expect(received).toEqual(['pointermove'])
})
