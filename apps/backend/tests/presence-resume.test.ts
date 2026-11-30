import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { expect, it, vi } from 'vitest'
import { coordinatorDatabase } from '../src/adapters/node/coordinator-database.js'
import { SqlCoordinatorStorage } from '../src/adapters/node/coordinator-storage.js'
import { IngestTimings } from '../src/metrics/ingest-timing.js'
import { liveRequestContext, NodeLiveHost } from '../src/node/live.js'
import { openMemoryDatabase } from '../src/node/memory-stores.js'
import { PresenceCoordinator } from '../src/presence/coordinator.js'

const room = { season: 0, surface: WORLD_TEMPLATE_SURFACE }

it('records a room resumed with only restored sessions and closes those a server ban covers', async () => {
  const store = openMemoryDatabase()
  const database = coordinatorDatabase(store.connection)
  await SqlCoordinatorStorage.initialize(database)
  let coordinator: PresenceCoordinator<unknown>
  const host = new NodeLiveHost(new SqlCoordinatorStorage(database, 'presence'), () => coordinator)
  const open = (register = async () => {}) => {
    coordinator = new PresenceCoordinator(
      host,
      room,
      store.sql,
      new IngestTimings(),
      async () => {},
      false,
      { register, spread: async () => {} },
    )
    // This tests the room without a TCP listener or a delivery timer.
    coordinator.stop()
    return coordinator
  }
  try {
    await liveRequestContext.run({}, () =>
      open().connect({
        ...room,
        painter: { wplaceUserId: 7, displayName: 'Spy' },
        tokenHash: 'a'.repeat(64),
        clientHash: 'b'.repeat(64),
        browserHash: 'c'.repeat(64),
        credentialScope: 'report',
        anonymous: false,
        revocable: false,
        metricClient: 'userscript',
        metricClientVersion: '1.13.0',
      }),
    )
    const [socket] = host.getWebSockets()
    if (socket === undefined) throw new Error('Expected connected presence socket')
    // Banned while the room was evicted and unrecorded, so no ban reached it.
    await store.sql.addServerBan({ wplaceUserId: 7, displayName: 'Spy', at: 1 })

    // A fresh instance over the same sockets, as after a deploy, hears from a restored session.
    const register = vi.fn(async () => {})
    open(register).webSocketMessage(socket, JSON.stringify({ type: 'presence-update' }))

    await vi.waitFor(() => expect(socket.readyState).toBe(3))
    expect(register).toHaveBeenCalledOnce()
  } finally {
    await host.close()
    await store.close()
  }
})
