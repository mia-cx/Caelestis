import { waitUntil } from 'cloudflare:workers'
import { parsePermalink } from '../../lib/permalink.ts'
import { HISTORY, LIVE, type Timelapse, timelapse } from '../../lib/server/archive.ts'
import { renderCard } from '../../lib/server/card.ts'
import {
  band,
  cardKey,
  cardPath,
  earliest,
  type Link,
  linkView,
  resolve,
} from '../../lib/server/preview.ts'
import type { RequestHandler } from './$types'

/** The longest a card may take to fetch what it draws before the fallback stands in. */
const FETCH_TIMEOUT_MS = 20_000
/** A drawn card never changes: its view and moments are fixed and published. */
const FOREVER = 'public, max-age=31536000, immutable'
/** A link to the newest moment points at a newer card after the next upload. */
const PINNED = 'public, max-age=60'

/**
 * A link's preview card: `/card.webp?` and the link's own query, as a lossless WebP still of
 * its moment, or an animation looping its span. Moments before the live archive starts come
 * from its older history, as the app plays them. A link to the newest moment, or reaching past
 * it, redirects to the card of the newest moment published, which then never changes. A card
 * that can't be drawn is the fixed fallback card, and the reason is logged.
 *
 * `HEAD` draws and caches the card without sending it, to warm a link's preview before a
 * crawler asks (`warmPreview` in src/lib/preview.ts).
 */
export const GET: RequestHandler = async ({ url }) => {
  const link: Link = parsePermalink(url.searchParams)
  const cache = caches.default
  try {
    const asked = linkView(link)
    const hit = asked && (await cache.match(new URL(cardKey(asked), url)))
    if (hit) return hit
    const live = await timelapse(LIVE)
    const { view, pinned } = resolve(link, live.end)
    if (pinned) {
      return new Response(null, {
        status: 302,
        headers: { location: cardPath(view), 'cache-control': PINNED },
      })
    }
    const chain: [Timelapse] | [Timelapse, Timelapse] =
      earliest(view) < live.start ? [await timelapse(HISTORY), live] : [live]
    const image = await renderCard(
      chain,
      view,
      band(view, url.host),
      AbortSignal.timeout(FETCH_TIMEOUT_MS),
    )
    const response = new Response(image, {
      headers: { 'content-type': 'image/webp', 'cache-control': FOREVER },
    })
    waitUntil(cache.put(new URL(cardKey(view), url), response.clone()))
    return response
  } catch (error) {
    console.error(`card ${url.search}:`, error)
    return new Response(null, {
      status: 302,
      headers: { location: '/card-fallback.webp', 'cache-control': 'no-store' },
    })
  }
}
