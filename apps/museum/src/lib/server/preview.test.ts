import { describe, expect, it } from 'vitest'
import { parsePermalink } from '../permalink.ts'
import { cardKey, metaTags, preview, resolve, viewName } from './preview.ts'

/** The archive's newest moment: 2026-12-16 08:07:31.407 UTC. */
const END = Date.UTC(2026, 11, 16, 8, 7, 31, 407)
const LIVE = { start: Date.UTC(2026, 11, 10, 23, 29, 25, 957), end: END }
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
    const shown = preview(link('lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z'), LIVE)
    expect(shown.title).toBe('Berlin, Germany')
    expect(shown.description).toBe('Wplace on 10 Dec 2026 at 14:30 UTC.')
    expect(shown.image).toBe('/card.webp?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z&v=7')
    expect(shown.imageAlt).toBe(
      'The Wplace canvas around Berlin, Germany on 10 Dec 2026 at 14:30 UTC',
    )
  })

  it('pin a link without a moment to the newest minute published, so its card never changes', () => {
    const shown = preview(link('lat=52.53627&lng=13.44727&zoom=12'), LIVE)
    expect(shown.title).toBe('Berlin, Germany')
    expect(shown.description).toBe('Wplace on 16 Dec 2026 at 08:07 UTC.')
    expect(shown.image).toBe('/card.webp?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-16T08:07Z&v=7')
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

  it('share the static PNG for a bare link even without the archive manifest', () => {
    const page = new URL('https://archive.test/')
    const shown = preview(link(''), undefined)
    expect(shown.title).toBe('Wplace Museum · Interactive map')
    expect(shown.description).toContain('Wplace map')
    expect(preview(link(''), LIVE)).toEqual(shown)
    const tags = metaTags(shown, page)
    expect(tags).toContain('<meta property="og:image" content="https://archive.test/social.png" />')
    expect(tags).toContain('<meta property="og:image:type" content="image/png" />')
    expect(tags).toContain('<meta property="og:image:width" content="1200" />')
    expect(tags).toContain('<meta property="og:image:height" content="630" />')
    expect(tags).toContain(
      '<meta name="twitter:image" content="https://archive.test/social.png" />',
    )
  })

  it('show the pinned live replay in Discord and open the original span', () => {
    const page = new URL(
      'https://archive.test/?lat=52.5&lng=13.4&zoom=12&t=2026-12-16T08:00Z&span=1h&duration=5s',
    )
    const tags = metaTags(preview(link(page.search), LIVE), page)
    const json = tags.match(/<script id="discord:component-embed"[^>]*>(.*?)<\/script>/)?.[1]
    const image = tags.match(/property="og:image" content="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
    expect(image).toContain(
      '/card.webp?lat=52.5&lng=13.4&zoom=12&t=2026-12-16T08:00Z&end=2026-12-16T08:07:31Z',
    )
    expect(tags).toContain(
      '<meta name="twitter:image" content="https://archive.test/card.webp?lat=52.5&amp;lng=13.4&amp;zoom=12&amp;t=2026-12-16T08:07:31Z&amp;v=7" />',
    )
    expect(JSON.parse(json ?? '')).toMatchObject({
      component: {
        type: 17,
        components: [
          {
            type: 10,
            content: expect.stringMatching(
              /^## Wplace Museum · Timelapse archive\nBerlin, Germany .*08:07:31 UTC/,
            ),
          },
          { type: 12, items: [{ media: { url: image } }] },
          { type: 1, components: [{ type: 2, style: 5, url: page.href }] },
        ],
      },
    })
  })

  it('keeps X on the final live frame when a legacy replay crosses the boundary within a second', () => {
    const page = new URL('https://archive.test/?t=2026-12-10T23:29:25Z&span=0.999s')
    const tags = metaTags(preview(link(page.search), LIVE), page)
    const still = tags
      .match(/name="twitter:image" content="([^"]+)"/)?.[1]
      ?.replaceAll('&amp;', '&')
    expect(link(new URL(still ?? '').search).t).toBe(Date.UTC(2026, 11, 10, 23, 29, 25, 999))
  })

  it.each([
    ['t=2026-12-10T23:29:25Z&end=2026-12-11T00:15Z', true],
    ['t=2026-12-10T23:29:26Z&span=1h', false],
    ['t=2025-09-10T12:00Z&street=false', true],
    ['t=2026-12-11T00:15Z&compare=2025-08-10T05:00Z', true],
    ['', false],
  ])('credit only cards with historic frames below the Discord image for %s', (query, historic) => {
    const page = new URL(`https://archive.test/?${query}`)
    const tags = metaTags(preview(link(query), LIVE), page)
    const json = tags.match(/<script id="discord:component-embed"[^>]*>(.*?)<\/script>/)?.[1]
    const components = JSON.parse(json ?? '').component.components
    expect(components[1].type).toBe(12)
    if (historic)
      expect(components[2].content).toBe('-# Historic snapshots: Wplace Daily Archives by Hugi\\-R')
    else expect(components[2].type).toBe(1)
  })

  it('keep Open Graph and Twitter cards when a shared URL exceeds Discord’s button limit', () => {
    const page = new URL(`https://archive.test/?extra=${'x'.repeat(2048)}`)
    const tags = metaTags(preview(link(page.search), LIVE), page)
    expect(tags).not.toContain('discord:component-embed')
    expect(tags).toContain('property="og:image" content="https://archive.test/social.png"')
    expect(tags).toContain('name="twitter:image" content="https://archive.test/social.png"')
  })

  it('show the whole canvas for a link to a moment without a place', () => {
    const shown = preview(link('t=2026-12-10T14:30:15Z'), LIVE)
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
    const shown = preview({ span: { start, end: start + 24 * HOUR, speed: 6 * HOUR } }, LIVE)
    expect(shown.description).toBe('Wplace from 15 Dec 2026 08:00 to 16 Dec 2026 08:00 UTC.')
    expect(shown.image).toBe('/card.webp?t=2026-12-15T08:00Z&end=2026-12-16T08:00Z&v=7')
    const hours = preview({ span: { start, end: start + 6 * HOUR, speed: HOUR } }, LIVE)
    expect(hours.description).toBe('Wplace on 15 Dec 2026 from 08:00 to 14:00 UTC.')
    // A span past the newest moment says where its card ends.
    const past = preview({ span }, LIVE)
    expect(past.description).toBe('Wplace from 15 Dec 2026 08:00 to 16 Dec 2026 08:07:31 UTC.')
    // One starting after it is a still of the newest moment.
    const ahead = preview(link('t=2026-12-16T09:00Z&span=1h'), LIVE)
    expect(ahead.description).toBe('Wplace on 16 Dec 2026 at 08:07:31 UTC.')
    expect(ahead.image).toBe('/card.webp?t=2026-12-16T08:07:31Z&v=7')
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
    const tags = metaTags(preview(link(page.search), LIVE), page)
    expect(tags).toContain(
      '<meta property="og:image" content="https://archive.caelest.is/card.webp?lat=52.53627&amp;lng=13.44727&amp;zoom=12&amp;t=2026-12-10T14:30Z&amp;v=7" />',
    )
    expect(tags).toContain('<meta property="og:image:type" content="image/webp" />')
    expect(tags).toContain('<meta property="og:image:width" content="1920" />')
    expect(tags).toContain('<meta property="og:image:height" content="1128" />')
    page.searchParams.set('street', 'false')
    const plain = metaTags(preview(link(page.search), LIVE), page)
    expect(plain).toContain('<meta property="og:image:height" content="1128" />')
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image" />')
    expect(tags).toContain('<meta property="og:site_name" content="Wplace Museum" />')
    expect(tags).toContain('<meta property="og:title" content="Berlin, Germany" />')
    expect(tags).toContain(
      '<meta property="og:description" content="Wplace on 10 Dec 2026 at 14:30 UTC." />',
    )
  })
})
