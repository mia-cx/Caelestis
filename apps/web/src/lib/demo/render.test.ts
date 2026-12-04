import { expect, test } from 'vitest'
import { CELLS } from './artwork'
import { marked } from './render'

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
