import {
  millis,
  PRESENCE_TICK_MS,
  type PresencePeer,
  type PresenceServerEvent,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { expect, it, vi } from 'vitest'
import { coordinatorDatabase } from '../src/adapters/node/coordinator-database.js'
import { SqlCoordinatorStorage } from '../src/adapters/node/coordinator-storage.js'
import type { LiveSocket } from '../src/live/session.js'
import { IngestTimings } from '../src/metrics/ingest-timing.js'
import { snapshotCapacity } from '../src/node/capacity.js'
import { openMemoryDatabase } from '../src/node/memory-stores.js'
import { PresenceCoordinator, type PresenceHost } from '../src/presence/coordinator.js'
import type { PresenceConnection } from '../src/presence/port.js'

class Socket implements LiveSocket {
  readyState = 1
  readonly events: PresenceServerEvent[] = []
  constructor(private attachment: unknown) {}
  send(message: string | ArrayBuffer | ArrayBufferView) {
    if (typeof message === 'string' && message !== 'pong') this.events.push(JSON.parse(message))
  }
  close() {
    this.readyState = 3
  }
  serializeAttachment(attachment: unknown) {
    this.attachment = structuredClone(attachment)
  }
  deserializeAttachment() {
    return structuredClone(this.attachment)
  }
}

const session = (index: number, viewport: { x: number; y: number }, renewedAt: number) =>
  new Socket({
    sessionId: String(index).padStart(16, '0'),
    season: 0,
    surface: WORLD_TEMPLATE_SURFACE,
    painter: { wplaceUserId: index, displayName: `Painter ${index}` },
    tokenHash: String(index).padStart(64, '0'),
    clientHash: String(index).padStart(64, '0'),
    browserHash: String(index).padStart(64, '0'),
    credentialScope: 'report',
    anonymous: false,
    revocable: false,
    metricClient: 'frontend',
    metricClientVersion: 'development',
    viewport: { ...viewport, w: 800, h: 800 },
    draftRect: null,
    draftPixels: 0,
    lastSeenAt: Date.now(),
    renewedAt,
  })

/** The session id of `session(index)`. */
const sessionIdOf = (index: number) => String(index).padStart(16, '0')

/** Painter `painter` connecting from browser `browser` on a token of its own. */
const rejoin = (
  painter: number,
  browser: number,
  credentialScope: 'report' | 'admin' = 'report',
): PresenceConnection => ({
  season: 0,
  surface: WORLD_TEMPLATE_SURFACE,
  painter: { wplaceUserId: painter, displayName: `Painter ${painter}` },
  tokenHash: String(painter * 1_000 + browser).padStart(64, 'f'),
  clientHash: String(painter * 1_000 + browser).padStart(64, 'f'),
  browserHash: String(browser).padStart(64, '0'),
  credentialScope,
  anonymous: false,
  revocable: false,
  metricClient: 'userscript',
  metricClientVersion: 'development',
})

for (const renewing of ['observer', 'mover'] as const)
  it(`keeps a presence update that arrives while the ${renewing}'s claims renew`, async () => {
    const store = openMemoryDatabase()
    const database = coordinatorDatabase(store.connection)
    await SqlCoordinatorStorage.initialize(database)
    const observer = session(1, { x: 0, y: 0 }, Date.now())
    const mover = session(2, { x: 400, y: 400 }, Date.now())
    const sockets = [observer, mover]
    const host: PresenceHost<unknown> = {
      storage: new SqlCoordinatorStorage(database, 'presence'),
      getWebSockets: () => sockets,
      connect: () => {
        throw new Error('unused')
      },
      upgradeResponse: () => new Response(null),
      waitUntil: () => {},
    }
    const coordinator = new PresenceCoordinator(
      host,
      { season: 0, surface: WORLD_TEMPLATE_SURFACE },
      store.sql,
      new IngestTimings(),
      async () => {},
    )
    coordinator.stop()
    try {
      await coordinator.alarm()
      expect(observer.events.at(-1)).toMatchObject({
        type: 'presence-ready',
        peers: [{ sessionId: '0000000000000002' }],
      })

      // An hourly renewal is due; the mover leaves while it is in flight.
      const due = renewing === 'observer' ? observer : mover
      due.serializeAttachment({ ...(due.deserializeAttachment() as object), renewedAt: 0 })
      const away = { x: 100_000, y: 100_000, w: 800, h: 800 }
      const renew = store.sql.regions.renewRegions.bind(store.sql.regions)
      store.sql.regions.renewRegions = async (owners, now) => {
        coordinator.webSocketMessage(
          mover,
          JSON.stringify({ type: 'presence-update', viewport: away }),
        )
        await renew(owners, now)
      }
      await coordinator.alarm()
      expect(observer.events.at(-1)).toMatchObject({
        type: 'presence-delta',
        upsert: [],
        remove: ['0000000000000002'],
      })
      expect(mover.deserializeAttachment()).toMatchObject({ viewport: away })
      expect((due.deserializeAttachment() as { renewedAt: number }).renewedAt).toBeGreaterThan(0)
    } finally {
      await store.close()
    }
  })

/**
 * A room over `sockets`, with every credential it routes revocation to recorded in `routed`.
 * `timer` leaves the room's own tick timer running; otherwise each test ticks it by hand.
 * `hibernate` returns a fresh coordinator over the same sockets and storage, as a Durable Object
 * woken from hibernation gets.
 */
const openRoom = async (sockets: Socket[], { eventServer = false, timer = false } = {}) => {
  const store = openMemoryDatabase()
  const database = coordinatorDatabase(store.connection)
  await SqlCoordinatorStorage.initialize(database)
  const routed: string[] = []
  const host: PresenceHost<Socket> = {
    storage: new SqlCoordinatorStorage(database, 'presence'),
    getWebSockets: () => sockets,
    connect: (attachment) => {
      const socket = new Socket(attachment)
      sockets.push(socket)
      return { client: socket, server: socket }
    },
    upgradeResponse: () => new Response(null),
    waitUntil: () => {},
  }
  const hibernate = () => {
    const coordinator = new PresenceCoordinator(
      host,
      { season: 0, surface: WORLD_TEMPLATE_SURFACE },
      store.sql,
      new IngestTimings(),
      async (tokenHash) => {
        routed.push(tokenHash)
      },
      eventServer,
    )
    if (!timer) coordinator.stop()
    return coordinator
  }
  return { store, coordinator: hibernate(), routed, hibernate }
}

it('serves the room around a socket whose attachment an earlier deploy wrote', async () => {
  const observer = session(1, { x: 0, y: 0 }, Date.now())
  const { store, coordinator } = await openRoom([new Socket({ sessionId: 'legacy' }), observer])
  try {
    await coordinator.alarm()
    expect(observer.events.at(-1)).toMatchObject({ type: 'presence-ready', online: 1 })
  } finally {
    await store.close()
  }
})

it('sends the nearest peers of every team, ties by session ID, up to the peer cap', async () => {
  const placed = (index: number, x: number, y: number, team?: number) => {
    const socket = session(index, { x, y }, Date.now())
    socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), team })
    return socket
  }
  const observer = placed(1, 0, 0, 0)
  // Pairs of teammates at equal distances, listed against session-ID order, beyond the cap.
  const teammates = Array.from({ length: 35 }, (_, step) => [
    placed(200 + step, step * 16, 0, 0),
    placed(100 + step, 0, step * 16, 0),
  ]).flat()
  // As near as the nearest teammates, on another team or on none.
  const strangers = [placed(300, 0, 0, 1), placed(301, 0, 0)]
  const { store, coordinator } = await openRoom([observer, ...teammates, ...strangers], {
    eventServer: true,
  })
  const id = (index: number) => String(index).padStart(16, '0')
  try {
    await coordinator.alarm()
    const nearest = [
      id(100),
      id(200),
      id(300),
      id(301),
      ...Array.from({ length: 30 }, (_, step) => [id(101 + step), id(201 + step)]).flat(),
    ]
    const ready = observer.events.at(-1)
    expect(ready?.type).toBe('presence-ready')
    expect(ready?.type === 'presence-ready' && ready.peers.map((peer) => peer.sessionId)).toEqual(
      nearest,
    )

    // The farthest teammate moves next to the observer and displaces the 64th.
    coordinator.webSocketMessage(
      teammates.at(-1) as Socket,
      JSON.stringify({ type: 'presence-update', viewport: { x: 0, y: 0, w: 800, h: 800 } }),
    )
    await coordinator.alarm()
    expect(observer.events.at(-1)).toMatchObject({
      type: 'presence-delta',
      upsert: [{ sessionId: id(134) }],
      remove: [id(230)],
    })
  } finally {
    await store.close()
  }
})

