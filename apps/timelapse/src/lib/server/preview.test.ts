import { describe, expect, it } from 'vitest'
import { framingRect, type Rect, screenRect } from '../export.ts'
import { parsePermalink, viewQuery } from '../permalink.ts'
import { CARD_SIZE, cardKey, metaTags, preview, resolve, viewName } from './preview.ts'

/** The archive's newest moment: 2026-12-16 08:07:31.407 UTC. */
const END = Date.UTC(2026, 11, 16, 8, 7, 31, 407)
const HOUR = 3_600_000
const link = (query: string) => parsePermalink(new URLSearchParams(query))

describe('link previews', () => {
  it('name a view for its biggest place in view, its country further out, else its coordinates', () => {
    expect(viewName({ lat: 52.53627, lng: 13.44727, zoom: 12 })).toBe('Berlin, Germany')
    // A street in Paris, the city's own point 1 km out of view.
    expect(viewName({ lat: 48.8566, lng: 2.3522, zoom: 14 })).toBe('Paris, France')
    expect(viewName({ lat: 50.1, lng: 10.2, zoom: 6 })).toBe('Germany')
    expect(viewName({ lat: 50.1, lng: 10.2, zoom: 3 })).toBe('50.100° N, 10.200° E')
    // Mid-Atlantic: nothing in view.
    expect(viewName({ lat: -30, lng: -20, zoom: 12 })).toBe('30.000° S, 20.000° W')
  })

  it('show a link to a moment at that moment, the place in the title and the time below', () => {
    const shown = preview(link('lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z'), END)
    expect(shown.title).toBe('Berlin, Germany')
    expect(shown.description).toBe('Wplace on 10 Dec 2026 at 14:30 UTC.')
    expect(shown.image).toBe('/card.webp?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z&v=2')
    expect(shown.imageAlt).toBe(
      'The Wplace canvas around Berlin, Germany on 10 Dec 2026 at 14:30 UTC',
    )
  })

  it('pin a link without a moment to the newest minute published, so its card never changes', () => {
    const shown = preview(link('lat=52.53627&lng=13.44727&zoom=12'), END)
    expect(shown.title).toBe('Berlin, Germany')
    expect(shown.description).toBe('Wplace on 16 Dec 2026 at 08:07 UTC.')
    expect(shown.image).toBe('/card.webp?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-16T08:07Z&v=2')
    // Without the manifest, the card route pins it.
    expect(preview(link('lat=52.53627&lng=13.44727&zoom=12'), undefined).image).toBe(
      '/card.webp?lat=52.53627&lng=13.44727&zoom=12',
    )
  })

  it('keep a moment the link names to the second, ending one past the newest there', () => {
    const exact = resolve(link('t=2026-12-16T08:07:20Z'), END)
    expect(exact).toEqual({ view: { t: Date.UTC(2026, 11, 16, 8, 7, 20) }, pinned: false })
    const late = resolve(link('t=2026-12-16T08:07:50Z'), END)
    expect(late).toEqual({ view: { t: Date.UTC(2026, 11, 16, 8, 7, 31) }, pinned: true })
  })

  it('introduce the app for a bare link, over the whole canvas now', () => {
    const shown = preview(link(''), END)
    expect(shown.title).toBe('Wplace timelapse')
    expect(shown.description).toMatch(/^Replay the Wplace canvas/)
    expect(shown.image).toBe('/card.webp?t=2026-12-16T08:07Z&v=2')
    expect(shown.imageAlt).toBe('The whole Wplace canvas on 16 Dec 2026 at 08:07 UTC')
  })

  it('show the whole canvas for a link to a moment without a place', () => {
    const shown = preview(link('t=2026-12-10T14:30:15Z'), END)
    expect(shown.title).toBe('The whole canvas')
    expect(shown.description).toBe('Wplace on 10 Dec 2026 at 14:30:15 UTC.')
  })

  it('loop a span, ending one that reaches past the newest moment there', () => {
    const start = Date.UTC(2026, 11, 15, 8)
    const span = { start, end: start + 2 * 24 * HOUR, speed: 6 * HOUR }
    const { view, pinned } = resolve({ place: { lat: 1, lng: 2, zoom: 12 }, span }, END)
    expect(pinned).toBe(true)
    expect(view).toEqual({
      place: { lat: 1, lng: 2, zoom: 12 },
      span: { ...span, end: Date.UTC(2026, 11, 16, 8, 7, 31) },
    })
    const shown = preview({ span: { start, end: start + 24 * HOUR, speed: 6 * HOUR } }, END)
    expect(shown.description).toBe('Wplace from 15 Dec 2026 08:00 to 16 Dec 2026 08:00 UTC.')
    expect(shown.image).toBe('/card.webp?t=2026-12-15T08:00Z&span=1d&v=2')
    const hours = preview({ span: { start, end: start + 6 * HOUR, speed: HOUR } }, END)
    expect(hours.description).toBe('Wplace on 15 Dec 2026 from 08:00 to 14:00 UTC.')
    // A span past the newest moment says where its card ends.
    const past = preview({ span }, END)
    expect(past.description).toBe('Wplace from 15 Dec 2026 08:00 to 16 Dec 2026 08:07:31 UTC.')
    // One starting after it is a still of the newest moment.
    const ahead = preview(link('t=2026-12-16T09:00Z&span=1h'), END)
    expect(ahead.description).toBe('Wplace on 16 Dec 2026 at 08:07:31 UTC.')
    expect(ahead.image).toBe('/card.webp?t=2026-12-16T08:07:31Z&v=2')
  })

  it.each([
    ['wide', 4000, 1000],
    ['tall', 500, 2000],
  ])("show all of a %s selection on its link's card, filling it", (_, across, down) => {
    const rect: Rect = { x: [1_000_000, 1_000_000 + across], y: [600_000, 600_000 + down] }
    const map = { width: 1440, height: 800 }
    const place = framingRect(rect, map)
    const query = viewQuery({ ...place, fit: screenRect(place, rect, map) })
    const { place: carded } = resolve(link(`${query}&t=2026-12-10T14:30Z`), END).view
    const [width, height] = CARD_SIZE
    const shown = screenRect(carded ?? place, rect, { width, height })
    expect(carded).toBeDefined()
    // Inside the card, but for the centre written to about a metre...
    expect(Math.min(shown.left, shown.top)).toBeGreaterThan(-1)
    expect(shown.left + shown.width).toBeLessThan(width + 1)
    expect(shown.top + shown.height).toBeLessThan(height + 1)
    // ...and filling it along one side, but for the zoom written to a hundredth of a level.
    expect(Math.max(shown.width / width, shown.height / height)).toBeGreaterThan(0.99)
  })

  it('cache one card for every link to the same view and moment', () => {
    const a = resolve(link('lat=52.5&lng=13.4&zoom=12&t=2026-12-10T14:30Z&speed=1d'), END).view
    const b = resolve(link('zoom=12.00&lng=13.40&lat=52.50&t=2026-12-10T14:30:00Z'), END).view
    expect(cardKey(a)).toBe(cardKey(b))
    const c = resolve(link('lat=52.5&lng=13.4&zoom=12.01&t=2026-12-10T14:30Z'), END).view
    expect(cardKey(c)).not.toBe(cardKey(a))
  })

  it('write their tags for the page, its card a WebP at its full address', () => {
    const page = new URL(
      'https://archive.caelest.is/?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z',
    )
    const tags = metaTags(preview(link(page.search), END), page)
    expect(tags).toContain(
      '<meta property="og:image" content="https://archive.caelest.is/card.webp?lat=52.53627&amp;lng=13.44727&amp;zoom=12&amp;t=2026-12-10T14:30Z&amp;v=2" />',
    )
    expect(tags).toContain('<meta property="og:image:type" content="image/webp" />')
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image" />')
    expect(tags).toContain('<meta property="og:site_name" content="Caelestis" />')
    expect(tags).toContain('<meta property="og:title" content="Berlin, Germany" />')
    expect(tags).toContain(
      '<meta property="og:description" content="Wplace on 10 Dec 2026 at 14:30 UTC." />',
    )
  })
})
