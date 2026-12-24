import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { workersDevWebSocket } from './workers-dev-websocket.mjs'

const require = createRequire(new URL('../../apps/backend/package.json', import.meta.url))
const { WebSocketServer } = require('ws')

/**
 * Refuse upgrades with each of `refusals` in turn, then admit the rest. Like Cloudflare, it leaves
 * refused connections open; `hangups` settle as the client closes them.
 */
const listen = async (t, refusals) => {
  const http = createServer()
  const live = new WebSocketServer({ noServer: true })
  const seen = { upgrades: 0, hangups: [] }
  http.on('upgrade', (request, socket, head) => {
    const refusal = refusals[seen.upgrades++]
    if (!refusal) return live.handleUpgrade(request, socket, head, () => {})
    const [status, type, body] = refusal
    seen.hangups.push(once(socket.resume(), 'end'))
    t.after(() => socket.destroy())
    socket.write(
      `HTTP/1.1 ${status}\r\ncontent-type: ${type}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    )
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => {
    for (const client of live.clients) client.terminate()
    http.close()
  })
  return { seen, url: `ws://127.0.0.1:${http.address().port}/telemetry/live` }
}

test('redials until workers.dev routes the upgrade to the Worker', { timeout: 5000 }, async (t) => {
  // workers.dev answers an upgrade for a missing route with this text, not the HTML page.
  const missingRoute = ['404 Not Found', 'text/plain; charset=UTF-8', 'error code: 1042\n']
  const { seen, url } = await listen(t, [missingRoute, missingRoute])
  const socket = await workersDevWebSocket(url, ['caelestis.live.v2'], 0)
  assert.equal(socket.readyState, WebSocket.OPEN)
  assert.equal(seen.upgrades, 3)
  await Promise.all(seen.hangups)
})

test('fails on the first application refusal and reports its answer', {
  timeout: 5000,
}, async (t) => {
  for (const [status, body] of [
    ['401 Unauthorized', 'Credential revoked'],
    ['403 Forbidden', '{"error":"visibility scope mismatch"}'],
    ['404 Not Found', '{"error":"season is not served by this live endpoint"}'],
    ['500 Internal Server Error', 'Internal Server Error'],
  ]) {
    const { seen, url } = await listen(t, [[status, 'text/plain', body]])
    await assert.rejects(workersDevWebSocket(url, ['caelestis.live.v2'], 0), (error) => {
      assert.ok(error.message.endsWith(`${status.slice(0, 3)} ${body}`), error.message)
      return true
    })
    assert.equal(seen.upgrades, 1)
    await Promise.all(seen.hangups)
  }
})