it('delivers a busy room every tick interval however long each tick runs', async () => {
  const observer = session(1, { x: 0, y: 0 }, Date.now())
  const mover = session(2, { x: 400, y: 400 }, Date.now())
  const { store, coordinator } = await openRoom([observer, mover], { timer: true })
  vi.useFakeTimers()
  try {
    await coordinator.alarm()
    await vi.advanceTimersByTimeAsync(PRESENCE_TICK_MS)
    // Each delta's tick takes 145 ms, and the mover's next update lands as it finishes.
    const tickWorkMs = 145
    const delivered: number[] = []
    const send = observer.send.bind(observer)
    observer.send = (message) => {
      send(message)
      if (observer.events.at(-1)?.type !== 'presence-delta') return
      delivered.push(Date.now())
      vi.setSystemTime(Date.now() + tickWorkMs)
    }
    for (let step = 1; step <= 4; step++) {
      coordinator.webSocketMessage(
        mover,
        JSON.stringify({
          type: 'presence-update',
          viewport: { x: 400 + step * 8, y: 400, w: 800, h: 800 },
        }),
      )
      const count = delivered.length
      while (delivered.length === count) await vi.advanceTimersByTimeAsync(5)
    }
    const gaps = delivered.slice(1).map((at, index) => at - (delivered[index] ?? 0))
    expect(gaps).toEqual([PRESENCE_TICK_MS, PRESENCE_TICK_MS, PRESENCE_TICK_MS])
  } finally {
    coordinator.stop()
    vi.useRealTimers()
    await store.close()
  }
})

