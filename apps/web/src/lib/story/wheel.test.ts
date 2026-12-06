import { expect, test } from 'vitest'
import { WheelZoom } from './wheel.js'

const PIXELS = 0
const scroll = (deltaY: number) => ({ deltaY, deltaMode: PIXELS, shiftKey: false })
const unbounded = () => new WheelZoom((cellSize) => cellSize)
/** One mouse notch out, as Chrome reports it on Wplace. */
const NOTCH = 4.000244140625 * 25

/** Where one notch out from `cellSize` settles, on a zoom with nothing else going on. */
const settledNotch = (cellSize: number) => {
  const zoom = unbounded()
  zoom.wheel(scroll(NOTCH), cellSize, 0)
  return zoom.frame(cellSize, 400) ?? cellSize
}

test('a mouse notch eases about 1.1× over a fifth of a second, as on Wplace', () => {
  const zoom = unbounded()
  expect(zoom.wheel(scroll(-100), 10, 0)).toBeUndefined()
  const midway = zoom.frame(10, 120)
  expect(midway).toBeGreaterThan(10)
  expect(midway).toBeLessThan(11.1)
  expect(zoom.frame(10, 300)).toBeCloseTo(11.106561, 6)
  expect(zoom.easing).toBe(false)
})

test('notches in a row add up rather than restart from where the view is', () => {
  const zoom = unbounded()
  zoom.wheel(scroll(NOTCH), 10, 0)
  const partway = zoom.frame(10, 50) ?? 10
  zoom.wheel(scroll(NOTCH), partway, 50)
  const step = settledNotch(10) / 10
  expect(zoom.frame(partway, 400)).toBeCloseTo(10 * step ** 2, 6)
})

test('a zoom key eases 2× over 300ms, a second press zooming 2× from where the view is', () => {
  const zoom = unbounded()
  zoom.key(2, 10, 0)
  const partway = zoom.frame(10, 150) ?? 10
  expect(partway).toBeGreaterThan(10 * 2 ** 0.5)
  expect(partway).toBeLessThan(20)
  zoom.key(2, partway, 150)
  expect(zoom.frame(partway, 449)).toBeLessThan(partway * 2)
  expect(zoom.frame(partway, 450)).toBeCloseTo(partway * 2, 6)
  expect(zoom.easing).toBe(false)
})

test('a notch scrolled out during a key zoom zooms out from where the view is', () => {
  const zoom = unbounded()
  zoom.key(2, 10, 0)
  const partway = zoom.frame(10, 100) ?? 10
  zoom.wheel(scroll(NOTCH), partway, 100)
  const settled = zoom.frame(partway, 400)
  expect(settled).toBeLessThan(partway)
  expect(settled).toBeCloseTo(settledNotch(partway), 6)
})

test('a trackpad follows the fingers, at no more than 2× an event', () => {
  const zoom = unbounded()
  expect(zoom.wheel(scroll(2), 10, 0)).toBeCloseTo(9.900993, 6)
  expect(zoom.easing).toBe(false)
  expect(zoom.wheel(scroll(-5000), 10, 16)).toBeCloseTo(20, 6)
})
