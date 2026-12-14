import { describe, expect, it } from 'vitest'
import { type Bounds, framing, parseSpot, spotAt, tileAt, wplaceLink } from './geo.ts'

describe('typed coordinates and map links', () => {
  it.each([
    ['48.8566, 2.3522', { lat: 48.8566, lng: 2.3522 }],
    ['48.8566 2.3522', { lat: 48.8566, lng: 2.3522 }],
    [' -33.8568,151.2153 ', { lat: -33.8568, lng: 151.2153 }],
    ['33.8568° S, 151.2153° E', { lat: -33.8568, lng: 151.2153 }],
    ['40.7128 N 74.0060 W', { lat: 40.7128, lng: -74.006 }],
    [
      'https://wplace.live/?lat=52.53627&lng=13.44727&zoom=12',
      { lat: 52.53627, lng: 13.44727, zoom: 12 },
    ],
    ['https://example.com/?lat=1&lng=2&zoom=3&t=2026-12-10T14:30Z', { lat: 1, lng: 2, zoom: 3 }],
    [
      'https://www.openstreetmap.org/#map=15/48.8566/2.3522',
      { lat: 48.8566, lng: 2.3522, zoom: 15 },
    ],
    [
      'https://www.openstreetmap.org/?mlat=48.85&mlon=2.35#map=17/48.85/2.35',
      { lat: 48.85, lng: 2.35, zoom: 17 },
    ],
    ['https://www.google.com/maps/@48.8584,2.2945,17z', { lat: 48.8584, lng: 2.2945, zoom: 17 }],
  ])('read %s', (text, spot) => {
    expect(parseSpot(text)).toEqual(spot)
  })

  it.each([
    ['a place name', 'Paris'],
    ['one number', '48.8566'],
    ['a latitude past the pole', '91, 2'],
    ['a longitude past the antimeridian', '10, 181'],
    ['a link without a place', 'https://wplace.live/'],
  ])('find nothing in %s', (_, text) => {
    expect(parseSpot(text)).toBeUndefined()
  })
})

describe('map positions', () => {
  // Tile 1100/671 (Berlin) and its centre, from docs/research/wplace-osm-alignment.md.
  const BERLIN = { lat: 52.53627, lng: 13.44727, zoom: 12 }

  it('find the Wplace tile under a place', () => {
    expect(tileAt(BERLIN.lat, BERLIN.lng)).toEqual({ x: 1100, y: 671 })
    expect(tileAt(48.8566, 2.3522)).toEqual({ x: 1037, y: 704 })
  })

  it('find the spot under the pointer', () => {
    // At zoom 12 a tile is 1024 CSS pixels wide: half a tile left and up is its corner.
    const corner = spotAt(BERLIN, -512, -512)
    expect(corner.lat).toBeCloseTo(52.5897, 4)
    expect(corner.lng).toBeCloseTo(13.35937, 4)
    expect(spotAt(BERLIN, 0, 0).lat).toBeCloseTo(BERLIN.lat, 4)
  })

  it('wrap past the antimeridian', () => {
    const east = spotAt({ lat: 0, lng: 179.9, zoom: 4 }, 100, 0)
    expect(east.lng).toBeLessThan(-170)
    expect(tileAt(0, 180)).toEqual({ x: 0, y: 1024 })
  })

  it('fit an area to the map', () => {
    const netherlands: Bounds = [3.4, 50.8, 7.2, 53.4]
    const view = framing(netherlands, 1000, 600)
    // The taller side fills the map but for its margin; the other fits inside it.
    expect(spotAt(view, 0, -250).lat).toBeCloseTo(53.4, 1)
    expect(spotAt(view, 0, 250).lat).toBeCloseTo(50.8, 1)
    expect(spotAt(view, -500, 0).lng).toBeLessThan(3.4)
    expect(spotAt(view, 500, 0).lng).toBeGreaterThan(7.2)

    expect(framing([177, -19, 182, -16], 1000, 600).lng).toBeCloseTo(179.5)
    expect(framing([7.4, 43.7, 7.4, 43.8], 1000, 600).zoom).toBe(8)
  })

  it('link into Wplace at a place', () => {
    expect(wplaceLink(BERLIN)).toBe('https://wplace.live/?lat=52.53627&lng=13.44727&zoom=12')
  })
})