it('reports the capacity metric from the sessions room admission counts', async () => {
  const open = session(1, { x: 0, y: 0 }, Date.now())
  const closed = session(2, { x: 0, y: 0 }, Date.now())
  closed.serializeAttachment({ ...(closed.deserializeAttachment() as object), closed: true })
  const closing = session(3, { x: 0, y: 0 }, Date.now())
  closing.readyState = 2
  const legacy = new Socket({ sessionId: 'legacy' })
  const { store, coordinator } = await openRoom([open, closed, closing, legacy])
  try {
    const snapshot = snapshotCapacity([
      { kind: 'presence', key: '0', occupants: coordinator.occupants(), pendingWork: 0 },
    ])
    expect(snapshot.presenceSlots).toBe(await coordinator.online())
    expect(snapshot).toMatchObject({ presenceSlots: 1, users: 1 })
  } finally {
    await store.close()
  }
})

it('routes revocation only to a room that admitted the credential', async () => {
  const client = '9'.repeat(64)
  const full = Array.from({ length: 4 }, (_, index) => {
    const socket = session(index + 1, { x: 0, y: 0 }, Date.now())
    socket.serializeAttachment({
      ...(socket.deserializeAttachment() as object),
      clientHash: client,
    })
    return socket
  })
  const { store, coordinator, routed } = await openRoom(full)
  const tokenHash = 'a'.repeat(64)
  await store.sql.insertAccessToken({
    tokenHash,
    label: 'reporter',
    scope: 'report',
    createdWithToken: tokenHash,
    createdAt: millis(Date.now()),
  })
  const connection = {
    season: 0,
    surface: WORLD_TEMPLATE_SURFACE,
    painter: { wplaceUserId: 7, displayName: 'Painter 7' },
    tokenHash,
    browserHash: 'c'.repeat(64),
    credentialScope: 'report',
    anonymous: false,
    revocable: true,
    metricClient: 'frontend',
    metricClientVersion: 'development',
  } as const
  try {
    expect((await coordinator.connect({ ...connection, clientHash: client })).status).toBe(503)
    expect(routed).toEqual([])
    expect((await coordinator.connect({ ...connection, clientHash: 'b'.repeat(64) })).ok).toBe(true)
    expect(routed).toEqual([tokenHash])
  } finally {
    await store.close()
  }
})

/** The peers a socket was last told it sees, from its ready and every delta since. */
const sees = (socket: Socket) => {
  const seen = new Set<string>()
  for (const event of socket.events) {
    if (event.type === 'presence-ready') for (const peer of event.peers) seen.add(peer.sessionId)
    if (event.type !== 'presence-delta') continue
    for (const peer of event.upsert) seen.add(peer.sessionId)
    for (const removed of event.remove) seen.delete(removed)
  }
  return [...seen].sort()
}

