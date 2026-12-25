import { env } from 'cloudflare:workers'
import type { Handle } from '@sveltejs/kit/hooks'
import { building } from '$app/env'
import { parsePermalink } from './lib/permalink.ts'
import { isAdmin } from './lib/server/access.ts'
import { LIVE, timelapse } from './lib/server/archive.ts'
import { ABOUT, APP, hasView, metaTags, preview } from './lib/server/preview.ts'
import { CDN, MUSEUM } from './lib/startup.ts'

/** How long the page waits for the archive's manifest to end a link's preview at its newest
 * moment, before leaving that to the card's own redirect. */
const MANIFEST_WAIT_MS = 1_000

// The player and live manifest download alongside the client code (src/lib/startup.ts).
const PRELOADS = `<link rel="preconnect" href="${CDN}" crossorigin />
    <link rel="preload" href="${CDN}/manifest.json" as="fetch" crossorigin />
    <link rel="modulepreload" href="${__PLAYER__}/wpa_player.js" />
    <link rel="preload" href="${__PLAYER__}/wpa_player_bg.wasm" as="fetch" type="application/wasm" crossorigin />`

// Search points at the public site even when a preview uses another host.
const HOME = 'https://wplace.museum/'
const site = { '@type': 'WebSite', name: MUSEUM, url: HOME }
const application = {
  '@type': 'WebApplication',
  name: MUSEUM,
  url: HOME,
  description: APP.description,
  applicationCategory: 'MultimediaApplication',
  isAccessibleForFree: true,
}

function pageHead(page: typeof APP, url: string, entity: object) {
  const data = JSON.stringify({ '@context': 'https://schema.org', ...entity }).replaceAll(
    '<',
    '\\u003c',
  )
  return `<title>${page.title}</title>
    <meta name="description" content="${page.description}" />
    <link rel="canonical" href="${url}" />
    <script type="application/ld+json">${data}</script>`
}

const MAP_HEAD =
  pageHead(APP, HOME, { ...site, mainEntity: application }) +
  PRELOADS +
  `
    <style>
      #map-intro { max-width: 34rem; padding: 1rem; font: 1rem/1.5 system-ui, sans-serif }
      #map-intro a { color: inherit }
      @media not (scripting: none) {
        #map-intro { position: fixed; top: 12px; left: 12px; z-index: 10; padding: 0 }
        #map-intro > :not(:focus) {
          position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%)
        }
        #map-intro a:focus {
          display: block; padding: 0.75rem; background: var(--surface, Canvas);
          color: var(--text, CanvasText); font: var(--size, 1rem) var(--font, system-ui)
        }
      }
    </style>`
const ABOUT_URL = `${HOME}about`
// The static introduction has no request host at build time.
const aboutShare = new URL('/about', import.meta.env.VITE_MUSEUM_ORIGIN || HOME)
const ABOUT_HEAD =
  pageHead(ABOUT, ABOUT_URL, {
    '@type': 'AboutPage',
    name: ABOUT.title,
    url: ABOUT_URL,
    description: ABOUT.description,
    about: application,
    isPartOf: site,
  }) + metaTags(ABOUT, aboutShare)

// The keyboard link to the introduction doubles as the fallback without JavaScript.
const MAP_INTRO = `<header id="map-intro">
      <h1>${MUSEUM}</h1>
      <p>${APP.description}</p>
      <noscript><p>The interactive map needs JavaScript.</p></noscript>
      <a href="/about" data-sveltekit-reload>About Wplace Museum</a>
    </header>`

/**
 * The player and embed load the map in the browser. The introduction is prerendered.
 *
 * Where wrangler.toml sets `ROBOTS` (staging), every response the Worker sends carries it as
 * `X-Robots-Tag`; static files get theirs from `_headers`.
 */
export const handle: Handle = async ({ event, resolve }) => {
  const admin = event.route.id?.startsWith('/admin')
  if (admin && !(await isAdmin(event.request))) return new Response('Not Found', { status: 404 })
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
      let head = ''
      if (link) {
        head = MAP_HEAD + metaTags(preview(link, await live), event.url)
      } else if (event.route.id === '/about') {
        head = ABOUT_HEAD
      } else if (event.route.id === '/embed') {
        head = `<title>Wplace timelapse · ${MUSEUM}</title>
          <meta name="description" content="Watch a replay of the Wplace map in ${MUSEUM}." />${PRELOADS}`
      } else if (admin) {
        head = `<title>Watches · ${MUSEUM}</title>${PRELOADS}`
      }
      return html.replace('%map-intro%', link ? MAP_INTRO : '').replace('%museum-head%', () => head)
    },
  })
  if (admin) {
    response.headers.set('cache-control', 'private, no-store')
    // No other site may put it in a frame and trick a click out of Mia.
    response.headers.set('content-security-policy', "frame-ancestors 'none'")
  }
  // A prerendered page has no Worker env; it's a static file, which `_headers` covers.
  if (building || !env.ROBOTS) return response
  // A cached response's headers can't change; a copy's can.
  const tagged = new Response(response.body, response)
  tagged.headers.set('X-Robots-Tag', env.ROBOTS)
  return tagged
}
