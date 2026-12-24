import { describe, expect, it } from 'vitest'
import {
  formatComparison,
  formatPermalink,
  formatSpan,
  loopSpeed,
  parsePermalink,
} from './permalink.ts'

const NEWEST = Date.UTC(2026, 11, 12, 18, 0)
const HOUR_PER_SECOND = 3_600_000
const query = (text: string) => new URLSearchParams(text)

describe('permalinks', () => {
  it('keeps a later moment on the left of a comparison without turning it into a replay', () => {
    const place = { lat: 51.9, lng: 4.5, zoom: 12 }
    const text = formatComparison(place, NEWEST, NEWEST - 1234, { street: false })
    expect(parsePermalink(query(text))).toEqual({
      place,
      t: NEWEST - 1234,
      compare: NEWEST,
      street: false,
    })
    expect(parsePermalink(query(`${text}&span=1d`)).compare).toBeUndefined()
  })

  it('keeps the artwork-only choice, the day theme and the flashes in moment and replay links', () => {
    const shown = { lat: 1, lng: 2, zoom: 3, t: NEWEST, newest: NEWEST, speed: HOUR_PER_SECOND }
    const replay = { start: NEWEST - 60_000, end: NEWEST, speed: HOUR_PER_SECOND }
    const look = { street: false, theme: 'day', flash: true } as const
    for (const text of [formatPermalink(shown, look), formatSpan(shown, replay, look)]) {
      expect(parsePermalink(query(text))).toMatchObject(look)
    }
    expect(parsePermalink(query('street=true')).street).toBe(true)
    expect(parsePermalink(query('street=off&theme=blue&flash=maybe'))).toEqual({})
    // Night is how previews are drawn without the key.
    expect(formatPermalink(shown, { theme: 'night' })).toBe(formatPermalink(shown))
  })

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

  it('keep the displayed second when the address is copied or refreshed', () => {
    const t = Date.UTC(2026, 11, 10, 14, 30, 31)
    const text = formatPermalink({
      lat: 0,
      lng: 0,
      zoom: 2,
      t: t + 999.8,
      newest: NEWEST,
      speed: HOUR_PER_SECOND,
    })
    expect(parsePermalink(query(text)).t).toBe(t)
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

  const START = Date.UTC(2026, 11, 10, 12)
  const DAY = 24 * HOUR_PER_SECOND
  /** The default pace: six hours a second. */
  const SIX_HOURS = 6 * HOUR_PER_SECOND

  it.each([
    ['t and an end', 't=2026-12-10T12:00Z&end=2026-12-11T12:00Z', SIX_HOURS],
    ['t and a length', 't=2026-12-10T12:00Z&span=24h', SIX_HOURS],
    [
      't, an end and a length, where the end wins',
      't=2026-12-10T12:00Z&end=2026-12-11T12:00Z&span=3d',
      SIX_HOURS,
    ],
    ['a duration, which sets the pace', 't=2026-12-10T12:00Z&span=1d&duration=6s', DAY / 6],
    [
      'a speed, which wins over a duration',
      't=2026-12-10T12:00Z&span=1d&speed=2h&duration=6s',
      2 * HOUR_PER_SECOND,
    ],
  ])('name a span from t to an end or for a length: %s', (_, text, speed) => {
    expect(parsePermalink(query(text)).span).toEqual({ start: START, end: START + DAY, speed })
  })

  it.each([
    ['only t, which stays a moment', 't=2026-12-10T12:00Z'],
    ['only a length', 'span=3d'],
    ['an end and a length without t', 'end=2026-12-11T12:00Z&span=1d'],
    ['an end before t', 't=2026-12-10T12:00Z&end=2026-12-09T12:00Z'],
  ])('name no span with %s', (_, text) => {
    expect(parsePermalink(query(text)).span).toBeUndefined()
  })

  it.each([
    ['a day plays at six hours a second, in 4 s', DAY, SIX_HOURS],
    ['7.5 days, 30 s at six hours a second, still does', 7.5 * DAY, SIX_HOURS],
    ['30 days speeds up to fit in 30 s: a day a second', 30 * DAY, DAY],
    ['a thousand years stops at a year a second, the fastest', 1_000 * 365 * DAY, 365 * DAY],
  ])(
    'play a span without a pace at six hours a second, in 30 s at most: %s',
    (_, length, speed) => {
      expect(loopSpeed(length)).toBe(speed)
    },
  )

  it('play a span in its duration, within the speeds the player plays', () => {
    expect(loopSpeed(DAY, 6_000)).toBe(DAY / 6)
    expect(loopSpeed(10_000, 60_000)).toBe(1_000)
  })

  it.each([
    [
      'a day at the default pace',
      { start: START, end: START + DAY, speed: SIX_HOURS },
      't=2026-12-10T12:00Z&end=2026-12-11T12:00Z',
    ],
    [
      '30 days at the pace that fits it in 30 s',
      { start: START, end: START + 30 * DAY, speed: DAY },
      't=2026-12-10T12:00Z&end=2027-01-09T12:00Z',
    ],
    [
      '90 minutes',
      { start: START, end: START + 90 * 60_000, speed: SIX_HOURS },
      't=2026-12-10T12:00Z&end=2026-12-10T13:30Z',
    ],
    [
      'a day and a minute',
      { start: START, end: START + DAY + 60_000, speed: SIX_HOURS },
      't=2026-12-10T12:00Z&end=2026-12-11T12:01Z',
    ],
    [
      'a pace a duration names',
      { start: START, end: START + DAY, speed: DAY / 7 },
      't=2026-12-10T12:00Z&end=2026-12-11T12:00Z&duration=7s',
    ],
    [
      'a pace a speed names',
      { start: START, end: START + DAY, speed: 2 * HOUR_PER_SECOND },
      't=2026-12-10T12:00Z&end=2026-12-11T12:00Z&speed=2h',
    ],
  ])('write both UTC endpoints and round-trip the pace: %s', (_, span, text) => {
    expect(formatSpan(undefined, span)).toBe(text)
    expect(parsePermalink(query(text)).span).toEqual(span)
  })

  it('write the seconds of ends between minutes, keeping the duration', () => {
    const span = { start: START + 20_000, end: START + DAY + 40_000, speed: (DAY + 20_000) / 7 }
    expect(formatSpan(undefined, span)).toBe(
      't=2026-12-10T12:00:20Z&end=2026-12-11T12:00:40Z&duration=7s',
    )
  })

  it('keeps a legacy replay shorter than a second when rewriting its address', () => {
    const { span } = parsePermalink(query('t=2026-12-10T12:00Z&span=0.125s'))
    const written = span && formatSpan(undefined, span)
    expect(parsePermalink(query(written ?? '')).span).toEqual(span)
  })

  it('write back the view, span and pace a link opened with, as the address keeps them', () => {
    const opened = parsePermalink(
      query('lat=48.8566&lng=2.3522&zoom=13&t=2026-12-10T12:00Z&span=3d&duration=10s'),
    )
    const address = opened.span && formatSpan(opened.place, opened.span)
    const { place, span } = parsePermalink(query(address ?? ''))
    expect({ place, span }).toEqual({ place: opened.place, span: opened.span })
    expect(span).toEqual({
      start: Date.UTC(2026, 11, 10, 12),
      end: Date.UTC(2026, 11, 13, 12),
      speed: (3 * DAY) / 10,
    })
  })

  it.each([
    ['20 seconds, which minutes would collapse', 't=2026-12-10T12:00Z&span=20s'],
    [
      '90 seconds from a half minute, which minutes would stretch',
      't=2026-12-10T12:00:30Z&span=90s',
    ],
    ['a minute from 29 seconds past, which minutes would move', 't=2026-12-10T12:00:29Z&span=1m'],
  ])('write a span whose ends fall between minutes to the second: %s', (_, text) => {
    const { span } = parsePermalink(query(text))
    const written = span && formatSpan(undefined, span)
    expect(parsePermalink(query(written ?? '')).span).toEqual(span)
    expect(written).toContain('&end=')
  })

  it('name no span whose end lies past any date, keeping its moment', () => {
    const link = parsePermalink(query('t=2026-12-10T12:00Z&span=999999999999d'))
    expect(link).toEqual({ t: START })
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
