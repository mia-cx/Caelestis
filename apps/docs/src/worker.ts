/**
 * Serves the static docs build under {@link BASE} on the product site. A page request that asks
 * for Markdown, or comes from a known AI agent, gets the page's Markdown copy instead: Svartz
 * writes `/docs/guide/` as `/docs/guide.md` and the home page as `/docs/index.md`. A page without
 * a copy falls back to its HTML. Any other host, such as the former docs.caelest.is, redirects to
 * the same page on {@link Env.SITE_ORIGIN}.
 */

interface Env {
  readonly ASSETS: { fetch(request: Request): Promise<Response> }
  /** The product site the docs live on, such as `https://caelest.is`. */
  readonly SITE_ORIGIN: string
  /** Set on staging, so search engines leave its copy of the production docs out. */
  readonly NOINDEX?: string
}

/** Where the docs live on the product site; vite.config.ts builds them for this path. */
const BASE = '/docs'

/**
 * Pages that moved, by their Markdown copy. Old URLs were shared with agents, and the store
 * listings link the privacy policy, which now lives with the product site's other policies. Each
 * entry also moves the page URL (`/docs/guide/` with `/docs/guide.md`), with an HTTP redirect so
 * Markdown clients can follow it; a page's `aliases` frontmatter only writes an HTML stub.
 */
const MOVED: Record<string, string> = {
  [`${BASE}/start-here/install-the-userscript.md`]: `${BASE}/start-here/install.md`,
  [`${BASE}/start-here/getting-started.md`]: `${BASE}/start-here/your-first-template.md`,
  [`${BASE}/start-here/connect-to-a-server.md`]: `${BASE}/start-here/join-your-groups-server.md`,
  [`${BASE}/use-caelestis.md`]: `${BASE}/paint.md`,
  [`${BASE}/use-caelestis/userscript.md`]: `${BASE}/paint/arrange-your-controls.md`,
  [`${BASE}/use-caelestis/wplace-panel.md`]: `${BASE}/paint/arrange-your-controls.md`,
  [`${BASE}/use-caelestis/template-studio.md`]: `${BASE}/paint/prepare-an-image.md`,
  [`${BASE}/use-caelestis/overlay-and-painting.md`]: `${BASE}/paint/make-the-overlay-readable.md`,
  [`${BASE}/use-caelestis/alliance-canvases.md`]: `${BASE}/paint/paint-an-alliance-canvas.md`,
  [`${BASE}/use-caelestis/templates.md`]: `${BASE}/your-templates/organise-your-library.md`,
  [`${BASE}/use-caelestis/progress-and-collaboration.md`]: `${BASE}/paint-with-a-group/follow-progress.md`,
  [`${BASE}/use-caelestis/dashboard.md`]: `${BASE}/watch/dashboard.md`,
  [`${BASE}/use-caelestis/settings-and-shortcuts.md`]: `${BASE}/reference/settings-and-shortcuts.md`,
  [`${BASE}/use-caelestis/troubleshooting.md`]: `${BASE}/reference/troubleshooting.md`,
  [`${BASE}/use-caelestis/territory-event-capture-lobbies.md`]: `${BASE}/past-events/territory-event-capture-lobbies.md`,
  [`${BASE}/run-a-server/self-hosting.md`]: `${BASE}/run-a-server/choose-a-deployment.md`,
  [`${BASE}/run-a-server/authentication-and-tokens.md`]: `${BASE}/lead-a-group/invite-painters.md`,
  [`${BASE}/run-a-server/deployment-and-upgrades.md`]: `${BASE}/run-a-server/update-safely.md`,
  [`${BASE}/run-a-server/storage-and-backups.md`]: `${BASE}/run-a-server/back-up-restore-and-move.md`,
  [`${BASE}/run-a-server/event-servers.md`]: `${BASE}/past-events/event-servers.md`,
  [`${BASE}/privacy`]: '/legal/privacy/',
  [`${BASE}/privacy/`]: '/legal/privacy/',
  [`${BASE}/privacy.md`]: '/legal/privacy/',
}

/** Crawlers and fetchers of AI assistants that read pages for a model, by user-agent token. */
const AGENT =
  /\b(?:ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|GPTBot|ChatGPT-User|OAI-SearchBot|PerplexityBot|Perplexity-User|Google-Extended|Gemini-Deep-Research|meta-externalagent|MistralAI-User|DuckAssistBot|cohere-ai|Amazonbot|Applebot-Extended|CCBot|Bytespider)\b/i

const wantsMarkdown = (request: Request): boolean =>
  /\btext\/markdown\b/i.test(request.headers.get('accept') ?? '') ||
  AGENT.test(request.headers.get('user-agent') ?? '')

/** The Markdown copy of a page path, or undefined for a file such as `/docs/llms.txt`. */
function markdownPath(pathname: string): string | undefined {
  if (pathname === BASE || pathname === `${BASE}/`) return `${BASE}/index.md`
  if (/\.[^/]+$/.test(pathname)) return undefined
  return `${pathname.replace(/\/$/, '')}.md`
}

/** Where a moved URL now lives: a Markdown copy to its new copy, a page to its new page. */
function movedTo(pathname: string): string | undefined {
  const exact = MOVED[pathname]
  if (exact !== undefined) return exact
  const markdown = markdownPath(pathname)
  const target = markdown === undefined ? undefined : MOVED[markdown]
  return target?.endsWith('.md') ? `${target.slice(0, -'.md'.length)}/` : target
}

/** A copy of the response with edited headers; asset responses have immutable ones. */
function withHeaders(response: Response, edit: (headers: Headers) => void): Response {
  const headers = new Headers(response.headers)
  edit(headers)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/** Both negotiation signals pick the response, so caches must key on them. */
const varied = (response: Response): Response =>
  withHeaders(response, (headers) => headers.append('vary', 'Accept, User-Agent'))

async function serve(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (url.origin !== env.SITE_ORIGIN) {
    return Response.redirect(`${env.SITE_ORIGIN}${BASE}${url.pathname}${url.search}`, 301)
  }
  const moved = movedTo(url.pathname)
  if (moved !== undefined) return Response.redirect(`${url.origin}${moved}${url.search}`, 301)
  const markdown = markdownPath(url.pathname)
  if (markdown === undefined || (request.method !== 'GET' && request.method !== 'HEAD')) {
    return env.ASSETS.fetch(request)
  }
  if (wantsMarkdown(request)) {
    const copy = await env.ASSETS.fetch(new Request(new URL(markdown, url), request))
    if (copy.ok) {
      const response = varied(copy)
      response.headers.set('content-type', 'text/markdown; charset=utf-8')
      return response
    }
  }
  return varied(await env.ASSETS.fetch(request))
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await serve(request, env)
    if (!env.NOINDEX) return response
    return withHeaders(response, (headers) => headers.set('x-robots-tag', 'noindex'))
  },
}
