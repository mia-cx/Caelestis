import { expect, test } from 'vitest'
import { WheelZoom } from './wheel.js'

const PIXELS = 0
const scroll = (deltaY: number) => ({ deltaY, deltaMode: PIXELS, shiftKey: false })
const unbounded = () => new WheelZoom((cellSize) => cellSize)

test('a mouse notch eases about 1.1× over a fifth of a second, as on Wplace', () => {
  const zoom = unbounded()
  expect(zoom.wheel(scroll(-100), 10, 0)).toBeUndefined()
  const midway = zoom.frame(10, 120)
  expect(midway).toBeGreaterThan(10)
  expect(midway).toBeLessThan(11.1)
  expect(zoom.frame(10, 300)).toBeCloseTo(10 * (2 / (1 + Math.exp(-100 / 450))), 6)
  expect(zoom.easing).toBe(false)
})

test('notches in a row add up rather than restart from where the view is', () => {
  const zoom = unbounded()
  const notch = 4.000244140625 * 25
  zoom.wheel(scroll(notch), 10, 0)
  const partway = zoom.frame(10, 50) ?? 10
  zoom.wheel(scroll(notch), partway, 50)
  const step = 2 / (1 + Math.exp(-notch / 450))
  expect(zoom.frame(partway, 400)).toBeCloseTo(10 / step ** 2, 6)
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
  const notch = 4.000244140625 * 25
  zoom.wheel(scroll(notch), partway, 100)
  expect(zoom.frame(partway, 400)).toBeCloseTo(partway / (2 / (1 + Math.exp(-notch / 450))), 6)
})

test('a trackpad follows the fingers, at no more than 2× an event', () => {
  const zoom = unbounded()
  expect(zoom.wheel(scroll(2), 10, 0)).toBeCloseTo(10 / (2 / (1 + Math.exp(-0.02))), 6)
  expect(zoom.easing).toBe(false)
  expect(zoom.wheel(scroll(-5000), 10, 16)).toBeCloseTo(20, 6)
})
