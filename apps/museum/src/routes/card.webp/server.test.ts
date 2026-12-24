import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePermalink } from '../../lib/permalink.ts'
import { renderCard } from '../../lib/server/card.ts'
import type { CardView } from '../../lib/server/preview.ts'
import { metaTags, preview } from '../../lib/server/preview.ts'
import { GET } from './+server.ts'

const drawn = vi.hoisted(() => [] as CardView[])
vi.mock('../../lib/server/card.ts', () => ({
  renderCard: vi.fn(async (_chain: unknown, view: CardView) => {
    drawn.push(view)
    return { image: new Uint8Array([1]), cacheable: true }
  }),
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
  const tags = metaTags(
    preview(parsePermalink(page.searchParams), { start: LIVE.start_ms, end: LIVE.end_ms }),
    page,
  )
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

describe('a link to a span', () => {
  const start = Date.UTC(2026, 11, 10, 14, 30)

  it('redraws a preview cached before the first-capture correction', async () => {
    const t = Date.UTC(2026, 2, 16, 22)
    const old = new URL(`/card.webp?v=7&lat=-78&lng=-122&zoom=11&t=${t}`, SITE)
    await caches.default.put(old, new Response('stale'))
    const image = ogImage('lat=-78&lng=-122&zoom=11&t=2026-03-16T22:00Z')
    expect(await (await card(image)).bytes()).toEqual(new Uint8Array([1]))
  })

  it('retries the map on the same link after serving artwork during an outage', async () => {
    const url = ogImage('lat=49&lng=2&zoom=10&t=2026-12-11T00:09:09Z&span=1h')
    vi.mocked(renderCard).mockResolvedValueOnce({ image: new Uint8Array([0]), cacheable: false })
    const fallback = await card(url)
    expect(fallback.headers.get('cache-control')).toBe('no-store')
    expect(await fallback.bytes()).toEqual(new Uint8Array([0]))
    expect(await (await card(url)).bytes()).toEqual(new Uint8Array([1]))
  })

  it('keeps mapped and artwork-only previews separate through redirects and cache hits', async () => {
    const query = 'lat=49&lng=2&zoom=10&t=2026-12-11T00:09:09Z&span=1h'
    await card(ogImage(query))
    await card(`/card.webp?${query}&street=true`)
    const plain = ogImage(`${query}&street=false`)
    expect(plain).toContain('street=false')
    await card(plain)
    await card(`/card.webp?${query}&street=false`)
    expect(drawn.map((view) => view.street !== false)).toEqual([true, false])
    const pinned = await card('/card.webp?lat=49&lng=2&zoom=10&street=false')
    expect(pinned.headers.get('location')).toContain('street=false')
  })

  it('keeps day and night previews separate through redirects and cache hits', async () => {
    const query = 'lat=49&lng=2&zoom=10&t=2026-12-11T00:09:09Z&span=1h'
    await card(ogImage(query))
    await card(`/card.webp?${query}&theme=night`)
    const day = ogImage(`${query}&theme=day`)
    expect(day).toContain('theme=day')
    await card(day)
    await card(`/card.webp?${query}&theme=day`)
    expect(drawn.map((view) => view.theme === 'day')).toEqual([false, true])
    const pinned = await card('/card.webp?lat=49&lng=2&zoom=10&theme=day')
    expect(pinned.headers.get('location')).toContain('theme=day')
  })

  it.each([
    ['t and span', 'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&span=24h'],
    ['t and end', 'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&end=2026-12-11T14:30Z'],
  ])('given as %s, previews as an animation of it', async (_, query) => {
    const span = { start, end: start + 24 * HOUR, speed: 6 * HOUR }
    const image = ogImage(query)
    expect(image).toBe(
      `${SITE}/card.webp?lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&end=2026-12-11T14:30Z&v=8`,
    )
    const response = await card(image)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(drawn).toEqual([{ place: { lat: 48.8566, lng: 2.3522, zoom: 14 }, span }])
  })

  it("warms, on Copy link, the card its page's og:image names", async () => {
    // As the exporter copies it: `formatSpan` with a pace of its own.
    const query =
      'lat=48.8566&lng=2.3522&zoom=14&t=2026-12-10T14:30Z&end=2026-12-11T14:30Z&duration=8s'
    await card(`/card.webp?${query}`)
    const crawled = await card(ogImage(query))
    expect(crawled.headers.get('content-type')).toBe('image/webp')
    expect(drawn).toHaveLength(1)
  })
})
