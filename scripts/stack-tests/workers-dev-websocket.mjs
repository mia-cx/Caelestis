import { once } from 'node:events'
import { createRequire } from 'node:module'
import { WebSocketDisconnected } from './websocket-reconnect.mjs'
import { untilRouted } from './workers-dev-fetch.mjs'

// Node's own WebSocket hides the answer to a refused upgrade; `ws` hands it over.
const require = createRequire(new URL('../../apps/backend/package.json', import.meta.url))
const { WebSocket } = require('ws')

/** Resolve with the open socket, or with the HTTP response that refused the upgrade. */
const dial = async (url, protocols) => {
  const socket = new WebSocket(url, protocols, { handshakeTimeout: 15_000 })
  const refused = new Promise((resolve, reject) => {
    socket.on('unexpected-response', async (_request, response) => {
      // Cloudflare keeps a refused connection open, which would hold this process open too.
      const transport = response.socket
      try {
        const body = Buffer.concat(await response.toArray())
        const headers = { 'content-type': response.headers['content-type'] ?? '' }
        resolve(new Response(body, { status: response.statusCode, headers }))
      } catch (error) {
        reject(error)
      } finally {
        transport.destroy()
      }
    })
  })
  try {
    return await Promise.race([once(socket, 'open').then(() => socket), refused])
  } catch (error) {
    throw new WebSocketDisconnected(`WebSocket failed: ${url}`, { cause: error })
  }
}

/**
 * Open a WebSocket, redialling `retryMs` apart only when Cloudflare's router has not invoked the
 * Worker. Nothing is sent before the socket opens, so redialling cannot replay a message.
 */
export async function workersDevWebSocket(url, protocols, retryMs = 1000) {
  const answer = await untilRouted(() => dial(url, protocols), retryMs)
  if (!(answer instanceof Response)) return answer
  throw new Error(`WebSocket upgrade refused: ${url}: ${answer.status} ${await answer.text()}`)
}
