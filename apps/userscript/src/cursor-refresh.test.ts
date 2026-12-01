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

type CameraEvent = 'move' | 'moveend'
type CameraListener = (event: { readonly originalEvent?: Event }) => void

/** What Wplace's own handlers receive: Space presses on `document`, moves on `window`. */
let received: string[]
let cameraListeners: Record<CameraEvent, Set<CameraListener>>
let teardown: (() => void)[]

const canvas = document.createElement('canvas')
const map = {
  getCanvas: () => canvas,
  on: (type: CameraEvent, listener: CameraListener) => cameraListeners[type].add(listener),
  off: (type: CameraEvent, listener: CameraListener) => cameraListeners[type].delete(listener),
} as unknown as MapLike
const fireCamera = (type: CameraEvent, originalEvent?: Event): void => {
  for (const listener of cameraListeners[type])
    listener(originalEvent === undefined ? {} : { originalEvent })
}
/** A flight, jump, or pan coming to rest. */
const settleCamera = (): void => fireCamera('moveend')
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
  cameraListeners = { move: new Set(), moveend: new Set() }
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

it("leaves Wplace's own input alone, so Space held through an arrow-key pan draws its line on the next move", () => {
  key('keydown')
  fireCamera('move', new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  settleCamera()
  canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
  expect(received).toEqual(['keydown:Space', 'mousemove'])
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
