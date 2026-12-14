import type { RequestRoute } from '../src/page-requests.js'
import { onAcceptedPaint } from '../src/paint-requests.js'
import { onLevelChange } from '../src/wplace-level.js'
import { BACKEND_ORIGIN } from '../src/wplace-raster.js'

/**
 * Wplace's own `/me` reads and paints, delivered to the real response handlers. `routes` holds what
 * a test's mock of `observePageRequests` collected; the handlers must already be installed.
 */
export const wplaceTraffic = (routes: readonly RequestRoute[]) => {
  const observe = (path: string, init?: RequestInit) => {
    const url = new URL(`${BACKEND_ORIGIN}${path}`)
    const request = {
      raw: url.href,
      url,
      input: url.href,
      init,
      realm: window,
      isGet: () => init?.method === undefined,
      fetch,
    }
    return routes.flatMap((route) => route(request) ?? [])
  }
  /**
   * Wplace requests `/me`. The returned call delivers the server's `body` and resolves once the
   * account has taken it in.
   */
  const requestMe = () => {
    const seen = observe('/me')
    return (body: Record<string, unknown>) =>
      new Promise<void>((read) => {
        const stop = onLevelChange(() => {
          stop()
          read()
        })
        for (const each of seen) each.response?.(Response.json(body))
      })
  }
  return {
    requestMe,
    /** Wplace requests `/me` and it answers with `body` at once. */
    readMe: (body: Record<string, unknown>) => requestMe()(body),
    /**
     * Wplace sends a paint of `count` pixels. The returned call delivers the server's reply, which
     * accepts `painted` of them, and resolves once every accepted-paint listener has run.
     */
    paint: (count: number) => {
      const body = {
        season: 0,
        tiles: [
          {
            x: 0,
            y: 0,
            pixels: {
              x: Array.from({ length: count }, (_, i) => i),
              y: Array.from({ length: count }, () => 0),
              colors: Array.from({ length: count }, () => 1),
            },
          },
        ],
      }
      const seen = observe('/paint', { method: 'POST', body: JSON.stringify(body) })
      return (painted = count) =>
        new Promise<void>((accepted) => {
          const stop = onAcceptedPaint(() => {
            stop()
            accepted()
          })
          for (const each of seen) each.response?.(Response.json({ painted }))
        })
    },
  }
}
