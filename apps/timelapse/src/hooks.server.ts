import type { Handle } from '@sveltejs/kit/hooks'
import { parsePermalink } from './lib/permalink.ts'
import { LIVE, timelapse } from './lib/server/archive.ts'
import { type Link, linkView, metaTags, preview } from './lib/server/preview.ts'
import { CDN } from './lib/startup.ts'

/** How long the page waits for the archive's manifest to pin a link's preview to its newest
 * moment, before leaving that to the card's own redirect. */
const MANIFEST_WAIT_MS = 1_000

/**
 * Fills in app.html's placeholders: where its preloads point (`%player%`, the player's folder,
 * and `%cdn%`), and `%meta%`, the app page's link preview tags (src/lib/server/preview.ts).
 */
export const handle: Handle = ({ event, resolve }) => {
  const app = event.route.id === '/'
  const link: Link = parsePermalink(event.url.searchParams)
  // Only a link without its own moment needs the newest; fetched while the page renders.
  const end =
    app && !linkView(link)
      ? Promise.race([
          timelapse(LIVE).then((live) => live.end),
          new Promise<undefined>((done) => setTimeout(done, MANIFEST_WAIT_MS)),
        ]).catch(() => undefined)
      : Promise.resolve(undefined)
  return resolve(event, {
    transformPageChunk: async ({ html }) => {
      const meta = app ? metaTags(preview(link, await end), event.url) : ''
      return html
        .replaceAll('%player%', __PLAYER__)
        .replaceAll('%cdn%', CDN)
        .replace('%meta%', meta)
    },
  })
}
