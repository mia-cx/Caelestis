/**
 * Serves the product site's static build. Before any file, it sends `www.` to the bare host and
 * the dashboard's old top-level paths to the same path under `/frontend`, where the dashboard
 * lives now. Shared links such as `/artwork/<id>?x=1` keep working.
 */

interface Env {
  readonly ASSETS: { fetch(request: Request): Promise<Response> }
  /** Set on staging, so search engines leave its copy of the production site out. */
  readonly NOINDEX?: string
}

/** Where the dashboard lives on this host. */
const DASHBOARD_PATH = '/frontend'

/** The dashboard's routes from when it served the whole host. */
const DASHBOARD_ROUTES = new Set(['artwork', 'template', 'folder', 'social', 'admin', 'api'])

const WWW = 'www.'

function redirect(url: URL): Response | undefined {
  if (url.hostname.startsWith(WWW)) {
    const bare = new URL(url)
    bare.hostname = url.hostname.slice(WWW.length)
    return Response.redirect(bare.href, 301)
  }
  const [, first] = url.pathname.split('/')
  if (first !== undefined && DASHBOARD_ROUTES.has(first)) {
    return Response.redirect(`${url.origin}${DASHBOARD_PATH}${url.pathname}${url.search}`, 308)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = redirect(new URL(request.url)) ?? (await env.ASSETS.fetch(request))
    if (!env.NOINDEX) return response
    const headers = new Headers(response.headers)
    headers.set('x-robots-tag', 'noindex')
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  },
}
