import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { decodeMarkers, MAX_KEYS, markMessage, pairMarkers, toImageBox } from './markers.mjs'

const keyed = (text) => {
  const { clean, marks } = decodeMarkers(text)
  return { clean, marks: marks.map(({ type, index, offset }) => `${type}:${index}@${offset}`) }
}

test('a marked message decodes to its own text and key, at every key the catalog can number', () => {
  for (const index of [0, 1, 2216, MAX_KEYS - 1])
    assert.deepEqual(keyed(`Hi ${markMessage(index, 'Clear')}!`), {
      clean: 'Hi Clear!',
      marks: [`open:${index}@3`, `close:${index}@8`],
    })
})

test('a message passed into another keeps its own span inside the outer one', () => {
  const text = markMessage(7, `Show the tile grid (${markMessage(3, 'G')})`)
  assert.deepEqual(keyed(text), {
    clean: 'Show the tile grid (G)',
    marks: ['open:7@0', 'open:3@20', 'close:3@21', 'close:7@22'],
  })
})

test('zero-width joiners outside a marker survive, so emoji sequences render unchanged', () => {
  const family = '👩\u200D👩\u200D👧'
  assert.deepEqual(keyed(markMessage(5, family)), {
    clean: family,
    marks: ['open:5@0', `close:5@${family.length}`],
  })
})

test('spans pair across text nodes, nest, and drop marks whose partner was cut away', () => {
  const marks = [
    { type: 'close', index: 9, node: 'orphan' },
    { type: 'open', index: 1, node: 'a' },
    { type: 'open', index: 2, node: 'a' },
    { type: 'close', index: 2, node: 'b' },
    { type: 'open', index: 4, node: 'b' },
    { type: 'close', index: 1, node: 'c' },
  ]
  assert.deepEqual(
    pairMarkers(marks).map(({ index, start, end }) => `${index}:${start.node}-${end.node}`),
    ['2:a-b', '1:a-c'],
  )
})

test('boxes move to the clip, scale to image pixels, and lose what falls outside it', () => {
  const clip = { x: 100, y: 50, width: 400, height: 300 }
  assert.deepEqual(toImageBox({ x: 110, y: 60, width: 80, height: 20 }, clip, 2), {
    x: 20,
    y: 20,
    width: 160,
    height: 40,
  })
  // Overhanging the clip's bottom-right corner keeps only the part inside.
  assert.deepEqual(toImageBox({ x: 480, y: 340, width: 50, height: 50 }, clip, 2), {
    x: 760,
    y: 580,
    width: 40,
    height: 20,
  })
  assert.equal(toImageBox({ x: 0, y: 0, width: 90, height: 40 }, clip, 2), null)
  // A screen-reader-only label is a pixel square: nothing to read.
  assert.equal(toImageBox({ x: 200, y: 200, width: 1, height: 1 }, clip, 2), null)
})

test('no catalog message holds a marker sigil, so markers never misread translated text', async () => {
  const dir = new URL('../../packages/i18n/messages/', import.meta.url)
  for (const file of await readdir(dir, { recursive: true })) {
    if (!file.endsWith('.json')) continue
    const text = await readFile(new URL(file, dir), 'utf8')
    assert.doesNotMatch(text, /[\u2063\u2064]/, file)
  }
})
