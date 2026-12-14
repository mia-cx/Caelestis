// @vitest-environment happy-dom
import { WORLD_PIXELS } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  labelPlacement,
  measuredLine,
  measureLine,
  measureText,
  nearestCopy,
  startMeasuring,
  stopMeasuring,
} from './measure.js'

/** Wplace's MapLibre map, captured, with its canvas on the page. Each client pixel is 0.01° east. */
const map = vi.hoisted(() => ({
  canvas: null as HTMLCanvasElement | null,
  getCanvas() {
    return this.canvas as HTMLCanvasElement
  },
  unproject: ([x]: [number, number]) => ({ lng: -180 + x * 0.01, lat: 0 }),
  project: () => ({ x: 0, y: 0 }),
  getCenter: () => ({ lng: 0, lat: 0 }),
  triggerRepaint: () => {},
}))
vi.mock('./map-handle.js', () => ({ getMap: () => map, onMapAttached: () => () => {} }))

describe('a measured line', () => {
  it('reads across, down, straight-line and in tiles between pixel centres', () => {
    const measured = measureLine({ from: { x: 1040, y: 520 }, to: { x: 1280, y: 445 } })
    expect(measureText(measured)).toBe('240 × 75 · 251.4 px · 0.25 tiles')
  })

  it('is one pixel long from a pixel to its neighbour', () => {
    const measured = measureLine({ from: { x: 7, y: 7 }, to: { x: 8, y: 7 } })
    expect(measured.distance).toBe(1)
  })

  it('reads one tile for 1,000 pixels across', () => {
    const measured = measureLine({ from: { x: 0, y: 0 }, to: { x: 1000, y: 0 } })
    expect(measureText(measured)).toBe('1,000 × 0 · 1,000 px · 1 tile')
  })

  it('measures across the antimeridian the short way round', () => {
    const from = { x: WORLD_PIXELS - 5, y: 300 }
    const to = { x: nearestCopy(4, from.x), y: 300 }
    expect(measureLine({ from, to }).dx).toBe(9)
  })
})

describe('the readout beside a measured line', () => {
  const chip = { width: 200, height: 20 }
  /** A 1,200 px window, less its 8 px edges. */
  const room = { left: 8, right: 1192 }

  it('sits centred above the line’s end', () => {
    expect(labelPlacement({ x: 600, y: 400 }, chip, room)).toEqual({ x: 500, y: 364 })
  })

  it('drops below the end when it would leave the top of the window', () => {
    expect(labelPlacement({ x: 600, y: 10 }, chip, room)).toEqual({ x: 500, y: 26 })
  })

  it('slides inside the window at either side, and clear of the panel', () => {
    expect(labelPlacement({ x: 0, y: 400 }, chip, room).x).toBe(8)
    expect(labelPlacement({ x: 1200, y: 400 }, chip, room).x).toBe(992)
    expect(labelPlacement({ x: 900, y: 400 }, chip, { left: 8, right: 820 }).x).toBe(620)
  })
})

describe('measuring on a map Wplace has drawn no tiles on yet', () => {
  afterEach(() => {
    stopMeasuring()
    document.body.replaceChildren()
  })

  const press = (target: EventTarget, type: string, clientX: number): void => {
    const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY: 50 }
    target.dispatchEvent(new PointerEvent(type, init))
  }

  /** MapLibre's canvas, alone in its container. */
  const mapCanvas = (): HTMLCanvasElement => {
    const container = document.body.appendChild(document.createElement('div'))
    return container.appendChild(document.createElement('canvas'))
  }

  it('draws a line from a drag on the map, rather than panning it', () => {
    map.canvas = mapCanvas()
    let panned = false
    map.canvas.addEventListener('pointerdown', () => {
      panned = true
    })
    startMeasuring()

    press(map.canvas, 'pointerdown', 100)
    press(map.canvas, 'pointermove', 300)
    press(map.canvas, 'pointerup', 300)

    expect(panned).toBe(false)
    expect(measuredLine()?.to.x).toBeGreaterThan(measuredLine()?.from.x ?? Infinity)
  })

  it('leaves a press on a control MapLibre mounts beside the canvas to the control', () => {
    map.canvas = mapCanvas()
    const button = map.canvas.parentElement?.appendChild(document.createElement('button'))
    if (button === undefined) throw new Error('the canvas has no container')
    startMeasuring()

    press(button, 'pointerdown', 100)
    press(button, 'pointerup', 300)

    expect(measuredLine()).toBeNull()
  })
})
