import { type PresenceRect, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { connectPresence, FakeWebSocket, SELF_SESSION } from './presence-socket.js'

/*
 * Other painters, Claims and Capture lobby share one presence socket. Each Features switch takes
 * away its own feature and leaves the other two working.
 */

const painter = { wplaceUserId: 42, displayName: 'Mia' }
const other = { wplaceUserId: 7, displayName: 'Other painter' }

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => painter,
  loadAccount: async () => undefined,
}))

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  localStorage.removeItem('caelestis.features')
  vi.clearAllTimers()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

const connect = async (options: Parameters<typeof connectPresence>[0] = {}) => {
  const connected = await connectPresence(options)
  dispose = connected.dispose
  const { setFeatureOn } = await import('../src/feature-switches.js')
  return { ...connected, setFeatureOn }
}

const rect = (x: number): PresenceRect => ({ x, y: 10, w: 4, h: 3 })

/** A saved claim at x 80. */
const saved = {
  id: 'saved',
  season: 1,
  surface: WORLD_TEMPLATE_SURFACE,
  templateId: null,
  claimant: other,
  document: {
    items: [{ id: 'a', op: 'add', shape: { kind: 'rectangle', x: 80, y: 10, w: 2, h: 2 } }],
  },
  rect: { x: 80, y: 10, w: 2, h: 2 },
  label: '',
  createdAt: 1,
}

/** What the map draws for a painter looking at x 0 with a quick claim at x 40, and `saved`. */
const crowdedMap = async () => {
  const { socket, setFeatureOn } = await connect()
  socket.receive({ type: 'regions', regions: [saved] })
  socket.receive({
    type: 'presence-delta',
    online: 2,
    upsert: [
      {
        sessionId: 'b'.repeat(16),
        painter: other,
        viewport: rect(0),
        draft: null,
        quickClaims: [rect(40)],
      },
    ],
    remove: [],
  })
  const { presenceScene } = await import('../src/presence-scene.js')
  const drawn = () => presenceScene().map((item) => item.kind)
  expect(drawn()).toEqual(['viewport', 'region', 'quick'])
  return { drawn, setFeatureOn }
}

it('takes saved and quick claims off the map when Claims is off, leaving other painters', async () => {
  const { drawn, setFeatureOn } = await crowdedMap()
  setFeatureOn('claims', false)
  expect(drawn()).toEqual(['viewport'])
})

it('keeps saved and quick claims on the map when only Other painters is off', async () => {
  const { drawn, setFeatureOn } = await crowdedMap()
  setFeatureOn('other-painters', false)
  expect(drawn()).toEqual(['region', 'quick'])
})

it('shares the draft with a capture lobby while Other painters is off, and only there', async () => {
  const { socket, presence, setFeatureOn } = await connect({ capture: 1 })
  setFeatureOn('other-painters', false)
  const viewport = rect(0)
  const draft = { rect: { x: 1, y: 10, w: 1, h: 1 }, pixels: 1 }
  presence.setPresenceViewport(viewport)
  presence.setPresenceDraft(draft)
  await vi.advanceTimersByTimeAsync(5_000)
  const updates = () =>
    socket.sent
      .map((data) => JSON.parse(data) as { type: string; viewport?: unknown; draft?: unknown })
      .filter(({ type }) => type === 'presence-update')
  // Outside a lobby the server still hears where this tab looks, for teammates' quick claims.
  expect(updates()).toContainEqual(expect.objectContaining({ viewport }))
  expect(updates()).not.toContainEqual(expect.objectContaining({ draft }))

  // In a lobby, teammates read the draft to start a free capture.
  socket.receive({
    type: 'capture-runs',
    runs: [
      {
        id: 'run',
        team: 0,
        opener: 0,
        coordinator: null,
        host: SELF_SESSION,
        painters: 2,
        guards: 0,
        distribution: 'even',
        startsAt: null,
        staggerMs: 500,
        cut: 0,
        members: [{ sessionId: SELF_SESSION, painter, drafted: 0 }],
        wall: null,
        guardZones: [],
      },
    ],
  })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(updates()).toContainEqual(expect.objectContaining({ draft }))
})
