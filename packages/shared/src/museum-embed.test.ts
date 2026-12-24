import { describe, expect, it } from 'vitest'
import { MUSEUM_OVERLAY_LIMITS, readHostMessage } from './museum-embed.js'

const png = new Blob([new Uint8Array(8)])
const image = { x: 1_053_000, y: 666_000, png }

describe('messages from a host page', () => {
  it.each([
    ['a seek', { type: 'seek', time: 1_797_000_000_000 }],
    ["a drag's move", { type: 'scrub', phase: 'move', time: 1_797_000_000_000 }],
    ['a span up to the newest moment', { type: 'span', start: 1_797_000_000_000 }],
    ['an area across the antimeridian', { type: 'fit', x: [2_047_000, 2_049_000], y: [0, 500] }],
    ['an overlay', { type: 'overlay', images: [image] }],
    ['no overlay', { type: 'overlay', images: [] }],
  ])('takes %s', (_, message) => {
    expect(readHostMessage(message)).toMatchObject(message)
  })

  it('keeps only the fields the protocol names', () => {
    const message = {
      type: 'overlay',
      images: [{ ...image, url: 'https://example.com' }],
      src: 'x',
    }
    expect(readHostMessage(message)).toEqual({ type: 'overlay', images: [image] })
  })

  it.each([
    ['nothing', null],
    ['text', 'play'],
    ['an unknown type', { type: 'navigate', url: 'https://example.com' }],
    ['a time that is not a number', { type: 'seek', time: '1797000000000' }],
    ['a time that is NaN', { type: 'seek', time: Number.NaN }],
    ['a time past any date', { type: 'seek', time: 1e300 }],
    ["a drag's move to nowhere", { type: 'scrub', phase: 'move' }],
    ['a drag that ends at a wrong time', { type: 'scrub', phase: 'end', time: null }],
    ['a speed of zero', { type: 'speed', speed: 0 }],
    ['an endless speed', { type: 'speed', speed: Number.POSITIVE_INFINITY }],
    ['a span that ends before it starts', { type: 'span', start: 2, end: 1 }],
    ['a view off the globe', { type: 'view', lat: 91, lng: 0, zoom: 3 }],
    ['an empty area', { type: 'fit', x: [5, 5], y: [0, 5] }],
    ['an area wider than the canvas', { type: 'fit', x: [0, 2_048_001], y: [0, 5] }],
    ['an unknown theme', { type: 'theme', theme: 'url(x)' }],
    ['an opacity above 1', { type: 'overlay-opacity', opacity: 2 }],
    ['an image by its address', { type: 'overlay', images: [{ x: 0, y: 0, png: 'https://x.y' }] }],
    ['an image between pixels', { type: 'overlay', images: [{ x: 0.5, y: 0, png }] }],
    ['an image off the canvas', { type: 'overlay', images: [{ x: 2_048_000, y: 0, png }] }],
    // biome-ignore lint/suspicious/noSparseArray: a host can post one.
    ['a list with a hole', { type: 'overlay', images: [image, , image] }],
    [
      'too many images',
      { type: 'overlay', images: Array(MUSEUM_OVERLAY_LIMITS.images + 1).fill(image) },
    ],
  ])('refuses %s', (_, message) => {
    expect(readHostMessage(message)).toBeUndefined()
  })
})
