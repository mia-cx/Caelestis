import * as m from '@caelestis/i18n/messages'
import { filterLiveProtocols } from '@caelestis/shared'
import { fetchBackend } from '#lib/server/backend.js'
import type { RequestHandler } from './$types'

const proxyRead: RequestHandler = async (event) => {
  const path = event.params.path
  if (path === undefined || path.length === 0) return new Response(null, { status: 404 })
  const headers = new Headers()
  const upgrade = event.request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  const posted = event.request.method === 'POST'
  for (const name of [
    'accept',
    'if-none-match',
    'range',
    ...(posted ? ['content-type'] : []),
    ...(upgrade ? ['upgrade', 'connection'] : []),
  ]) {
    const value = event.request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  // The deployment authenticates this read, so a browser-supplied credential protocol must not ride along.
  const protocols = filterLiveProtocols(event.request.headers.get('sec-websocket-protocol'))
  if (upgrade && protocols.length > 0) headers.set('sec-websocket-protocol', protocols)
  try {
    const response = await fetchBackend(event, `${path}${event.url.search}`, {
      method: event.request.method,
      headers,
      ...(posted ? { body: await event.request.arrayBuffer() } : {}),
    })
    if (upgrade) return response
    // The body below is whatever `fetch` handed back, which is already decoded, so the backend's
    // transfer headers no longer describe it. Under Node's fetch in `vite dev` a forwarded
    // `content-encoding: gzip` made every browser read fail with a decoding error; on Workers the
    // runtime re-encodes for the client either way.
    const proxied = new Headers(response.headers)
    proxied.delete('content-encoding')
    proxied.delete('content-length')
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: proxied,
    })
  } catch (error) {
    console.error('frontend backend proxy failed', error)
    return Response.json({ error: m.proxy_unavailable() }, { status: 502 })
  }
}

/** Reads whose query outgrows a URL, so they post it. Nothing else posts with the deployment's credential. */
const POSTED_READS = new Set(['telemetry/progress', 'v1/telemetry/progress'])

export const GET = proxyRead
export const HEAD = proxyRead
export const POST: RequestHandler = (event) =>
  POSTED_READS.has(event.params.path ?? '')
    ? proxyRead(event)
    : Promise.resolve(new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } }))
