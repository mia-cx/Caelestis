import { expect, test } from 'vitest'
import { CELLS } from './artwork'
import { cellAt, marked, snap } from './render'

test('the demo canvas has wrong and unpainted pixels on the template', () => {
  const wrong = CELLS.filter((cell) => cell.painted !== null && cell.painted !== cell.colour)
  const unpainted = CELLS.filter((cell) => cell.painted === null)

  expect(wrong).toHaveLength(5)
  expect(unpainted).toHaveLength(7)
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
