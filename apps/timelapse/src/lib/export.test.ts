import { describe, expect, it } from 'vitest'
import {
  canvasAt,
  fileName,
  framingRect,
  fromUtcInput,
  screenRect,
  shownLevel,
  spanning,
  toUtcInput,
} from './export.ts'
import { CANVAS_PIXELS, toCanvas } from './geo.ts'

const SIZE = { width: 1600, height: 900 }

describe('the selection on screen', () => {
  // Paris at zoom 14: 2 ** 14 * 512 / 2,048,000 = 4.096 CSS pixels a canvas pixel.
  const paris = { lat: 48.8566, lng: 2.3522, zoom: 14 }

  it("frames a selection for a link: centred, filling the map's narrower side", () => {
    const rect = {
      x: [1_037_000, 1_038_000] as [number, number],
      y: [704_000, 704_500] as [number, number],
    }
    const view = framingRect(rect, SIZE)
    expect(screenRect(view, rect, SIZE)).toEqual({
      left: expect.closeTo(0, 6),
      top: expect.closeTo(50, 6),
      width: expect.closeTo(1600, 6),
      height: expect.closeTo(800, 6),
    })
  })

  it('draws a rectangle where its canvas pixels are, and reads them back', () => {
    const [cx, cy] = toCanvas(paris.lat, paris.lng)
    const rect = {
      x: [Math.floor(cx), Math.floor(cx) + 100] as [number, number],
      y: [Math.floor(cy), Math.floor(cy) + 50] as [number, number],
    }
    const on = screenRect(paris, rect, SIZE)
    expect(on.width).toBeCloseTo(409.6)
    expect(on.height).toBeCloseTo(204.8)
    const [x, y] = canvasAt(paris, on.left, on.top, SIZE)
    expect(x).toBeCloseTo(rect.x[0], 6)
    expect(y).toBeCloseTo(rect.y[0], 6)
  })

  it('draws a selection past the antimeridian on the copy of the world in view', () => {
    const fiji = { lat: -17, lng: 179.99, zoom: 14 }
    const rect = {
      x: [0, 10] as [number, number],
      y: [toCanvas(-17, 0)[1], toCanvas(-17, 0)[1] + 10] as [number, number],
    }
    // Canvas column 0 is just east of the centre, not a world away.
    expect(screenRect(fiji, rect, SIZE).left).toBeGreaterThan(SIZE.width / 2)
    expect(screenRect(fiji, rect, SIZE).left).toBeLessThan(SIZE.width)
    expect(canvasAt(fiji, SIZE.width, 0, SIZE)[0]).toBeLessThan(CANVAS_PIXELS / 2)
  })

  it('snaps a drag to whole pixels, both ends in, either way round', () => {
    expect(spanning([10.7, 20.2], [3.1, 25.9])).toEqual({ x: [3, 11], y: [20, 26] })
    expect(spanning([5.5, 5.5], [5.9, 5.1])).toEqual({ x: [5, 6], y: [5, 6] })
  })
})

it('preselects the level the player shows', () => {
  // Zoom 11.97 is a canvas pixel a CSS pixel: level 0, and level 1 on a 0.5× screen.
  expect(shownLevel(Math.log2(4000), 1)).toBe(0)
  expect(shownLevel(Math.log2(4000), 0.5)).toBe(1)
  expect(shownLevel(Math.log2(4000) - 3.5, 1)).toBe(3)
})

it('names the file by where and when', () => {
  const [x, y] = toCanvas(48.8566, 2.3522)
  const rect = { x: [x - 5, x + 5] as [number, number], y: [y - 5, y + 5] as [number, number] }
  const at = Date.UTC(2026, 11, 10, 14, 30, 59)
  expect(fileName(rect, { at }, 'webp')).toBe('wplace-48.8566N-2.3522E-2026-12-10T1430Z.webp')
  const range = { from: at, to: at + 86_400_000, fps: 30, timing: { seconds: 10 } }
  expect(fileName(rect, range, 'apng')).toBe(
    'wplace-48.8566N-2.3522E-2026-12-10T1430Z-2026-12-11T1430Z.png',
  )
})

it('reads and writes time inputs in UTC', () => {
  const at = Date.UTC(2026, 11, 10, 14, 30)
  expect(toUtcInput(at)).toBe('2026-12-10T14:30')
  expect(fromUtcInput('2026-12-10T14:30')).toBe(at)
})
