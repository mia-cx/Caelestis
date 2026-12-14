import { DEFAULT_APPEARANCE } from '@caelestis/ui/appearance'
import { expect, test } from 'vitest'
import { cellAt, drawsDetail, marked, snap } from './render'

test('zoomed out, a template marker sized in screen pixels keeps its shape and outline', () => {
  const art = { ...DEFAULT_APPEARANCE.templateMarker, unit: 'art', outline: false } as const
  expect(drawsDetail(art, 3.01)).toBe(true)
  // Art-sized and too small to see: a square stands in.
  expect(drawsDetail(art, 3)).toBe(false)
  expect(drawsDetail({ ...art, unit: 'screen' }, 3)).toBe(true)
  expect(drawsDetail({ ...art, outline: true, outlineUnit: 'screen' }, 3)).toBe(true)
  expect(drawsDetail({ ...art, outline: true, outlineUnit: 'art' }, 3)).toBe(false)
})

test('markers go on wrong colours only, not on pixels nobody painted yet', () => {
  const cell = { x: 0, y: 0, colour: '#D2D2D2' }

  expect(marked({ ...cell, painted: '#000000' })).toBe(true)
  expect(marked({ ...cell, painted: null })).toBe(false)
  expect(marked({ ...cell, painted: '#D2D2D2' })).toBe(false)
})

test('a press lands on the cell drawn under it, not the exact grid beneath', () => {
  // 3.3 CSS px cells from x = 10 at 1× draw column 1 from x = 13, though the grid puts it at 13.3.
  expect(snap(1, 10 + 3.3, 0, 3.3).x).toBe(13)
  expect(cellAt(1, 10, 3.3, 13)).toBe(1)
  expect(cellAt(1, 10, 3.3, 12.9)).toBe(0)
  // At 2× the edges fall on half pixels, and far out several cells share each pixel.
  for (const [ratio, size] of [
    [2, 2.7],
    [1, 0.19],
  ]) {
    for (let at = 0; at < 40; at += 0.25) {
      const cell = cellAt(ratio, 0.3, size, at)
      const left = (column: number) => snap(ratio, 0.3 + column * size, 0, size).x
      expect(at).toBeGreaterThanOrEqual(left(cell))
      expect(at).toBeLessThan(left(cell + 1))
    }
  }
})
