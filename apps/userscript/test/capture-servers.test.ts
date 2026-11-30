import {
  type CaptureRun,
  captureEndsAt,
  captureSlot,
  TERRITORY_EVENT,
  uuidV7,
} from '@caelestis/shared'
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
/** The beeps scheduled for each slot armed, in order, and whether each was silenced since. */
const audio = vi.hoisted(() => ({
  cues: [] as unknown[],
  armed: [] as { cues: { at: number; tone: string }[]; silenced: boolean }[],
}))
vi.mock('../src/capture-cues.js', () => ({
  primeCaptureAudio: () => {},
  scheduleCaptureCues: (cues: { at: number; tone: string }[]) => {
    audio.cues = cues
    const armed = { cues, silenced: false }
    audio.armed.push(armed)
    return () => {
      armed.silenced = true
    }
  },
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

const southServer = {
  url: SOUTH,
  info: {
    id: uuidV7(),
    name: 'South',
    auth: 'none' as const,
    presence: 1 as const,
    capture: 1 as const,
  },
  token: 'report-token',
  status: 'connected' as const,
  isAdmin: false,
  season: 1,
}

const teardown: (() => void)[] = []
afterEach(() => {
  audio.cues = []
  audio.armed = []
  for (const undo of teardown.splice(0).reverse()) undo()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

/**
 * Both servers connected; `southCanWrite` is what South's ready event says about writing. With
 * `realClock`, the tab's monotonic clock runs for real, so clock samples answered a real
 * millisecond apart read true; timers and the date stay fake.
 */
const load = async ({ southCanWrite = true, realClock = false } = {}) => {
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
  if (realClock) {
    vi.useRealTimers()
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
  }
  state.upsertServer(southServer)
  teardown.push(() => state.removeServer(SOUTH))
  await vi.advanceTimersByTimeAsync(0)
  const south = FakeWebSocket.instances[1]
  if (south === undefined) throw new Error('Expected a socket for South')
  south.open(southCanWrite, SOUTH_SESSION)
  vi.setSystemTime(TERRITORY_EVENT.startsAt + 3_600_000)
  const { installCaptureRuns } = await import('../src/capture-runs.js')
  installCaptureRuns()
  await vi.advanceTimersByTimeAsync(0)
  return { presence, state, north, south }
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
    // A lobby counting down on South is listed there to watch, after the one open to join.
    const counting = {
      ...lobbyOf('018f0000-0000-7000-8000-000000000003', {
        ...cyOnSouth,
        sessionId: 'j'.repeat(16),
      }),
      startsAt: TERRITORY_EVENT.startsAt,
    }
    await receive(south, [counting, southLobby])
    expect(card()?.model).toMatchObject({ phase: 'list', server: null })
    expect(
      card()?.model?.servers.map(({ id, name, canOpen, lobbies }) => ({
        id,
        name,
        canOpen,
        lobbies: lobbies.map(({ id, started }) => [id, started]),
      })),
    ).toEqual([
      { id: NORTH, name: 'Presence test', canOpen: true, lobbies: [[northLobby.id, false]] },
      {
        id: SOUTH,
        name: 'South',
        canOpen: true,
        lobbies: [
          [southLobby.id, false],
          [counting.id, true],
        ],
      },
    ])
  })

  it('names the servers while a connected one has nothing to show', async () => {
    const { north, south } = await load({ southCanWrite: false })
    await receive(north, [northLobby])
    await receive(south, [])
    // South has no lobby and this painter can't open one there, so only North is listed.
    expect(card()?.model?.servers.map(({ id }) => id)).toEqual([NORTH])
    expect(card()?.model?.named).toBe(true)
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

it("shows a server's current name, in the list and in its lobby", async () => {
  const { state, north, south } = await load()
  await receive(north, [])
  await receive(south, [southLobby])
  state.upsertServer({ ...southServer, info: { ...southServer.info, name: 'South event' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(card()?.model?.servers.map(({ name }) => name)).toEqual(['Presence test', 'South event'])
  const me = { sessionId: SOUTH_SESSION, painter, drafted: 0, joined: 1 }
  await receive(south, [lobbyOf(southLobby.id, cyOnSouth, [me])])
  expect(card()?.model).toMatchObject({ phase: 'gathering', server: 'South event' })
  // The rename kept South's socket.
  expect(FakeWebSocket.instances).toHaveLength(2)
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

describe('a countdown a reconnecting server hands back', () => {
  /** How long North is gone before it reconnects. */
  const AWAY_MS = 2_000

  /**
   * Bea's lobby on North counts down with this painter's place in it; North drops, and the painter
   * joins Cy's lobby on South meanwhile. North then comes back on a new session and hands the
   * place back, `slotIn` ms before this painter's slot on North's clock (negative: after it), with
   * the closing leg still ahead. This tab's clock runs `skewMs` ahead of North's. The lobby arrives
   * before any clock sample; `sync` then answers the tab's clock pings until it stops sending them.
   */
  const restore = async (slotIn: number, skewMs: number) => {
    const { north, south } = await load()
    const now = Math.round(performance.timeOrigin + performance.now()) - skewMs
    // Four painters two seconds apart, so this painter's slot comes well before the closing leg.
    const wall = Array.from({ length: 8 }, (_, x) => [10 + x, 10]).flat()
    const others = ['h', 'i'].map((id, index) => ({
      sessionId: id.repeat(16),
      painter: { wplaceUserId: 20 + index, displayName: `Painter ${index}` },
      drafted: 2,
      joined: 2 + index,
    }))
    const started = (sessionId: string, startsAt: number): CaptureRun => ({
      ...(lobbyOf(
        northLobby.id,
        beaOnNorth,
        [{ sessionId, painter, drafted: 2, joined: 1 }, ...others],
        wall,
      ) as CaptureRun),
      painters: 4,
      staggerMs: 2_000,
      startsAt,
    })
    const at0 = started(SELF_SESSION, 0)
    const startsAt = now + AWAY_MS + slotIn - (captureSlot(at0, 1) ?? 0)
    const run = started(SELF_SESSION, startsAt)
    expect(captureEndsAt(run)).toBeGreaterThan(now + AWAY_MS)
    await receive(north, [run])
    north.close()
    await vi.advanceTimersByTimeAsync(0)
    const me = { sessionId: SOUTH_SESSION, painter, drafted: 0, joined: 1 }
    await receive(south, [lobbyOf(southLobby.id, cyOnSouth, [me])])
    expect(card()?.model).toMatchObject({ phase: 'gathering', server: 'South' })

    await vi.advanceTimersByTimeAsync(AWAY_MS)
    const back = FakeWebSocket.instances[2]
    if (back === undefined) throw new Error('Expected North to reconnect')
    const session = 'g'.repeat(16)
    back.open(true, session)
    await receive(back, [started(session, startsAt)])
    const sync = async () => {
      let answered = 0
      for (let step = 0; step < 40; step++) {
        const pings = lobbyEvents(back).filter(
          (event): event is { type: 'clock'; sent: number } => event.type === 'clock',
        )
        for (const { sent } of pings.slice(answered))
          back.receive({ type: 'clock', sent, at: sent - skewMs })
        answered = pings.length
        await vi.advanceTimersByTimeAsync(100)
      }
    }
    return { south, back, sync }
  }

  /** This tab's clock against North's in the reconnect Pullfrog reproduced: six seconds ahead. */
  const TAB_AHEAD_MS = 6_000

  it("is armed while this painter's slot is ahead on its server's clock, leaving the lobby joined meanwhile", async () => {
    // Five seconds ahead on North's clock is a second behind on this tab's.
    const { south, back, sync } = await restore(5_000, TAB_AHEAD_MS)
    // Nothing is decided on this tab's clock: North's is synced first, and South is not left yet.
    expect(lobbyEvents(south).map(({ type }) => type)).not.toContain('capture-leave')
    await sync()
    expect(lobbyEvents(back).map(({ type }) => type)).toContain('clock')
    expect(card()?.model).toMatchObject({ phase: 'countdown', server: 'Presence test' })
    // The painter's slot on North is armed: its beeps are scheduled.
    expect(audio.cues).not.toEqual([])
    expect(lobbyEvents(south).map(({ type }) => type)).toContain('capture-leave')
    expect(lobbyEvents(back).map(({ type }) => type)).not.toContain('capture-leave')
  })

  it("leaves the lobby joined meanwhile be once this painter's slot has passed on its server's clock", async () => {
    // A second past on North's clock is five seconds ahead on a tab six seconds behind it.
    const { south, back, sync } = await restore(-1_000, -TAB_AHEAD_MS)
    expect(lobbyEvents(south).map(({ type }) => type)).not.toContain('capture-leave')
    await sync()
    expect(card()?.model).toMatchObject({ phase: 'gathering', server: 'South' })
    expect(lobbyEvents(south).map(({ type }) => type)).not.toContain('capture-leave')
    // In both lobbies, the tab publishes where it looks and drafts to the one it uses alone.
    const { setPresenceDraft, setPresenceViewport } = await import('../src/presence-client.js')
    const viewport = { x: 7, y: 7, w: 10, h: 10 }
    const draft = { rect: { x: 7, y: 7, w: 1, h: 1 }, pixels: 1 }
    setPresenceViewport(viewport)
    setPresenceDraft(draft)
    await vi.advanceTimersByTimeAsync(5_000)
    const updates = (socket: FakeWebSocket) =>
      socket.sent
        .map((data) => JSON.parse(data) as { type: string; viewport?: unknown; draft?: unknown })
        .filter(({ type }) => type === 'presence-update')
    expect(updates(south)).toContainEqual(expect.objectContaining({ viewport }))
    expect(updates(south)).toContainEqual(expect.objectContaining({ draft }))
    expect(
      updates(back)
        .filter((update) => 'viewport' in update)
        .at(-1)?.viewport,
    ).toBeNull()
    expect(updates(back)).not.toContainEqual(expect.objectContaining({ viewport }))
    expect(updates(back)).not.toContainEqual(expect.objectContaining({ draft }))
  })
})

describe('slots in countdowns on two servers', () => {
  /** When this painter's slot on South comes, on the tab's real clock, from when it is armed. */
  const SLOT_IN_MS = 1_500
  /** How soon after arming the opening cue plays: at once, as the countdown's Go has passed. */
  const CUE_OPENING_WINDOW_MS = 300

  /** The tab's monotonic clock, as `localClock` reads it. */
  const clock = () => performance.timeOrigin + performance.now()
  /** Wait for a fresh millisecond on the real clock, so a sample sent now has the quickest trip. */
  const freshMillisecond = () => {
    while (clock() % 1 > 0.1) {
      // Wait for the start of a millisecond.
    }
  }

  /**
   * Counting down on South, with this painter's slot a moment away on the tab's real clock: South's
   * clock syncs and the slot is armed. Without `southCounts`, South has no lobby.
   */
  const armedOnSouth = async ({ southCounts = true } = {}) => {
    const { north, south } = await load({ realClock: true })
    const now = Math.round(performance.timeOrigin + performance.now())
    const wall = [10, 10, 11, 10, 12, 10, 13, 10]
    /** A lobby counting down, with this painter in its second place and their slot at `slotAt`. */
    const startedOn = (
      lobby: typeof southLobby,
      host: typeof cyOnSouth,
      sessionId: string,
      slotAt: number,
    ): CaptureRun => {
      const run = lobbyOf(lobby.id, host, [{ sessionId, painter, drafted: 2, joined: 1 }], wall)
      const at0 = { ...(run as CaptureRun), startsAt: 0 }
      return { ...(run as CaptureRun), startsAt: slotAt - (captureSlot(at0, 1) ?? 0) }
    }
    /**
     * Answer the clock pings each socket sends for a moment, on a clock in step with this tab's,
     * every socket's in the same moment.
     */
    const answered = new Map<FakeWebSocket, number>()
    const sync = async (...sockets: FakeWebSocket[]) => {
      for (let step = 0; step < 5; step++) {
        // A ping carries its send time rounded to the millisecond, and the tab drops a sample whose
        // round trip reads below zero: each answer comes at least a real millisecond later.
        const later = performance.now() + 1
        while (performance.now() < later) {
          // Wait out the rounding on the real clock.
        }
        for (const socket of sockets) {
          const pings = lobbyEvents(socket).filter(
            (event): event is { type: 'clock'; sent: number } => event.type === 'clock',
          )
          for (const { sent } of pings.slice(answered.get(socket) ?? 0))
            socket.receive({ type: 'clock', sent, at: sent })
          answered.set(socket, pings.length)
        }
        await vi.advanceTimersByTimeAsync(100)
      }
    }
    /** South counts down, with this painter's slot `SLOT_IN_MS` away. */
    const startSouth = () =>
      receive(south, [startedOn(southLobby, cyOnSouth, SOUTH_SESSION, now + SLOT_IN_MS)])
    if (southCounts) {
      await startSouth()
      await sync(south)
    }
    /** North hands back this painter's place in a countdown of its own, their slot at `slotAt`. */
    const restoreNorth = (slotAt: number) =>
      receive(north, [startedOn(northLobby, beaOnNorth, SELF_SESSION, now + slotAt)])
    /** Past South's slot, and a second on. */
    const pastSlots = () => vi.advanceTimersByTimeAsync(SLOT_IN_MS + 1_000)
    /**
     * Each slot armed, in order: when its final tone sounds after `now`, to the nearest 100 ms, and
     * whether its beeps were silenced since.
     */
    const armed = () =>
      audio.armed.map(({ cues, silenced }) => ({
        slotIn: Math.round(((cues.find(({ tone }) => tone === 'go')?.at ?? 0) - now) / 100) * 100,
        silenced,
      }))
    return { north, south, now, sync, startSouth, restoreNorth, pastSlots, armed }
  }

  it('keeps the armed slot while the other server’s clock is still syncing', async () => {
    const { north, restoreNorth, pastSlots, armed } = await armedOnSouth()
    // North never answers its clock pings.
    await restoreNorth(20_000)
    await pastSlots()
    expect(armed()).toEqual([{ slotIn: SLOT_IN_MS, silenced: false }])
    expect(lobbyEvents(north).map(({ type }) => type)).toContain('clock')
  })

  it('beeps for the slot armed first alone, even when the other comes earlier', async () => {
    const { north, sync, restoreNorth, armed } = await armedOnSouth()
    // North's slot comes before South's, and its clock is confirmed: while South's is ahead, it
    // never arms, so one tab never counts down to two walls at once.
    await restoreNorth(SLOT_IN_MS / 2)
    await sync(north)
    expect(armed()).toEqual([{ slotIn: SLOT_IN_MS, silenced: false }])
  })

  it('counts down on the card to the slot it beeps for, when both clocks settle together', async () => {
    const { north, south, sync, startSouth, restoreNorth, armed } = await armedOnSouth({
      southCounts: false,
    })
    // South's countdown shows first; North hands back a slot a second earlier. Neither clock is
    // known until both settle in the same moment.
    await startSouth()
    await restoreNorth(SLOT_IN_MS - 1_000)
    await sync(south, north)
    expect(armed()).toEqual([{ slotIn: SLOT_IN_MS - 1_000, silenced: false }])
    expect(card()?.model).toMatchObject({ phase: 'countdown', server: 'Presence test' })
  })

  it('moves the beeps with a better clock sample that moves the slot, without a second opening', async () => {
    const { south, now, armed } = await armedOnSouth()
    /** The cues an arming scheduled within its first moments: the countdown's opening cue. */
    const openings = (index: number) =>
      audio.armed[index]?.cues.filter(({ at }) => at - now < CUE_OPENING_WINDOW_MS) ?? []
    expect(openings(0)).toHaveLength(1)
    // A round trip quicker than any before reads South's clock 800 ms behind: the slot comes
    // 800 ms later on this tab's clock, as the card shows.
    const SHIFT_MS = 800
    freshMillisecond()
    const sent = Math.floor(clock())
    south.receive({ type: 'clock', sent, at: sent - SHIFT_MS })
    await vi.advanceTimersByTimeAsync(200)
    expect(armed()).toEqual([
      { slotIn: SLOT_IN_MS, silenced: true },
      { slotIn: SLOT_IN_MS + SHIFT_MS, silenced: false },
    ])
    expect(openings(1)).toEqual([])
  })

  it('keeps the armed wall when a clock correction moves its slot behind another', async () => {
    const { north, south, sync, restoreNorth, armed } = await armedOnSouth()
    // North's slot comes half a second after South's, on a confirmed clock, and waits its turn.
    await restoreNorth(SLOT_IN_MS + 500)
    await sync(north)
    // A quicker round trip moves South's slot 800 ms later, past North's: South keeps the tab.
    const SHIFT_MS = 800
    freshMillisecond()
    const sent = Math.floor(clock())
    south.receive({ type: 'clock', sent, at: sent - SHIFT_MS })
    await vi.advanceTimersByTimeAsync(200)
    expect(armed()).toEqual([
      { slotIn: SLOT_IN_MS, silenced: true },
      { slotIn: SLOT_IN_MS + SHIFT_MS, silenced: false },
    ])
    expect(card()?.model).toMatchObject({ phase: 'countdown', server: 'South' })
  })

  it('silences a slot a clock correction puts in the past, and never arms it again', async () => {
    const { south, armed } = await armedOnSouth()
    // A quicker round trip reads South's clock two seconds ahead: the slot has already passed.
    freshMillisecond()
    const sent = Math.floor(clock())
    south.receive({ type: 'clock', sent, at: sent + 2_000 })
    await vi.advanceTimersByTimeAsync(SLOT_IN_MS + 1_000)
    expect(armed()).toEqual([{ slotIn: SLOT_IN_MS, silenced: true }])
  })

  it('arms the next slot still ahead once the armed one has passed', async () => {
    const { north, sync, restoreNorth, pastSlots, armed } = await armedOnSouth()
    // North's slot comes half a second after South's, on a confirmed clock.
    await restoreNorth(SLOT_IN_MS + 500)
    await sync(north)
    await pastSlots()
    expect(armed().map(({ slotIn }) => slotIn)).toEqual([SLOT_IN_MS, SLOT_IN_MS + 500])
  })

  it('never arms a slot again when a quicker clock sample puts it back in the future', async () => {
    const { south, pastSlots, armed } = await armedOnSouth()
    await pastSlots()
    expect(armed()).toHaveLength(1)
    // A round trip quicker than any before reads South's clock 800 ms behind: the slot that passed
    // looks ahead again.
    const SHIFT_MS = 800
    freshMillisecond()
    const sent = Math.floor(clock())
    south.receive({ type: 'clock', sent, at: sent - SHIFT_MS })
    await vi.advanceTimersByTimeAsync(SHIFT_MS + 1_000)
    expect(armed()).toHaveLength(1)
  })

  it('judges again a slot a slow first clock reply put behind, and arms it once', async () => {
    const { north, restoreNorth, armed } = await armedOnSouth({ southCounts: false })
    // North hands back a slot a second away. Its first clock reply is slow: the server's stamp
    // reads two seconds on, so the slot looks a second behind.
    await restoreNorth(1_000)
    await vi.advanceTimersByTimeAsync(300)
    const [ping] = lobbyEvents(north).filter(
      (event): event is { type: 'clock'; sent: number } => event.type === 'clock',
    )
    if (ping === undefined) throw new Error('Expected North to ask for its clock')
    const later = performance.now() + 1
    while (performance.now() < later) {
      // Answer a real millisecond on, so the round trip reads above zero.
    }
    north.receive({ type: 'clock', sent: ping.sent, at: ping.sent + 2_000 })
    await vi.advanceTimersByTimeAsync(300)
    expect(armed()).toEqual([])
    // A quicker round trip reads North's clock right: the slot is ahead again, and arms once.
    freshMillisecond()
    const sent = Math.floor(clock())
    north.receive({ type: 'clock', sent, at: sent })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(armed()).toEqual([{ slotIn: 1_000, silenced: false }])
  })

  it('arms nothing once the event is over, as the armed lobby goes at the boundary', async () => {
    const { north, south, sync, restoreNorth, armed } = await armedOnSouth()
    // North's slot comes after South's, on a confirmed clock: it waits its turn.
    await restoreNorth(SLOT_IN_MS + 500)
    await sync(north)
    // The event ends and South's lobby goes with it, before either slot.
    vi.setSystemTime(TERRITORY_EVENT.endsAt)
    await receive(south, [])
    await vi.advanceTimersByTimeAsync(SLOT_IN_MS + 1_000)
    expect(armed()).toEqual([{ slotIn: SLOT_IN_MS, silenced: true }])
  })
})

describe('presence while in a lobby', () => {
  /** The viewports a socket published, in order. */
  const viewports = (socket: FakeWebSocket) =>
    socket.sent
      .map((data) => JSON.parse(data) as { type: string; viewport?: unknown })
      .filter((event) => event.type === 'presence-update' && 'viewport' in event)
      .map(({ viewport }) => viewport)
  const at = (x: number) => ({ x, y: 0, w: 10, h: 10 })

  it("shares where this tab looks with its lobby's server alone, and with every server once out", async () => {
    const { presence, north, south } = await load()
    const look = async (x: number) => {
      presence.setPresenceViewport(at(x))
      await vi.advanceTimersByTimeAsync(5_000)
    }
    await look(1)
    expect(viewports(south).at(-1)).toEqual(at(1))
    // In a lobby on North: South loses the viewport and hears no later one.
    await receive(north, [
      lobbyOf(northLobby.id, beaOnNorth, [{ sessionId: SELF_SESSION, painter, drafted: 0 }]),
    ])
    await look(2)
    expect(viewports(north).at(-1)).toEqual(at(2))
    expect(viewports(south).at(-1)).toBeNull()
    expect(viewports(south)).not.toContainEqual(at(2))
    // Watching a lobby keeps it on North too.
    await receive(north, [{ ...northLobby, watching: [{ sessionId: SELF_SESSION, painter }] }])
    await look(3)
    expect(viewports(south)).not.toContainEqual(at(3))
    // Out of the lobby, South hears it again.
    await receive(north, [northLobby])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(viewports(south).at(-1)).toEqual(at(3))
  })
})
