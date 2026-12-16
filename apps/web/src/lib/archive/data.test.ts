import { describe, expect, test } from 'vitest'
import { ARCHIVE_URL } from '#lib/site.js'
import { buildArchiveUrl, KYOTO_FRAMES, parseArchiveInput } from './data.js'

describe('parseArchiveInput', () => {
  test('parses decimal coordinates and hemisphere notation', () => {
    expect(parseArchiveInput('35.0116, 135.7681')).toEqual({ lat: 35.0116, lng: 135.7681 })
    expect(parseArchiveInput('48.8566° N 2.3522° W')).toEqual({ lat: 48.8566, lng: -2.3522 })
    expect(parseArchiveInput('33.8688S, 151.2093E')).toEqual({ lat: -33.8688, lng: 151.2093 })
  })

  test('parses Wplace, archive, OpenStreetMap, and Google Maps links', () => {
    expect(parseArchiveInput('https://wplace.live/?lat=48.8566&lng=2.3522&zoom=13.5')).toEqual({
      lat: 48.8566,
      lng: 2.3522,
      zoom: 13.5,
    })
    expect(parseArchiveInput('https://www.openstreetmap.org/#map=12/35.0116/135.7681')).toEqual({
      lat: 35.0116,
      lng: 135.7681,
      zoom: 12,
    })
    expect(parseArchiveInput('https://www.google.com/maps/@52.3676,4.9041,11z')).toEqual({
      lat: 52.3676,
      lng: 4.9041,
      zoom: 11,
    })
  })

  test('rejects out-of-range coordinates and unparseable text', () => {
    expect(parseArchiveInput('')).toBeUndefined()
    expect(parseArchiveInput('not a place')).toBeUndefined()
    expect(parseArchiveInput('95, 10')).toBeUndefined()
    expect(parseArchiveInput('10, 200')).toBeUndefined()
  })
})

describe('buildArchiveUrl', () => {
  test('targets production archive.caelest.is and formats spot, moment, span, and embed', () => {
    expect(buildArchiveUrl()).toBe(ARCHIVE_URL)
    expect(buildArchiveUrl({ lat: 35.0116, lng: 135.7681 })).toBe(
      'https://archive.caelest.is/?lat=35.0116&lng=135.7681&zoom=14.5',
    )
    expect(
      buildArchiveUrl(
        { lat: 35.0116, lng: 135.7681, zoom: 12 },
        { t: '2025-08-10T22:00Z', span: '24h', embed: true },
      ),
    ).toBe('https://archive.caelest.is/embed?lat=35.0116&lng=135.7681&zoom=12&t=2025-08-10T22:00Z&span=24h')
  })

  test('never references staging in frame paths or generated links', () => {
    for (const frame of KYOTO_FRAMES) {
      expect(frame.src.startsWith('/archive/frames/')).toBe(true)
      expect(frame.src).not.toContain('staging')
    }
  })
})
