import { env } from 'cloudflare:workers'
import type { Handle } from '@sveltejs/kit/hooks'
import { building } from '$app/environment'
import { parsePermalink } from './lib/permalink.ts'
import { LIVE, timelapse } from './lib/server/archive.ts'
import { linkView, metaTags, preview } from './lib/server/preview.ts'
import { CDN } from './lib/startup.ts'

/** How long the page waits for the archive's manifest to pin a link's preview to its newest
 * moment, before leaving that to the card's own redirect. */
const MANIFEST_WAIT_MS = 1_000

/**
 * Fills in app.html's placeholders: where its preloads point (`%player%`, the player's folder,
 * and `%cdn%`), and `%meta%`, the app page's link preview tags (src/lib/server/preview.ts).
 *
 * Where wrangler.toml sets `ROBOTS` (staging), every response the Worker sends carries it as
 * `X-Robots-Tag`; static files get theirs from `_headers`.
 */
export const handle: Handle = async ({ event, resolve }) => {
  // Only the app page has a link to preview; prerendered pages (/embed) have no query to read.
  const link = event.route.id === '/' ? parsePermalink(event.url.searchParams) : undefined
  // Only a link without its own moment needs the newest; fetched while the page renders.
  const end =
    link && !linkView(link)
      ? Promise.race([
          timelapse(LIVE).then((live) => live.end),
          new Promise<undefined>((done) => setTimeout(done, MANIFEST_WAIT_MS)),
        ]).catch(() => undefined)
      : Promise.resolve(undefined)
  const response = await resolve(event, {
    transformPageChunk: async ({ html }) => {
      const meta = link ? metaTags(preview(link, await end), event.url) : ''
      return html
        .replaceAll('%player%', __PLAYER__)
        .replaceAll('%cdn%', CDN)
        .replace('%meta%', meta)
    },
  })
  // A prerendered page has no Worker env; it's a static file, which `_headers` covers.
  if (building || !env.ROBOTS) return response
  // A cached response's headers can't change; a copy's can.
  const tagged = new Response(response.body, response)
  tagged.headers.set('X-Robots-Tag', env.ROBOTS)
  return tagged
}
