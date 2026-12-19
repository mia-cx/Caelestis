import { env } from 'cloudflare:workers'
import type { Handle } from '@sveltejs/kit/hooks'
import { building } from '$app/env'
import { parsePermalink } from './lib/permalink.ts'
import { LIVE, timelapse } from './lib/server/archive.ts'
import { APP, hasView, metaTags, preview } from './lib/server/preview.ts'
import { CDN } from './lib/startup.ts'

/** How long the page waits for the archive's manifest to end a link's preview at its newest
 * moment, before leaving that to the card's own redirect. */
const MANIFEST_WAIT_MS = 1_000

// The player and live manifest download alongside the client code (src/lib/startup.ts).
const PLAYER_HEAD = `<title>${APP.title}</title>
    <meta name="description" content="${APP.description}" />
    <link rel="preconnect" href="${CDN}" crossorigin />
    <link rel="preload" href="${CDN}/manifest.json" as="fetch" crossorigin />
    <link rel="modulepreload" href="${__PLAYER__}/wpa_player.js" />
    <link rel="preload" href="${__PLAYER__}/wpa_player_bg.wasm" as="fetch" type="application/wasm" crossorigin />`

/**
 * Fills in the head for the browser-only player and embed. Server-rendered pages own theirs.
 *
 * Where wrangler.toml sets `ROBOTS` (staging), every response the Worker sends carries it as
 * `X-Robots-Tag`; static files get theirs from `_headers`.
 */
export const handle: Handle = async ({ event, resolve }) => {
  // The prerender crawler follows links from /about to the player without a query.
  const link =
    !building && event.route.id === '/' ? parsePermalink(event.url.searchParams) : undefined
  // Both boundaries determine what the card shows and whose snapshots it uses.
  const live =
    link && hasView(link)
      ? Promise.race([
          timelapse(LIVE),
          new Promise<undefined>((done) => setTimeout(done, MANIFEST_WAIT_MS)),
        ]).catch(() => undefined)
      : Promise.resolve(undefined)
  const response = await resolve(event, {
    transformPageChunk: async ({ html }) => {
      const shell = link || event.route.id === '/embed' ? PLAYER_HEAD : ''
      const meta = link ? metaTags(preview(link, await live), event.url) : ''
      return html.replace('%player-head%', () => shell + meta)
    },
  })
  // A prerendered page has no Worker env; it's a static file, which `_headers` covers.
  if (building || !env.ROBOTS) return response
  // A cached response's headers can't change; a copy's can.
  const tagged = new Response(response.body, response)
  tagged.headers.set('X-Robots-Tag', env.ROBOTS)
  return tagged
}
