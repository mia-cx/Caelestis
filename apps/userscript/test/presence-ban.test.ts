import { uuidV7 } from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { connectPresence, FakeWebSocket } from './presence-socket.js'

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => ({ wplaceUserId: 42, displayName: 'Mia' }),
  loadAccount: async () => undefined,
}))

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.clearAllTimers()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

it("bans a painter listed in the drawer by that server's own session id, from the event or the server", async () => {
  const {
    presence,
    socket,
    dispose: leave,
  } = await connectPresence({
    scope: 'admin',
    capture: 1,
    presenceServerBans: 1,
  })
  dispose = leave
  const rect = { x: 0, y: 0, w: 100, h: 100 }
  const painter = { wplaceUserId: 7, displayName: 'Spy' }
  socket.receive({
    type: 'presence-delta',
    online: 3,
    upsert: [
      { sessionId: 'b'.repeat(16), publisherId: uuidV7(), painter, viewport: rect, draft: null },
      { sessionId: 'c'.repeat(16), painter, viewport: rect, draft: null },
    ],
    remove: [],
  })
  // The drawer and the map list merged keys, not the server's own session ids.
  const listed = presence.presenceView().peers.map(({ sessionId }) => sessionId)
  expect(listed.map(presence.banScopes)).toEqual([
    ['event', 'server'],
    ['event', 'server'],
  ])

  const [first, second] = listed
  presence.banPainter(first!, 'event')
  presence.banPainter(second!, 'server')
  await vi.advanceTimersByTimeAsync(1_000)
  const bans = socket.sent
    .map((data) => JSON.parse(data) as { type: string; sessionId?: string; scope?: string })
    .filter(({ type }) => type === 'presence-ban')
    .map(({ sessionId, scope }) => `${scope} ${sessionId}`)
  expect(bans.sort()).toEqual([`event ${'b'.repeat(16)}`, `server ${'c'.repeat(16)}`])
})

it('offers only a server ban on a server that runs no event', async () => {
  const {
    presence,
    socket,
    dispose: leave,
  } = await connectPresence({
    scope: 'admin',
    presenceServerBans: 1,
  })
  dispose = leave
  socket.receive({
    type: 'presence-delta',
    online: 2,
    upsert: [
      {
        sessionId: 'b'.repeat(16),
        painter: { wplaceUserId: 7, displayName: 'Spy' },
        viewport: { x: 0, y: 0, w: 100, h: 100 },
        draft: null,
      },
    ],
    remove: [],
  })
  const [peer] = presence.presenceView().peers
  expect(presence.banScopes(peer!.sessionId)).toEqual(['server'])
})

it('offers only the event ban on an event server whose backend predates server bans', async () => {
  const { presence, socket, dispose: leave } = await connectPresence({ scope: 'admin', capture: 1 })
  dispose = leave
  socket.receive({
    type: 'presence-delta',
    online: 2,
    upsert: [
      {
        sessionId: 'b'.repeat(16),
        painter: { wplaceUserId: 7, displayName: 'Spy' },
        viewport: { x: 0, y: 0, w: 100, h: 100 },
        draft: null,
      },
    ],
    remove: [],
  })
  const [peer] = presence.presenceView().peers
  expect(presence.banScopes(peer!.sessionId)).toEqual(['event'])
})

it('offers no ban where this tab is not an administrator', async () => {
  const { presence, socket, dispose: leave } = await connectPresence({ scope: 'report' })
  dispose = leave
  socket.receive({
    type: 'presence-delta',
    online: 2,
    upsert: [
      {
        sessionId: 'b'.repeat(16),
        painter: { wplaceUserId: 7, displayName: 'Spy' },
        viewport: { x: 0, y: 0, w: 100, h: 100 },
        draft: null,
      },
    ],
    remove: [],
  })
  // The painter is on screen, so the refusal is the tab's role, not a missing peer.
  const [peer] = presence.presenceView().peers
  if (peer === undefined) throw new Error('Expected the painter on screen')
  expect(presence.canBanPainter(peer.sessionId)).toBe(false)
})
