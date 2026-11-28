import { TERRITORY_EVENT, uuidV7 } from '@caelestis/shared'
import type { CaptureRunIntent, CaptureRunModel } from '@caelestis/ui/elements'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectPresence, FakeWebSocket, SELF_SESSION } from './presence-socket.js'

/** A painter connected to two event servers: the first `connectPresence` makes, and South. */

const painter = { wplaceUserId: 42, displayName: 'Mia' }

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => painter,
  loadAccount: async () => undefined,
}))
vi.mock('../src/event-team.js', () => ({
  eventTeam: () => 0,
  readEventTeam: async () => 0,
  eventTeamUnjoined: () => false,
  installEventTeam: () => {},
}))
vi.mock('../src/capture-planning.js', () => ({ planProposals: async () => [] }))
vi.mock('../src/capture-cues.js', () => ({
  primeCaptureAudio: () => {},
  scheduleCaptureCues: () => () => {},
}))
// A map looking at the arena, so the capture card shows.
vi.mock('../src/map-handle.js', async (importOriginal) => {
  const { canvasPixelToLatLng, TERRITORY_ARENA, TILE_SIZE } = await import('@caelestis/shared')
  const left = TERRITORY_ARENA.tileX * TILE_SIZE
  const top = TERRITORY_ARENA.tileY * TILE_SIZE
  const map = {
    getCanvas: () => ({ clientWidth: 1_000, clientHeight: 1_000 }),
    unproject: ([x, y]: [number, number]) => canvasPixelToLatLng({ x: left + x, y: top + y }),
    getCenter: () => canvasPixelToLatLng({ x: left + 500, y: top + 500 }),
    triggerRepaint: () => {},
    on: () => {},
    off: () => {},
  }
  return {
    ...(await importOriginal<typeof import('../src/map-handle.js')>()),
    getMap: () => map,
    onMapAttached: () => () => {},
  }
})

const NORTH = 'https://presence.test'
const SOUTH = 'https://south.test'
/** This tab's session on South; North gives it `SELF_SESSION`. */
const SOUTH_SESSION = 'c'.repeat(16)

