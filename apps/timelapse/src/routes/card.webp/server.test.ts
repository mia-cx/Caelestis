import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePermalink } from '../../lib/permalink.ts'
import type { CardView } from '../../lib/server/preview.ts'
import { metaTags, preview } from '../../lib/server/preview.ts'
import { GET } from './+server.ts'

const drawn = vi.hoisted(() => [] as CardView[])
vi.mock('../../lib/server/card.ts', () => ({
  renderCard: async (_chain: unknown, view: CardView) => {
    drawn.push(view)
    return new Uint8Array([1])
  },
}))

const HOUR = 3_600_000
/** The live archive's first and newest moments. */
const LIVE = { start_ms: Date.UTC(2026, 10, 1), end_ms: Date.UTC(2026, 11, 16, 8, 7, 31) }
const SITE = 'https://archive.test'

/** The card the Worker answers `path` with. */
const card = (path: string) => GET({ url: new URL(path, SITE) } as Parameters<typeof GET>[0])

/** The `og:image` of the page at `query`. */
function ogImage(query: string): string {
  const page = new URL(`/?${query}`, SITE)
  const tags = metaTags(preview(parsePermalink(page.searchParams), LIVE.end_ms), page)
  const [, image] = /property="og:image" content="([^"]+)"/.exec(tags) ?? []
  return image.replaceAll('&amp;', '&')
}

beforeEach(() => {
  drawn.length = 0
  const cached = new Map<string, Response>()
  vi.stubGlobal('caches', {
    default: {
      match: async (key: URL) => cached.get(key.href)?.clone(),
      put: async (key: URL, response: Response) => void cached.set(key.href, response),
    },
  })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(LIVE)))
})
afterEach(() => vi.unstubAllGlobals())

describe('a link copied from a view of a known size', () => {
  it('previews all of that view, warmed and crawled as the same card', async () => {
    // A 2560 × 1342 map: its card zooms out until all of it fits 1200 × 630.
    const query = 'lat=-78.81055&lng=-122.01422&zoom=9.17&fit=2560x1342&t=2026-12-16T08:00Z'
    const place = { lat: -78.81055, lng: -122.01422, zoom: 8.07 }
    expect(ogImage(query)).toBe(
      `${SITE}/card.webp?lat=-78.81055&lng=-122.01422&zoom=8.07&t=2026-12-16T08:00Z&v=2`,
    )
    await card(`/card.webp?${query}`)
    await card(ogImage(query))
    expect(drawn).toEqual([{ place, t: Date.UTC(2026, 11, 16, 8) }])
  })
})

describe('a link to a span', () => {
  const start = Date.UTC(2026, 11, 10, 14, 30)

  it.each([
    ['t and span', 'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&span=24h'],
    ['t and end', 'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&end=2026-12-11T14:30Z'],
  ])('given as %s, previews as an animation of it', async (_, query) => {
    const span = { start, end: start + 24 * HOUR, speed: 6 * HOUR }
    const image = ogImage(query)
    expect(image).toBe(
      `${SITE}/card.webp?lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&span=1d&v=2`,
    )
    const response = await card(image)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(drawn).toEqual([{ place: { lat: 48.8566, lng: 2.3522, zoom: 14 }, span }])
  })

  it("warms, on Copy link, the card its page's og:image names", async () => {
    // As the exporter copies it: `formatSpan` with a pace of its own.
    const query = 'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&span=1d&duration=8s'
    await card(`/card.webp?${query}`)
    const crawled = await card(ogImage(query))
    expect(crawled.headers.get('content-type')).toBe('image/webp')
    expect(drawn).toHaveLength(1)
  })
})
