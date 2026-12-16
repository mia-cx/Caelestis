import { describe, expect, it } from 'vitest'
import { archiveLink, parseView } from './link.js'

describe('parseView', () => {
  it('reads the place from a Wplace link', () => {
    expect(parseView('https://wplace.live/?lat=35.6812&lng=139.7671&zoom=13.5')).toEqual({
      lat: 35.6812,
      lng: 139.7671,
      zoom: 13.5,
    })
  })

  it('keeps the moment from a timelapse link', () => {
    expect(
      parseView(' https://archive.caelest.is/?lat=-23.55&lng=-46.63&t=2026-12-16T14:15Z '),
    ).toEqual({
      lat: -23.55,
      lng: -46.63,
      t: '2026-12-16T14:15Z',
    })
  })

  it('reads typed coordinates', () => {
    expect(parseView('48.8566, 2.3522')).toEqual({ lat: 48.8566, lng: 2.3522 })
  })

  it('refuses text that names no place', () => {
    expect(parseView('Tokyo')).toBeUndefined()
    expect(parseView('https://wplace.live/')).toBeUndefined()
    expect(parseView('95, 10')).toBeUndefined()
  })
})

describe('archiveLink', () => {
  it('round-trips a pasted view into the timelapse', () => {
    const view = parseView('https://wplace.live/?lat=35.6812&lng=139.7671&zoom=13.5')
    expect(view && archiveLink(view)).toBe(
      'https://archive.caelest.is/?lat=35.6812&lng=139.7671&zoom=13.5',
    )
  })

  it('names the span an embed loops', () => {
    expect(
      archiveLink(
        { lat: 35.67, lng: 139.79, t: '2026-12-16T14:00Z', span: '30m', duration: '15s' },
        'embed',
      ),
    ).toBe(
      'https://archive.caelest.is/embed?lat=35.67&lng=139.79&t=2026-12-16T14%3A00Z&span=30m&duration=15s',
    )
  })
})
