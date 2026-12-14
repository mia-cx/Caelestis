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

const viewport = rect(0)
const draft = { rect: { x: 1, y: 10, w: 1, h: 1 }, pixels: 1 }

interface Held {
  viewport: unknown
  draft: unknown
  lookupOnly: boolean
  /** Whether a viewport or draft was ever held while peers could see it. */
  shown: boolean
}

/** What the server holds for this tab after every `presence-update` it sent, applied in order. */
const held = (sent: readonly string[]): Held => {
  const state: Held = { viewport: null, draft: null, lookupOnly: false, shown: false }
  for (const data of sent) {
    const event = JSON.parse(data) as { type: string } & Partial<Omit<Held, 'shown'>>
    if (event.type !== 'presence-update') continue
    if (event.lookupOnly !== undefined) state.lookupOnly = event.lookupOnly
    if (event.viewport !== undefined) state.viewport = event.viewport
    if (event.draft !== undefined) state.draft = event.draft
    if (!state.lookupOnly && (state.viewport !== null || state.draft !== null)) state.shown = true
  }
  return state
}

/** Connect with these switches, publish `viewport` and `draft`, and read what the server holds. */
const publish = async (
  options: Parameters<typeof connectPresence>[0],
  off: readonly ('other-painters' | 'claims')[],
  sharePresence = true,
) => {
  const { socket, presence, state, setFeatureOn } = await connect(options)
  for (const id of off) setFeatureOn(id, false)
  state.setState({ sharePresence })
  presence.setPresenceViewport(viewport)
  presence.setPresenceDraft(draft)
  await vi.advanceTimersByTimeAsync(5_000)
  return { socket, presence, setFeatureOn, held: () => held(socket.sent) }
}

const lookup = { presenceLookup: 1 } as const

it.each([
  {
    name: 'shows the viewport and draft with every switch on',
    off: [],
    expected: { viewport, draft, lookupOnly: false, shown: true },
  },
  {
    name: 'sends the viewport for quick claims, lookup-only, with Other painters off',
    off: ['other-painters'],
    expected: { viewport, draft: null, lookupOnly: true, shown: false },
  },
  {
    name: 'sends nothing with Other painters and Claims off, outside a lobby',
    off: ['other-painters', 'claims'],
    expected: { viewport: null, draft: null, lookupOnly: true, shown: false },
  },
] as const)('$name', async ({ off, expected }) => {
  const { held } = await publish(lookup, off)
  expect(held()).toEqual(expected)
})

it('sends nothing while Share where I am is off', async () => {
  const { held } = await publish(lookup, [], false)
  expect(held()).toEqual({ viewport: null, draft: null, lookupOnly: false, shown: false })
})

it('sends nothing lookup-only to a server that would show it to everyone', async () => {
  const { socket, held } = await publish({}, ['other-painters'])
  expect(held()).toEqual({ viewport: null, draft: null, lookupOnly: false, shown: false })
  expect(socket.sent.some((data) => 'lookupOnly' in JSON.parse(data))).toBe(false)
})

it('shows this tab again once Other painters is back on', async () => {
  const { setFeatureOn, held } = await publish(lookup, ['other-painters'])
  setFeatureOn('other-painters', true)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(held()).toMatchObject({ viewport, draft, lookupOnly: false })
})

it('sends the viewport and draft lookup-only to a capture lobby with Other painters off, and only there', async () => {
  const { socket, held } = await publish({ capture: 1, ...lookup }, ['other-painters'])
  // An event server relays no quick claims, so outside a lobby it hears nothing.
  expect(held()).toEqual({ viewport: null, draft: null, lookupOnly: true, shown: false })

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
  expect(held()).toEqual({ viewport, draft, lookupOnly: true, shown: false })
})
