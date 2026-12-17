import { waitUntil } from 'cloudflare:workers'
import { parsePermalink } from '../../lib/permalink.ts'
import { HISTORY, LIVE, type Timelapse, timelapse } from '../../lib/server/archive.ts'
import { renderCard } from '../../lib/server/card.ts'
import { cardKey, cardPath, earliest, linkView, resolve } from '../../lib/server/preview.ts'
import type { RequestHandler } from './$types'

/** A drawn card never changes: its view and moments are fixed and published. */
const FOREVER = 'public, max-age=31536000, immutable'
/** A link to the newest moment points at a newer card after the next upload. */
const PINNED = 'public, max-age=60'

/**
 * A link's preview card: `/card.webp?` and the link's own query, as a lossless WebP still of
 * its moment, or an animation looping its span. Moments before the live archive starts come
 * from its older history, as the app plays them. A link to the newest moment, or reaching past
 * it, redirects to the card of the newest moment published, which then never changes. A card
 * that can't be drawn is the fixed fallback card, the Caelestis moon, and the reason is logged.
 * The fallback is brand/logo/caelestis-16.png at 16× on the card's background:
 *
 *   ffmpeg -f lavfi -i color=0x141518:s=1920x1080 -i brand/logo/caelestis-16.png \
 *     -filter_complex '[1]scale=256:256:flags=neighbor[m];[0][m]overlay=(W-w)/2:(H-h)/2' \
 *     -frames:v 1 -c:v libwebp -lossless 1 apps/timelapse/static/card-fallback.webp
 *
 * `HEAD` draws and caches the card without sending it, to warm a link's preview before a
 * crawler asks (`warmPreview` in src/lib/preview.ts).
 */
export const GET: RequestHandler = async ({ url }) => {
  const link = parsePermalink(url.searchParams)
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
    const drawn = renderCard(chain, view).then(({ image, cacheable }) => {
      const response = new Response(image, {
        headers: {
          'content-type': 'image/webp',
          'cache-control': cacheable ? FOREVER : 'no-store',
        },
      })
      if (cacheable) {
        waitUntil(
          cache
            .put(new URL(cardKey(view), url), response.clone())
            .catch((error) => console.error(`card ${url.search} not cached:`, error)),
        )
      }
      return response
    })
    // Drawn and cached even when the crawler hangs up, which would cancel the request's
    // fetches. A failed draw is logged below.
    waitUntil(drawn.catch(() => {}))
    return await drawn
  } catch (error) {
    console.error(`card ${url.search}:`, error)
    return new Response(null, {
      status: 302,
      headers: { location: '/card-fallback.webp', 'cache-control': 'no-store' },
    })
  }
}
