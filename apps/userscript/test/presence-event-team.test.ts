import { afterEach, expect, it, vi } from 'vitest'
import { connectPresence, FakeWebSocket } from './presence-socket.js'

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => ({ wplaceUserId: 42, displayName: 'Mia' }),
  loadAccount: async () => undefined,
}))
// Wplace's leaderboard puts this painter on team 0.
vi.mock('../src/event-team.js', () => ({
  eventTeam: () => 0,
  readEventTeam: async () => 0,
  installEventTeam: () => {},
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

const updates = (socket: FakeWebSocket) =>
  socket.sent.map((data) => JSON.parse(data)).filter((event) => event.type === 'presence-update')

it('tells an event server the team for Other painters with Capture lobby off, and that the lobby is off', async () => {
  const switches = await import('../src/feature-switches.js')
  switches.loadFeatureSwitches(new Map([['capture-lobby', true]]))
  switches.setFeatureOn('capture-lobby', false)
  const connected = await connectPresence({ capture: 1, scope: 'report' })
  dispose = connected.dispose
  const { startOtherPainters } = await import('../src/presence.js')
  const stop = startOtherPainters()
  await vi.advanceTimersByTimeAsync(0)
  // The server hears the lobby is off no later than the team, so it never seats this tab.
  const sent = updates(connected.socket)
  const off = sent.findIndex((update) => update.captureLobby === false)
  expect(off).toBeGreaterThanOrEqual(0)
  expect(sent.findIndex((update) => update.team === 0)).toBeGreaterThanOrEqual(off)
  // Switched on, the server hears it, so the tab may take a place again.
  switches.setFeatureOn('capture-lobby', true)
  await vi.advanceTimersByTimeAsync(0)
  expect(updates(connected.socket).at(-1)).toEqual({ type: 'presence-update', captureLobby: true })
  stop()
})
