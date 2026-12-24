import { setTimeout as delay } from 'node:timers/promises'

/**
 * Whether Cloudflare's router answered because no Worker is routed at this edge. It serves an HTML
 * page to `fetch` and a bare error code to a WebSocket upgrade.
 */
const isMissingRoute = async (response) => {
  if (response.status !== 404) return false
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('text/html') && !type.includes('text/plain')) return false
  const body = await response.clone().text()
  return type.includes('text/html')
    ? body.includes('<title>Page not found</title>') &&
        body.includes('https://workers.cloudflare.com/favicon.ico')
    : body.trim() === 'error code: 1042'
}

/**
 * Repeat `send`, `retryMs` apart, while it resolves with the router's missing-route response.
 * A route can disappear at another edge after readiness succeeds. That exact answer means the
 * request never reached the application, so even a buffered POST is safe to replay.
 */
export async function untilRouted(send, retryMs, signal) {
  const attempts = 30
  for (let attempt = 0; ; attempt++) {
    const answer = await send()
    if (
      !(answer instanceof Response) ||
      attempt === attempts - 1 ||
      !(await isMissingRoute(answer))
    )
      return answer
    await answer.body?.cancel()
    if (attempt === 0) console.info('Waiting for workers.dev route propagation')
    await delay(retryMs, undefined, { signal })
  }
}

/** Replay buffered test requests, `retryMs` apart, only when Cloudflare's router has not invoked the Worker. */
export const workersDevFetch = (url, init, retryMs = 1000) =>
  untilRouted(() => fetch(url, init), retryMs, init?.signal)
