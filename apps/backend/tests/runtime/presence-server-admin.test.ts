import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PRESENCE_PROTOCOL_V1,
  type PresenceClientEvent,
  type PresenceServerEvent,
  uuidV7,
} from '@caelestis/shared'
import { FilesystemObjectStorage } from '@caelestis/storage/filesystem'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { readNodeConfig } from '../../src/node/config.js'
import { openNodeRuntime } from '../../src/node/runtime.js'
import { listenNodeServer } from '../../src/node/server.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const ADMIN = 'admin-identity-admin'

/** An event server on a fresh data directory, with one `report`-scope token everyone shares. */
const start = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'caelestis-admin-identity-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const config = readNodeConfig({
    DATA_DIRECTORY: directory,
    PORT: '0',
    HOST: '127.0.0.1',
    ADMIN_TOKEN: ADMIN,
    EVENT_SERVER: 'true',
  })
  const runtime = await openNodeRuntime(
    config,
    new FilesystemObjectStorage(join(directory, 'objects')),
    { onOwnershipLost() {} },
  )
  const server = await listenNodeServer(runtime, config)
  cleanups.push(async () => {
    await server.close()
    await runtime.close()
  })
  const httpBase = `http://127.0.0.1:${server.port}/backend/v1`
  const base = httpBase.replace('http', 'ws')
  const adminHeaders = { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }
  const minted = await fetch(`${httpBase}/admin/tokens`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ label: 'painters', scope: 'report' }),
  })
  const shared = ((await minted.json()) as { token: string }).token
  const auth = (token: string) => `caelestis.auth.b64.${Buffer.from(token).toString('base64url')}`

  const trustAsAdmin = (wplaceUserId: number, displayName: string) =>
    fetch(`${httpBase}/admin/presence-admins`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ wplaceUserId, displayName }),
    })

  const open = async (path: string, protocols: string[]) => {
    const socket = new WebSocket(`${base}${path}`, protocols)
    cleanups.push(async () => socket.close())
    const events: PresenceServerEvent[] = []
    socket.on('message', (data) => {
      if (String(data) !== 'pong') events.push(JSON.parse(String(data)))
    })
    socket.on('error', () => {})
    const refused = new Promise<number>((resolve) =>
      socket.on('unexpected-response', (_, response) => resolve(response.statusCode ?? 0)),
    )
    const outcome = await Promise.race([
      new Promise<'open'>((resolve) => socket.on('open', () => resolve('open'))),
      refused,
    ])
    return { outcome, events, socket }
  }

  const presence = async (token: string, painterId: number, clientId: string) => {
    const query = new URLSearchParams({
      season: '0',
      painterId: String(painterId),
      painterName: `Painter ${painterId}`,
      clientId,
    })
    const opened = await open(`/telemetry/presence?${query}`, [PRESENCE_PROTOCOL_V1, auth(token)])
    if (opened.outcome !== 'open') return { ...opened, sessionId: '', send: () => {} }
    await vi.waitFor(() => expect(opened.events[0]?.type).toBe('presence-ready'))
    const ready = opened.events[0]
    return {
      ...opened,
      sessionId: ready?.type === 'presence-ready' ? ready.sessionId : '',
      send: (event: PresenceClientEvent) => opened.socket.send(JSON.stringify(event)),
    }
  }

  return { shared, trustAsAdmin, presence }
}

const latestBans = (events: readonly PresenceServerEvent[]) =>
  events.flatMap((event) => (event.type === 'presence-bans' ? [event.bans] : [])).at(-1)

it('upgrades a report-scope connection to admin when its wplaceUserId was trusted by identity', async () => {
  const { shared, trustAsAdmin, presence } = await start()
  await trustAsAdmin(42, 'Trusted Painter')

  const trusted = await presence(shared, 42, uuidV7())
  const stranger = await presence(shared, 2, uuidV7())
  const target = await presence(shared, 3, uuidV7())

  // Only an admin connection may send presence-ban; the server silently ignores it otherwise, so
  // whether the ban actually took is the only way to tell admin scope was granted.
  stranger.send({ type: 'presence-ban', sessionId: target.sessionId, scope: 'event' })
  trusted.send({ type: 'presence-ban', sessionId: target.sessionId, scope: 'event' })

  await vi.waitFor(() =>
    expect(latestBans(trusted.events)).toEqual([
      { wplaceUserId: 3, displayName: 'Painter 3', at: expect.any(Number), scope: 'event' },
    ]),
  )
  // The stranger's own identical attempt (sent first) never took - it stayed report-scope.
  expect(latestBans(stranger.events)).toBeUndefined()
})

it('never upgrades an anonymous or unauthenticated connection, even for a trusted wplaceUserId', async () => {
  const { trustAsAdmin, presence } = await start()
  await trustAsAdmin(42, 'Trusted Painter')

  // No token at all for that wplaceUserId: the presence endpoint requires at least `read` to open
  // a socket in the first place, so this is refused before scope is ever considered.
  const opened = await presence('', 42, uuidV7())
  expect(opened.outcome).not.toBe('open')
})