/** Storage whose next read of any team's capture lobbies fails, and every other read succeeds. */
const failNextCaptureRead = () => {
  const state = { failed: false }
  const get = SqlCoordinatorStorage.prototype.get
  const spy = vi.spyOn(SqlCoordinatorStorage.prototype, 'get').mockImplementation(async function (
    this: SqlCoordinatorStorage,
    key,
  ) {
    if (!state.failed && key.startsWith('capture-runs:')) {
      state.failed = true
      throw new Error('storage unavailable')
    }
    return get.call(this, key)
  })
  return { state, restore: () => spy.mockRestore() }
}

/** Painter `index` on team 0 of an event server, at `x`. */
const teammate = (index: number, x: number) => {
  const socket = session(index, { x, y: 0 }, Date.now())
  socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), team: 0 })
  return socket
}

it('opens a lobby once the read a failed lobby change waited on can be made again', async () => {
  const [opener, mate] = [teammate(1, 0), teammate(2, 10)]
  const { store, coordinator } = await openRoom([opener, mate], { eventServer: true })
  const send = (event: object) => coordinator.webSocketMessage(opener, JSON.stringify(event))
  const lobbies = () =>
    mate.events.flatMap((event) => (event.type === 'capture-runs' ? [event.runs] : []))
  const storage = failNextCaptureRead()
  try {
    // The team's first lobby read, which this change waits on, fails.
    send({ type: 'capture-new', painters: 3, staggerMs: 500 })
    await vi.waitFor(() => expect(storage.state.failed).toBe(true))
    // Let the failure settle in full before the next change.
    await new Promise((resolve) => setTimeout(resolve, 0))
    send({ type: 'capture-new', painters: 3, staggerMs: 500 })
    await vi.waitFor(() => expect(lobbies().at(-1)).toHaveLength(1))
  } finally {
    storage.restore()
    await store.close()
  }
})

it('shows teammates to each other again on a quiet tick once their lobbies can be read', async () => {
  const [first, second] = [teammate(1, 0), teammate(2, 10)]
  const { store, coordinator } = await openRoom([first, second], { eventServer: true })
  const storage = failNextCaptureRead()
  try {
    // Lobbies that can't be read might be private: each keeps to itself.
    await coordinator.alarm()
    expect(sees(first)).toEqual([])
    // Nothing else changes before the next tick, whose read succeeds.
    await coordinator.alarm()
    expect(sees(first)).toEqual([sessionIdOf(2)])
    expect(sees(second)).toEqual([sessionIdOf(1)])
  } finally {
    storage.restore()
    await store.close()
  }
})

it("shows a private lobby's members only to each other, and its list only to them", async () => {
  const placed = (index: number, x: number) => {
    const socket = session(index, { x, y: 0 }, Date.now())
    socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), team: 0 })
    return socket
  }
  const [host, guest, outsider] = [placed(1, 0), placed(2, 10), placed(3, 20)]
  const { store, coordinator } = await openRoom([host, guest, outsider], { eventServer: true })
  const id = (index: number) => String(index).padStart(16, '0')
  const lobbies = (socket: Socket) =>
    socket.events.flatMap((event) => (event.type === 'capture-runs' ? [event.runs] : []))
  try {
    await coordinator.alarm()
    expect(sees(outsider)).toEqual([id(1), id(2)])
    const send = (socket: Socket, event: object) =>
      coordinator.webSocketMessage(socket, JSON.stringify(event))
    send(host, { type: 'capture-new-private', painters: 3, staggerMs: 500 })
    await vi.waitFor(() => expect(lobbies(host).at(-1)?.[0]?.code).toMatch(/^[A-Z]{6}$/))
    const code = lobbies(host).at(-1)?.[0]?.code
    // Its id goes to nobody outside it, so joining by id joins nothing.
    expect(lobbies(guest).flat()).toEqual([])
    send(guest, { type: 'capture-join-code', code })
    await vi.waitFor(() => expect(lobbies(guest).at(-1)?.[0]?.members).toHaveLength(2))
    await coordinator.alarm()
    expect(sees(guest)).toEqual([id(1), id(3)])
    expect(sees(host)).toEqual([id(2), id(3)])
    expect(sees(outsider)).toEqual([])
    expect(lobbies(outsider).flat()).toEqual([])
    // Out of the lobby, the guest is everyone's to see again.
    send(guest, { type: 'capture-leave' })
    await vi.waitFor(() => expect(lobbies(guest).at(-1)).toEqual([]))
    await coordinator.alarm()
    expect(sees(outsider)).toEqual([id(2)])
  } finally {
    await store.close()
  }
})

