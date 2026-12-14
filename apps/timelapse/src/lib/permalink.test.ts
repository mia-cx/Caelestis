import { describe, expect, it } from 'vitest'
import { formatPermalink, parsePermalink } from './permalink.ts'

const NEWEST = Date.UTC(2026, 11, 12, 18, 0)
const HOUR_PER_SECOND = 3_600_000
const query = (text: string) => new URLSearchParams(text)

describe('permalinks', () => {
  it('read back the view and moment they were made from', () => {
    const shown = {
      lat: 52.53627,
      lng: 13.44727,
      zoom: 12.25,
      t: Date.UTC(2026, 11, 10, 14, 30),
      newest: NEWEST,
      speed: 86_400_000,
    }
    const text = formatPermalink(shown)
    expect(text).toBe('lat=52.53627&lng=13.44727&zoom=12.25&t=2026-12-10T14:30Z&speed=1d')
    expect(parsePermalink(query(text))).toEqual({
      place: { lat: 52.53627, lng: 13.44727, zoom: 12.25 },
      t: shown.t,
      speed: shown.speed,
    })
  })

  it('leave out the newest moment and the default speed', () => {
    const text = formatPermalink({
      lat: 1,
      lng: 2,
      zoom: 3,
      t: NEWEST,
      newest: NEWEST,
      speed: HOUR_PER_SECOND,
    })
    expect(text).toBe('lat=1&lng=2&zoom=3')
    expect(parsePermalink(query(text))).toEqual({ place: { lat: 1, lng: 2, zoom: 3 } })
  })

  it('name the moment to the nearest minute', () => {
    const t = Date.UTC(2026, 11, 10, 14, 30, 40)
    const text = formatPermalink({
      lat: 0,
      lng: 0,
      zoom: 2,
      t,
      newest: NEWEST,
      speed: HOUR_PER_SECOND,
    })
    expect(text).toContain('t=2026-12-10T14:31Z')
  })

  it.each([
    ['a place off the globe', 'lat=91&lng=2&zoom=3', {}],
    ['half a place', 'lat=52&zoom=3', {}],
    ['an empty coordinate', 'lat=&lng=2&zoom=3', {}],
    [
      'a place without a zoom opens as on Wplace',
      'lat=52&lng=13',
      { place: { lat: 52, lng: 13, zoom: 14.5 } },
    ],
    ['a time that is no moment', 't=2026-02-31T10:00Z', {}],
    ['a time in another shape', 't=yesterday', {}],
    ['a time with seconds', 't=2026-12-10T14:30:15Z', { t: Date.UTC(2026, 11, 10, 14, 30, 15) }],
    ['a speed slower than real time', 'speed=0.5s', {}],
    ['a speed past a year a second', 'speed=400d', {}],
    ['a speed without a unit', 'speed=2', {}],
  ])('ignore what they cannot read: %s', (_, text, expected) => {
    expect(parsePermalink(query(text))).toEqual(expected)
  })

  it.each([
    [90 * 60_000, '1.5h'],
    [45 * 60_000, '45m'],
    [30_000, '30s'],
    [3 * 86_400_000, '3d'],
  ])('carry any speed the player plays: %i ms/s as %s', (speed, name) => {
    const text = formatPermalink({ lat: 0, lng: 0, zoom: 2, t: NEWEST, newest: NEWEST, speed })
    expect(text).toContain(`speed=${name}`)
    expect(parsePermalink(query(text)).speed).toBe(speed)
  })
})
