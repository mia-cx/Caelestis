import {
  type CaptureRun,
  type PresenceServerEvent,
  uuidV7,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { expect, it, vi } from 'vitest'
import { coordinatorDatabase } from '../src/adapters/node/coordinator-database.js'
import { SqlCoordinatorStorage } from '../src/adapters/node/coordinator-storage.js'
import { IngestTimings } from '../src/metrics/ingest-timing.js'
import {
  type LiveTransportSocket,
  type LiveUpgradeContext,
  liveRequestContext,
  NodeLiveHost,
} from '../src/node/live.js'
import { openMemoryDatabase } from '../src/node/memory-stores.js'
import { PresenceCoordinator } from '../src/presence/coordinator.js'

const GREEN = 2
const ORANGE = 1

/** Storage whose read or write of Green's capture lobbies waits until the test releases it. */
class GatedStorage extends SqlCoordinatorStorage {
  gated: 'get' | 'put' = 'get'
  /** Whether a gated call is waiting. */
  held = false
  release: () => void = () => {}
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })
  private finish: () => void = () => {}
  /** Settles once the gated call, released, has finished. */
  readonly finished = new Promise<void>((resolve) => {
    this.finish = resolve
  })
  override async get<T>(key: string): Promise<T | undefined> {
    if (this.gated !== 'get' || key !== `capture-runs:${GREEN}`) return super.get<T>(key)
    return this.hold(() => super.get<T>(key))
  }
  override async put<T>(key: string, value: T): Promise<void> {
    if (this.gated !== 'put' || key !== `capture-runs:${GREEN}`) return super.put(key, value)
    return this.hold(() => super.put(key, value))
  }
  private async hold<T>(call: () => Promise<T>): Promise<T> {
    this.held = true
    await this.gate
    try {
      return await call()
    } finally {
      this.finish()
    }
  }
}

/** Release the gated call and let everything waiting on it run: it needs no more I/O. */
const releaseAndSettle = async (storage: GatedStorage) => {
  storage.release()
  await storage.finished
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Run `body` against one presence session on a fresh coordinator whose Green lobby storage is
 * gated, with the lobby lists it received.
 */
const withSession = async (
  gated: 'get' | 'put',
  body: (session: {
    storage: GatedStorage
    send: (event: object) => void
    lobbies: () => PresenceServerEvent[]
  }) => Promise<void>,
) => {
  const store = openMemoryDatabase()
  const database = coordinatorDatabase(store.connection)
  await SqlCoordinatorStorage.initialize(database)
  const storage = new GatedStorage(database, 'presence')
  storage.gated = gated
  const host = new NodeLiveHost(storage, () => coordinator)
  const coordinator = new PresenceCoordinator(
    host,
    { season: 0, surface: WORLD_TEMPLATE_SURFACE },
    store.sql,
    new IngestTimings(),
    async () => {},
    true,
  )
  coordinator.stop()
  const received: PresenceServerEvent[] = []
  const transport: LiveTransportSocket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (message) => received.push(JSON.parse(String(message))),
    close: () => {},
    on: () => {},
  }
  try {
    const context: LiveUpgradeContext = {}
    await liveRequestContext.run(context, () =>
      coordinator.connect({
        season: 0,
        surface: WORLD_TEMPLATE_SURFACE,
        painter: { wplaceUserId: 1, displayName: 'Painter' },
        tokenHash: 'a'.repeat(64),
        clientHash: 'b'.repeat(64),
        browserHash: 'c'.repeat(64),
        credentialScope: 'report',
        anonymous: false,
        revocable: false,
        metricClient: 'userscript',
        metricClientVersion: 'development',
      }),
    )
    context.accept?.(transport)
    const socket = host.getWebSockets()[0]
    if (socket === undefined) throw new Error('Expected connected presence socket')
    await body({
      storage,
      send: (event) => coordinator.webSocketMessage(socket, JSON.stringify(event)),
      lobbies: () => received.filter((event) => event.type === 'capture-runs'),
    })
  } finally {
    await host.close()
    await store.close()
  }
}

it('sends the lobbies of the team a session switched to, never a late read of the one it left', async () => {
  await withSession('get', async ({ storage, send, lobbies }) => {
    const green: CaptureRun = {
      id: uuidV7(),
      team: GREEN,
      opener: 1,
      coordinator: null,
      painters: 1,
      guards: 0,
      distribution: 'even',
      members: [],
      wall: null,
      guardZones: [],
      startsAt: null,
      staggerMs: 500,
      cut: 0,
    }
    await storage.put(`capture-runs:${GREEN}`, [green])
    storage.gated = 'get'

    // Green's read stalls; the session then reports Orange, whose read answers at once.
    send({ type: 'presence-update', team: GREEN })
    send({ type: 'presence-update', team: ORANGE })
    await vi.waitFor(() => expect(lobbies()).toHaveLength(1))
    await releaseAndSettle(storage)
    expect(lobbies()).toEqual([{ type: 'capture-runs', runs: [] }])
  })
})

it('never sends a team’s changed lobbies to a session that left that team during the write', async () => {
  await withSession('put', async ({ storage, send, lobbies }) => {
    send({ type: 'presence-update', team: GREEN })
    await vi.waitFor(() => expect(lobbies()).toHaveLength(1))
    // Opening a Green lobby stalls in its write; the session then reports Orange.
    send({ type: 'capture-new', painters: 1, staggerMs: 500 })
    await vi.waitFor(() => expect(storage.held).toBe(true))
    send({ type: 'presence-update', team: ORANGE })
    await vi.waitFor(() => expect(lobbies()).toHaveLength(2))
    await releaseAndSettle(storage)
    expect(lobbies().map((event) => event.type === 'capture-runs' && event.runs.length)).toEqual([
      0, 0,
    ])
  })
})

it('gives a painter back their place in a lobby when they reconnect on a new socket', async () => {
  await withSession('get', async ({ storage, send, lobbies }) => {
    storage.release()
    // Painter 1 was in a started lobby on a socket that has since closed.
    const green: CaptureRun = {
      id: uuidV7(),
      team: GREEN,
      opener: 1,
      coordinator: 1,
      host: 'closed-socket',
      painters: 1,
      guards: 0,
      distribution: 'even',
      members: [
        {
          sessionId: 'closed-socket',
          painter: { wplaceUserId: 1, displayName: 'Painter' },
          drafted: 4,
          joined: 0,
          client: 'b'.repeat(64),
        },
      ],
      wall: [0, 0, 1, 0, 2, 0, 3, 0],
      guardZones: [],
      startsAt: Date.now() + 60_000,
      staggerMs: 500,
      cut: 1,
    }
    await storage.put(`capture-runs:${GREEN}`, [green])
    send({ type: 'presence-update', team: GREEN })
    await vi.waitFor(() => {
      const [last] = lobbies().slice(-1)
      const run = last?.type === 'capture-runs' ? last.runs[0] : undefined
      expect(run?.members.map(({ sessionId }) => sessionId)).not.toEqual(['closed-socket'])
      expect(run?.members).toHaveLength(1)
      expect(run?.host).toBe(run?.members[0]?.sessionId)
    })
  })
})