it('keeps a draft made in a private lobby from everyone else once the lobby closes, across hibernation', async () => {
  const placed = (index: number, x: number) => {
    const socket = session(index, { x, y: 0 }, Date.now())
    socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), team: 0 })
    return socket
  }
  const [host, guest, outsider] = [placed(1, 0), placed(2, 10), placed(3, 20)]
  const room = await openRoom([host, guest, outsider], { eventServer: true })
  const { store } = room
  let { coordinator } = room
  const send = (socket: Socket, event: object) =>
    coordinator.webSocketMessage(socket, JSON.stringify(event))
  const lobbies = (socket: Socket) =>
    socket.events.flatMap((event) => (event.type === 'capture-runs' ? [event.runs] : []))
  /** Every draft rect the outsider was ever sent for the guest. */
  const guestDrafts = () =>
    outsider.events.flatMap((event) =>
      event.type === 'presence-delta' || event.type === 'presence-ready'
        ? ('upsert' in event ? event.upsert : event.peers)
            .filter((peer) => peer.sessionId === String(2).padStart(16, '0') && peer.draft !== null)
            .map((peer) => peer.draft?.rect)
        : [],
    )
  // Both pixels of its two-pixel rect drafted.
  const secret = { rect: { x: 40, y: 0, w: 2, h: 1 }, pixels: 2, mask: 'wA==' }
  try {
    await coordinator.alarm()
    send(host, { type: 'capture-new-private', painters: 3, staggerMs: 500 })
    await vi.waitFor(() => expect(lobbies(host).at(-1)?.[0]?.code).toMatch(/^[A-Z]{6}$/))
    send(guest, { type: 'capture-join-code', code: lobbies(host).at(-1)?.[0]?.code })
    await vi.waitFor(() => expect(lobbies(guest).at(-1)?.[0]?.members).toHaveLength(2))
    send(guest, { type: 'presence-update', draft: secret })
    await coordinator.alarm()
    // The room hibernates before the lobby closes and again after, forgetting all it held.
    coordinator = room.hibernate()
    await coordinator.alarm()
    send(host, { type: 'capture-close' })
    await vi.waitFor(() => expect(lobbies(guest).at(-1)).toEqual([]))
    await coordinator.alarm()
    coordinator = room.hibernate()
    await coordinator.alarm()
    // The guest's tab sends the same draft again, as its heartbeat does: still nobody else's.
    send(guest, {
      type: 'presence-update',
      viewport: { x: 10, y: 0, w: 800, h: 800 },
      draft: secret,
    })
    await coordinator.alarm()
    expect(guestDrafts()).toEqual([])
    // A new draft is shared as any is.
    const next = { rect: { x: 50, y: 0, w: 1, h: 1 }, pixels: 1 }
    send(guest, { type: 'presence-update', draft: next })
    await coordinator.alarm()
    // Drafts reach peers snapped to the server's grid.
    expect(guestDrafts()).toEqual([{ x: 48, y: 0, w: 8, h: 8 }])
  } finally {
    await store.close()
  }
})

/** The peer `observer` last holds for `session(index)`, or undefined when it holds none. */
const peerSeen = (observer: Socket, index: number) => {
  const id = sessionIdOf(index)
  let seen: PresencePeer | undefined
  for (const event of observer.events) {
    if (event.type === 'presence-ready') seen = event.peers.find((peer) => peer.sessionId === id)
    if (event.type !== 'presence-delta') continue
    if (event.remove.includes(id)) seen = undefined
    seen = event.upsert.find((peer) => peer.sessionId === id) ?? seen
  }
  return seen
}

/** Whether `observer` was ever sent a viewport or draft of `session(index)`. */
const everShown = (observer: Socket, index: number) =>
  observer.events.some(
    (event) =>
      (event.type === 'presence-ready' || event.type === 'presence-delta') &&
      ('upsert' in event ? event.upsert : event.peers).some(
        (peer) =>
          peer.sessionId === sessionIdOf(index) && (peer.viewport !== null || peer.draft !== null),
      ),
  )

