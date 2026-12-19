import { env } from 'cloudflare:workers'
import { R2ObjectStorage } from '@caelestis/storage/r2'
import type { Handle } from '@sveltejs/kit/hooks'
import { DEV_TUNNEL_HOST, STORAGE_KEYS, THEMES } from '#lib/deployment.js'
import { MOVE_URL, receiveMove } from '#lib/server/dashboard-move.js'
import { inRequestLocale } from '#lib/server/locale.js'
import { dev } from '$app/env'

/** The Caelestis docs. A self-hosted dashboard forwards its `/docs` paths there. */
const DOCS_URL = 'https://caelest.is/docs'

/** Resolve host config once, so routes read `locals` alone on either host. */
export const handle: Handle = ({ event, resolve }) => {
  const { origin, pathname, search } = event.url
  if (
    origin === MOVE_URL.origin &&
    pathname === MOVE_URL.pathname &&
    event.request.method === 'POST'
  ) {
    return receiveMove(event.request)
  }
  if (pathname === '/docs' || pathname.startsWith('/docs/')) {
    const path = pathname.slice('/docs'.length) || '/'
    return Response.redirect(`${DOCS_URL}${path}${search}`, 308)
  }

  // The custom Node server attaches its config to the request. Workers expose bindings as `env`.
  const node = event.platform?.req.caelestis
  event.locals.backendEnvironment = node?.env ?? env
  event.locals.objectStorage =
    node?.objectStorage ??
    (env.SOCIAL_IMAGES === undefined ? undefined : new R2ObjectStorage(env.SOCIAL_IMAGES))
  // Preserve the public HTTPS origin when cloudflared forwards to Vite over HTTP.
  if (dev && event.url.hostname === DEV_TUNNEL_HOST) {
    event.url.protocol = 'https:'
  }
  // A meta tag, not a header: proxied API and WebSocket responses have immutable headers.
  const robotsContent = event.locals.backendEnvironment.ROBOTS
  const robots = robotsContent ? `<meta name="robots" content="${robotsContent}" />` : ''
  return inRequestLocale(event.request, async (locale) => {
    const response = await resolve(event, {
      transformPageChunk: ({ html }) =>
        html
          .replace('%caelestis.lang%', locale)
          .replace('%caelestis.theme-key%', STORAGE_KEYS.theme)
          .replace('%caelestis.theme-light%', THEMES.light)
          .replace('%caelestis.theme-dark%', THEMES.dark)
          .replace('%caelestis.robots%', robots),
    })
    // A page is rendered in the request's language, so a cache keys it on that header too.
    if (response.headers.get('content-type')?.includes('text/html'))
      response.headers.append('vary', 'Accept-Language')
    return response
  })
}
