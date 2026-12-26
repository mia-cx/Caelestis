import { describe, expect, it } from 'vitest'
import { parseExportLink } from './export-link.ts'

const STILL =
  'lat=48.8583&lng=2.29447&zoom=14.82&t=2026-12-25T05%3A24%3A08Z&street=false&export=1&crop=1036921%2C704489%2C1037185%2C704622&format=png&level=0&scale=1&timestamp=false&theme=night&greyscale=false'
const GIF =
  'lat=48.8583&lng=2.29456&zoom=14.86&t=2025-08-09T22%3A00Z&end=2026-12-25T05%3A24%3A08Z&duration=10s&street=false&export=1&crop=1037013%2C704483%2C1037094%2C704628&format=gif&level=0&scale=1&timestamp=false&theme=night&greyscale=false&fps=30&flash=false&seconds=10&loops=true'
const MP4 =
  'lat=48.8583&lng=2.29447&zoom=14.82&t=2026-12-15T10%3A00Z&end=2026-12-15T12%3A00Z&speed=1h&export=1&crop=1036921%2C704489%2C1037185%2C704622&format=mp4&level=0&scale=2&timestamp=true&theme=day&street=false&greyscale=false&fps=30&flash=false&reverse=true&multiplier=3600&codec=avc&quality=high'

/** What `link` asks for with some of its keys set to other values, or left out as `null`. */
function read(link: string, changes: Record<string, string | null> = {}) {
  const query = new URLSearchParams(link)
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) query.delete(key)
    else query.set(key, value)
  }
  return parseExportLink(query)
}

describe('links that fill Download in', () => {
  it('read an image, a timelapse of a length, and a reversed one at a speed', () => {
    expect(read(STILL)).toEqual({
      rect: { x: [1_036_921, 1_037_185], y: [704_489, 704_622] },
      kind: 'still',
      format: 'png',
      at: Date.UTC(2026, 11, 25, 5, 24, 8),
      level: 0,
      scale: 1,
      timestamp: false,
      street: false,
      greyscale: false,
      theme: 'night',
    })
    expect(read(GIF)).toEqual({
      rect: { x: [1_037_013, 1_037_094], y: [704_483, 704_628] },
      kind: 'timelapse',
      format: 'gif',
      from: Date.UTC(2025, 7, 9, 22),
      to: Date.UTC(2026, 11, 25, 5, 24, 8),
      timing: 'seconds',
      seconds: 10,
      fps: 30,
      flash: false,
      loops: true,
      level: 0,
      scale: 1,
      timestamp: false,
      street: false,
      greyscale: false,
      theme: 'night',
    })
    expect(read(MP4)).toEqual({
      rect: { x: [1_036_921, 1_037_185], y: [704_489, 704_622] },
      kind: 'timelapse',
      format: 'mp4',
      from: Date.UTC(2026, 11, 15, 12),
      to: Date.UTC(2026, 11, 15, 10),
      timing: 'speed',
      speed: 3600,
      fps: 30,
      flash: false,
      codec: 'avc',
      quality: 'high',
      level: 0,
      scale: 2,
      timestamp: true,
      street: false,
      greyscale: false,
      theme: 'day',
    })
    expect(read(GIF, { format: 'awebp', tight: 'true' })).toMatchObject({ tight: true })
  })

  it.each([
    ['one pixel', '7,9,8,10', { x: [7, 8], y: [9, 10] }],
    ['the first pixel', '0,0,1,1', { x: [0, 1], y: [0, 1] }],
    [
      'the last pixel',
      '2047999,2047999,2048000,2048000',
      { x: [2_047_999, 2_048_000], y: [2_047_999, 2_048_000] },
    ],
    ['the whole canvas', '0,0,2048000,2048000', { x: [0, 2_048_000], y: [0, 2_048_000] }],
  ])('select exactly %s', (_, crop, rect) => {
    expect(read(STILL, { crop })?.rect).toEqual(rect)
  })

  it.each([
    ['no export key', STILL, { export: null }],
    ['a later version', STILL, { export: '2' }],
    ['no area', STILL, { crop: null }],
    ['an empty area', STILL, { crop: '5,5,5,9' }],
    ['an area backwards', STILL, { crop: '9,5,5,9' }],
    ['a negative area', STILL, { crop: '-1,0,5,5' }],
    ['an area past the canvas', STILL, { crop: '0,0,2048001,5' }],
    ['three edges', STILL, { crop: '0,0,5' }],
    ['a fraction of a pixel', STILL, { crop: '0,0,5.5,5' }],
    ['an unknown format', STILL, { format: 'bmp' }],
    ['a day that never was', STILL, { t: '2026-02-31T10:00Z' }],
    ['a time before 1970', STILL, { t: '1969-12-31T23:59Z' }],
    ['a negative level', STILL, { level: '-1' }],
    ['a level between two', STILL, { level: '0.5' }],
    ['no enlargement', STILL, { scale: '0' }],
    ['a switch neither on nor off', STILL, { timestamp: 'yes' }],
    ['no end', GIF, { end: null }],
    ['an end before its start', GIF, { end: '2025-08-01T00:00Z' }],
    ['both a length and a speed', GIF, { multiplier: '3600' }],
    ['neither a length nor a speed', GIF, { seconds: null }],
    ['too short a length', GIF, { seconds: '0.05' }],
    ['an endless length', GIF, { seconds: '1e999' }],
    ['a length in words', GIF, { seconds: 'Infinity' }],
    ['slower than real time', MP4, { multiplier: '0.5' }],
    ['no codec', MP4, { codec: null }],
  ])('are ordinary links with %s', (_, link, changes) => {
    expect(read(link, changes)).toBeUndefined()
  })

  it.each(['crop=1,1,2,2', 't=2026-12-25T05:24Z', 'format=png'])(
    'are ordinary links with %s twice',
    (again) => {
      expect(parseExportLink(new URLSearchParams(`${STILL}&${again}`))).toBeUndefined()
    },
  )
})