const lookupViewport = { x: 0, y: 0, w: 800, h: 800 }
const lookupDraft = { rect: { x: 8, y: 8, w: 1, h: 1 }, pixels: 1 }

it('finds quick claims near a lookup-only viewport, and shows that viewport to nobody', async () => {
  const looker = session(1, { x: 0, y: 0 }, Date.now())
  const painter = session(2, { x: 10, y: 0 }, Date.now())
  const { store, coordinator } = await openRoom([looker, painter])
  const send = (socket: Socket, event: object) =>
    coordinator.webSocketMessage(socket, JSON.stringify(event))
  const claim = (x: number) => [{ x, y: 0, w: 4, h: 4 }]
  try {
    send(looker, { type: 'presence-update', lookupOnly: true, viewport: lookupViewport })
    send(painter, { type: 'presence-update', quickClaims: claim(20) })
    await coordinator.alarm()
    expect(peerSeen(looker, 2)?.quickClaims).toEqual(claim(20))
    expect(peerSeen(painter, 1)).toBeUndefined()

    // Its own quick claims still reach everyone nearby, without the viewport.
    send(looker, { type: 'presence-update', quickClaims: claim(30) })
    await coordinator.alarm()
    expect(peerSeen(painter, 1)).toMatchObject({ viewport: null, quickClaims: claim(30) })
    expect(everShown(painter, 1)).toBe(false)

    // Other painters back on: the viewport is everyone's to see again.
    send(looker, { type: 'presence-update', lookupOnly: false })
    await coordinator.alarm()
    expect(peerSeen(painter, 1)?.viewport).toEqual(lookupViewport)
  } finally {
    await store.close()
  }
})

for (const kind of ['open', 'private'] as const)
  it(`shows a lookup-only viewport and draft only to the ${kind} lobby it was sent for`, async () => {
    const placed = (index: number, x: number) => {
      const socket = session(index, { x, y: 0 }, Date.now())
      socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), team: 0 })
      return socket
    }
    const [host, member, outsider] = [placed(1, 0), placed(2, 10), placed(3, 20)]
    const { store, coordinator } = await openRoom([host, member, outsider], { eventServer: true })
    const send = (socket: Socket, event: object) =>
      coordinator.webSocketMessage(socket, JSON.stringify(event))
    const lobbies = (socket: Socket) =>
      socket.events.flatMap((event) => (event.type === 'capture-runs' ? [event.runs] : []))
    try {
      send(member, {
        type: 'presence-update',
        lookupOnly: true,
        viewport: lookupViewport,
        draft: lookupDraft,
      })
      await coordinator.alarm()
      expect(everShown(host, 2)).toBe(false)
      expect(everShown(outsider, 2)).toBe(false)

      send(host, {
        type: kind === 'open' ? 'capture-new' : 'capture-new-private',
        painters: 3,
        staggerMs: 500,
      })
      await vi.waitFor(() => expect(lobbies(host).at(-1)).toHaveLength(1))
      const run = lobbies(host).at(-1)?.[0]
      send(
        member,
        kind === 'open'
          ? { type: 'capture-join', run: run?.id }
          : { type: 'capture-join-code', code: run?.code },
      )
      await vi.waitFor(() => expect(lobbies(host).at(-1)?.[0]?.members).toHaveLength(2))
      await coordinator.alarm()
      // The lobby groups its members' drafts; nobody outside it sees either.
      expect(peerSeen(host, 2)).toMatchObject({ viewport: lookupViewport, draft: { pixels: 1 } })
      expect(everShown(outsider, 2)).toBe(false)

      send(member, { type: 'capture-leave' })
      await vi.waitFor(() => expect(lobbies(host).at(-1)?.[0]?.members).toHaveLength(1))
      await coordinator.alarm()
      expect(peerSeen(host, 2)).toBeUndefined()
      expect(everShown(outsider, 2)).toBe(false)
    } finally {
      await store.close()
    }
  })

