import { expect, it } from 'vitest'
import { fitted, paintedArea } from './canvas.ts'

it('crops a canvas to what was painted, down to a single black pixel, or to nothing', () => {
  const canvas = new Uint32Array(20 * 10)
  expect(paintedArea(canvas, 20)).toBeUndefined()
  // Black, opaque: its colour is zero, its alpha isn't.
  canvas[3 * 20 + 7] = 0xff000000
  expect(paintedArea(canvas, 20)).toEqual({ x: 7, y: 3, width: 1, height: 1 })
  canvas[8 * 20 + 2] = 0xffffffff
  expect(paintedArea(canvas, 20)).toEqual({ x: 2, y: 3, width: 6, height: 6 })
})

it('enlarges by whole steps up to a limit, and shrinks to fit', () => {
  const box = { width: 296, height: 200 }
  expect(fitted({ width: 100, height: 60 }, box, 8)).toBe(2)
  expect(fitted({ width: 19, height: 12 }, box, 8)).toBe(8)
  expect(fitted({ width: 2000, height: 1000 }, box, 8)).toBe(0.148)
})
