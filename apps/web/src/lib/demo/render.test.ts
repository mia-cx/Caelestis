import { expect, test } from 'vitest'
import { CELLS } from './artwork'
import { marked } from './render'

test('the demo canvas has wrong and unpainted pixels on the template', () => {
  const wrong = CELLS.filter((cell) => cell.painted !== null && cell.painted !== cell.colour)
  const unpainted = CELLS.filter((cell) => cell.painted === null)

  expect(wrong).toHaveLength(5)
  expect(unpainted).toHaveLength(7)
})

test('markers follow the extension: wrong colours always, unpainted pixels only when asked', () => {
  const wrong = { x: 0, y: 0, colour: '#ED1C24', painted: '#EC1F80' }
  const unpainted = { x: 0, y: 0, colour: '#ED1C24', painted: null }
  const done = { x: 0, y: 0, colour: '#ED1C24', painted: '#ED1C24' }

  expect([marked(wrong, false), marked(unpainted, false), marked(done, false)]).toEqual([
    true,
    false,
    false,
  ])
  expect(marked(unpainted, true)).toBe(true)
})