it("bans a painter's account and browser at an administrator's word, until they lift it", async () => {
  const admin = session(1, { x: 0, y: 0 }, Date.now())
  admin.serializeAttachment({
    ...(admin.deserializeAttachment() as object),
    credentialScope: 'admin',
  })
  const spy = session(2, { x: 10, y: 0 }, Date.now())
  // The administrator's own second account, in the administrator's browser.
  const alt = session(3, { x: 20, y: 0 }, Date.now())
  alt.serializeAttachment({
    ...(alt.deserializeAttachment() as object),
    browserHash: String(1).padStart(64, '0'),
  })
  const { store, coordinator } = await openRoom([admin, spy, alt], { eventServer: true })
  const send = (socket: Socket, event: object) =>
    coordinator.webSocketMessage(socket, JSON.stringify(event))
  const bans = () =>
    admin.events.flatMap((event) => (event.type === 'presence-bans' ? [event.bans] : [])).at(-1)
  try {
    // Nobody else bans, and no administrator bans themselves by any of their sessions.
    send(spy, { type: 'presence-ban', sessionId: sessionIdOf(1) })
    send(admin, { type: 'presence-ban', sessionId: sessionIdOf(1) })
    send(admin, { type: 'presence-ban', sessionId: sessionIdOf(3) })
    await coordinator.alarm()
    expect([admin.readyState, alt.readyState]).toEqual([1, 1])
    send(admin, { type: 'presence-ban', sessionId: sessionIdOf(2) })
    await vi.waitFor(() => expect(spy.readyState).toBe(3))
    expect(bans()).toEqual([
      { wplaceUserId: 2, displayName: 'Painter 2', at: expect.any(Number), scope: 'event' },
    ])
    // Neither the account from another browser nor another account from that browser on a new
    // token gets in. An administrator's credential still does.
    expect((await coordinator.connect(rejoin(2, 9))).status).toBe(403)
    expect((await coordinator.connect(rejoin(9, 2))).status).toBe(403)
    expect((await coordinator.connect(rejoin(2, 2, 'admin'))).status).not.toBe(403)
    send(admin, { type: 'presence-unban', wplaceUserId: 2 })
    await vi.waitFor(() => expect(bans()).toEqual([]))
    expect((await coordinator.connect(rejoin(9, 2))).status).not.toBe(403)
  } finally {
    await store.close()
  }
})

it('bans by account alone between sockets restored from before browser hashes', async () => {
  const restored = (index: number, credentialScope = 'report') => {
    const socket = session(index, { x: 0, y: 0 }, Date.now())
    const { browserHash: _, ...held } = socket.deserializeAttachment() as Record<string, unknown>
    socket.serializeAttachment({ ...held, credentialScope })
    return socket
  }
  const admin = restored(1, 'admin')
  const spy = restored(2)
  const bystander = restored(3)
  const { store, coordinator } = await openRoom([admin, spy, bystander], { eventServer: true })
  try {
    coordinator.webSocketMessage(
      admin,
      JSON.stringify({ type: 'presence-ban', sessionId: sessionIdOf(2) }),
    )
    await vi.waitFor(() => expect(spy.readyState).toBe(3))
    expect(bystander.readyState).toBe(1)
    // A new browser of the bystander's is no more banned than the bystander.
    expect((await coordinator.connect(rejoin(3, 3))).status).not.toBe(403)
  } finally {
    await store.close()
  }
})

it('closes a session admitted while its ban was being stored', async () => {
  const admin = session(1, { x: 0, y: 0 }, Date.now())
  admin.serializeAttachment({
    ...(admin.deserializeAttachment() as object),
    credentialScope: 'admin',
  })
  const spy = session(2, { x: 10, y: 0 }, Date.now())
  const { store, coordinator } = await openRoom([admin, spy], { eventServer: true })
  const joiner = rejoin(2, 9)
  // The ban is stored and enforced after admission read the bans, before the socket attaches.
  const get = SqlCoordinatorStorage.prototype.get
  const read = vi.spyOn(SqlCoordinatorStorage.prototype, 'get').mockImplementation(async function (
    this: SqlCoordinatorStorage,
    key,
  ) {
    if (key.endsWith(joiner.clientHash)) {
      coordinator.webSocketMessage(
        admin,
        JSON.stringify({ type: 'presence-ban', sessionId: sessionIdOf(2) }),
      )
      await vi.waitFor(() => expect(spy.readyState).toBe(3))
    }
    return get.call(this, key)
  })
  try {
    await coordinator.connect(joiner)
    expect(coordinator.occupants().map(({ painter }) => painter.wplaceUserId)).toEqual([1])
  } finally {
    read.mockRestore()
    await store.close()
  }
})
