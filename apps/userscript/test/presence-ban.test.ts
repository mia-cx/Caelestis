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

it("bans a painter listed in the drawer by that server's own session id", async () => {
  const { presence, socket, dispose: leave } = await connectPresence({ scope: 'admin' })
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
  const listed = presence.presenceView().peers.map(({ sessionId }) => sessionId)
  expect(listed.every(presence.canBanPainter)).toBe(true)

  for (const sessionId of listed) presence.banPainter(sessionId)
  await vi.advanceTimersByTimeAsync(1_000)
  const bans = socket.sent
    .map((data) => JSON.parse(data) as { type: string; sessionId?: string })
    .filter(({ type }) => type === 'presence-ban')
    .map(({ sessionId }) => sessionId)
  expect(bans.sort()).toEqual(['b'.repeat(16), 'c'.repeat(16)])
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
  const [peer] = presence.presenceView().peers
  expect(peer !== undefined && presence.canBanPainter(peer.sessionId)).toBe(false)
})