const teardown: (() => void)[] = []
afterEach(() => {
  for (const undo of teardown.splice(0).reverse()) undo()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

const load = async () => {
  ;(await import('../src/settings.js')).loadState()
  const {
    presence,
    state,
    socket: north,
    dispose,
  } = await connectPresence({
    capture: 1,
    scope: 'report',
    canWrite: true,
  })
  teardown.push(dispose)
  state.upsertServer({
    url: SOUTH,
    info: { id: uuidV7(), name: 'South', auth: 'none', presence: 1, capture: 1 },
    token: 'report-token',
    status: 'connected',
    isAdmin: false,
    season: 1,
  })
  teardown.push(() => state.removeServer(SOUTH))
  await vi.advanceTimersByTimeAsync(0)
  const south = FakeWebSocket.instances[1]
  if (south === undefined) throw new Error('Expected a socket for South')
  south.open(true, SOUTH_SESSION)
  vi.setSystemTime(TERRITORY_EVENT.startsAt + 3_600_000)
  const { installCaptureRuns } = await import('../src/capture-runs.js')
  installCaptureRuns()
  await vi.advanceTimersByTimeAsync(0)
  return { presence, north, south }
}

const card = () =>
  document.getElementById('caelestis-capture-run') as
    | (HTMLElement & { model?: CaptureRunModel })
    | null

const intent = async (detail: CaptureRunIntent) => {
  card()?.dispatchEvent(new CustomEvent('caelestis-capture-run-intent', { detail }))
  await vi.advanceTimersByTimeAsync(0)
}

const receive = async (socket: FakeWebSocket, runs: readonly object[]) => {
  socket.receive({ type: 'capture-runs', runs })
  await vi.advanceTimersByTimeAsync(0)
}

/** The capture and clock events a socket sent, by type. */
const lobbyEvents = (socket: FakeWebSocket) =>
  socket.sent
    .map((data) => JSON.parse(data) as { type: string })
    .filter(({ type }) => type.startsWith('capture-') || type === 'clock')

const bea = { wplaceUserId: 7, displayName: 'Bea' }
const cy = { wplaceUserId: 8, displayName: 'Cy' }

/** A lobby `host` opened, with `others` joined after them. */
const lobbyOf = (
  id: string,
  host: { readonly sessionId: string; readonly painter: typeof bea },
  others: readonly object[] = [],
  wall: readonly number[] | null = null,
) => ({
  id,
  team: 0,
  opener: host.painter.wplaceUserId,
  coordinator: host.painter.wplaceUserId,
  host: host.sessionId,
  painters: 2,
  guards: 0,
  distribution: 'even',
  startsAt: null,
  staggerMs: 500,
  cut: 0,
  members: [{ ...host, drafted: 0, joined: 0 }, ...others],
  wall,
  guardZones: [],
})
const beaOnNorth = { sessionId: 'b'.repeat(16), painter: bea }
const cyOnSouth = { sessionId: 'd'.repeat(16), painter: cy }
const northLobby = lobbyOf('018f0000-0000-7000-8000-000000000001', beaOnNorth)
const southLobby = lobbyOf('018f0000-0000-7000-8000-000000000002', cyOnSouth)

describe('outside a lobby', () => {
  it("lists each event server's lobbies under its name, with New lobby on each", async () => {
    const { north, south } = await load()
    await receive(north, [northLobby])
    await receive(south, [southLobby])
    expect(card()?.model).toMatchObject({ phase: 'list', server: null })
    expect(
      card()?.model?.servers.map(({ id, name, canOpen, lobbies }) => ({
        id,
        name,
        canOpen,
        lobbies: lobbies.map(({ name }) => name),
      })),
    ).toEqual([
      { id: NORTH, name: 'Presence test', canOpen: true, lobbies: ['Bea'] },
      { id: SOUTH, name: 'South', canOpen: true, lobbies: ['Cy'] },
    ])
  })

  it('opens a new lobby on the server chosen', async () => {
    const { north, south } = await load()
    await receive(north, [])
    await receive(south, [])
    await intent({ type: 'open', server: SOUTH })
    expect(lobbyEvents(south).map(({ type }) => type)).toEqual(['capture-new'])
    expect(lobbyEvents(north)).toEqual([])
  })
})

it("sends a lobby's drafted counts, Ready and events only to its server", async () => {
  const { north, south } = await load()
  await receive(north, [northLobby])
  await receive(south, [southLobby])
  await intent({ type: 'join', id: southLobby.id })
  // South seats this tab in Cy's lobby and the host locks in a wall: a leg each.
  const wall = [10, 10, 11, 10, 12, 10, 13, 10]
  const me = { sessionId: SOUTH_SESSION, painter, drafted: 0, joined: 1 }
  await receive(south, [lobbyOf(southLobby.id, cyOnSouth, [me], wall)])
  await vi.advanceTimersByTimeAsync(1_000)
  await intent({ type: 'set-ready', ready: true })
  await intent({ type: 'leave' })
  // The clock sync's pings fill this second's send budget; the leave goes in the next.
  await vi.advanceTimersByTimeAsync(1_000)

  expect(new Set(lobbyEvents(south).map(({ type }) => type))).toEqual(
    new Set(['capture-join', 'clock', 'capture-ready', 'capture-drafted', 'capture-leave']),
  )
  // North still hears this painter's team, and nothing about South's lobby.
  expect(lobbyEvents(north)).toEqual([])
})

it("shows a painter who is on both servers once, with the event servers' shared team", async () => {
  const { presence, north, south } = await load()
  const ada = {
    sessionId: 'e'.repeat(16),
    publisherId: uuidV7(),
    painter: { wplaceUserId: 9, displayName: 'Ada' },
    viewport: { x: 0, y: 0, w: 8, h: 8 },
    draft: null,
    team: 0,
  }
  north.receive({ type: 'presence-delta', online: 2, upsert: [ada], remove: [] })
  south.receive({
    type: 'presence-delta',
    online: 2,
    upsert: [{ ...ada, sessionId: 'f'.repeat(16) }],
    remove: [],
  })
  expect(presence.presenceView().peers.map(({ painter }) => painter.displayName)).toEqual(['Ada'])
})

it('keeps the lobby it shows and leaves another server that seats it again', async () => {
  const { north, south } = await load()
  await receive(north, [])
  const me = { sessionId: SOUTH_SESSION, painter, drafted: 0, joined: 1 }
  await receive(south, [lobbyOf(southLobby.id, cyOnSouth, [me])])
  expect(card()?.model).toMatchObject({ phase: 'gathering', server: 'South' })
  // North reconnects and hands back a place this browser held in Bea's lobby.
  const held = { sessionId: SELF_SESSION, painter, drafted: 0, joined: 1 }
  await receive(north, [lobbyOf(northLobby.id, beaOnNorth, [held])])
  await receive(north, [lobbyOf(northLobby.id, beaOnNorth, [held])])
  expect(card()?.model?.members.map(({ name }) => name)).toEqual(['Cy', 'Mia'])
  expect(lobbyEvents(north).map(({ type }) => type)).toEqual(['capture-leave'])
  expect(lobbyEvents(south).map(({ type }) => type)).not.toContain('capture-leave')
})
