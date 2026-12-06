import { MAX_PRESENCE_MESSAGES_PER_SECOND, PRESENCE_QUICK_CLAIMS_MIN_MS } from '@caelestis/shared'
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

const HOUR_MS = 3_600_000

it('keeps sending after the system clock steps backwards', async () => {
  const connected = await connectPresence({ capture: 1, canWrite: true })
  dispose = connected.dispose
  const { presence, state, socket } = connected
  const server = state.getState().servers[0]
  if (server === undefined) throw new Error('no server')
  // Fill this second's send budget, so the rest wait in the outbox.
  for (let sent = 0; sent < MAX_PRESENCE_MESSAGES_PER_SECOND * 2; sent++)
    presence.sendCapture(server, { type: 'capture-leave' })
  await vi.advanceTimersByTimeAsync(0)
  const leaves = () =>
    socket.sent.filter((data) => JSON.parse(data).type === 'capture-leave').length
  const before = leaves()
  expect(before).toBeLessThan(MAX_PRESENCE_MESSAGES_PER_SECOND * 2)
  // The wall clock jumps an hour back, as on a clock correction, and the budget's second passes.
  vi.setSystemTime(Date.now() - HOUR_MS)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(leaves()).toBeGreaterThan(before)
})

it('keeps sending quick-claim updates after the system clock steps backwards', async () => {
  const connected = await connectPresence({ canWrite: true })
  dispose = connected.dispose
  const { presence, socket } = connected
  const rect = (x: number) => ({ x, y: 10, w: 4, h: 3 })
  presence.setPresenceQuickClaims([rect(0)])
  await vi.advanceTimersByTimeAsync(0)
  // The wall clock jumps an hour back before the next change, which waits its minimum gap.
  vi.setSystemTime(Date.now() - HOUR_MS)
  presence.setPresenceQuickClaims([rect(0), rect(10)])
  await vi.advanceTimersByTimeAsync(PRESENCE_QUICK_CLAIMS_MIN_MS * 2)
  expect(socket.quickClaims()).toEqual([[rect(0)], [rect(0), rect(10)]])
})
