import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LIVE_PROTOCOL_V2,
  PRESENCE_PROTOCOL_V1,
  type PresenceBan,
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

const ADMIN = 'ban-admin'

/** An event server on a fresh data directory, with one painter token everyone shares. */
const start = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'caelestis-ban-'))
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
  const base = `http://127.0.0.1:${server.port}/backend/v1`.replace('http', 'ws')
  const minted = await fetch(`${base.replace('ws', 'http')}/admin/tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'painters', scope: 'report' }),
  })
  const shared = ((await minted.json()) as { token: string }).token
  const auth = (token: string) => `caelestis.auth.b64.${Buffer.from(token).toString('base64url')}`

  /** Open a websocket: its events and close once open, or the HTTP status that refused it. */
  const open = async (path: string, protocols: string[]) => {
    const socket = new WebSocket(`${base}${path}`, protocols)
    cleanups.push(async () => socket.close())
    const events: PresenceServerEvent[] = []
    socket.on('message', (data) => {
      if (String(data) !== 'pong') events.push(JSON.parse(String(data)))
    })
    socket.on('error', () => {})
    const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)))
    const refused = new Promise<number>((resolve) =>
      socket.on('unexpected-response', (_, response) => resolve(response.statusCode ?? 0)),
    )
    const outcome = await Promise.race([once(socket, 'open').then(() => 'open' as const), refused])
    return { outcome, events, closed, socket }
  }

  /** Painter `painterId` in browser `clientId` joins presence on `surface`. */
  const presence = async (
    token: string,
    painterId: number,
    clientId: string,
    surface: Record<string, string> = {},
  ) => {
    const query = new URLSearchParams({
      season: '0',
      painterId: String(painterId),
      painterName: `Painter ${painterId}`,
      clientId,
      ...surface,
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

  /** Browser `clientId`'s live channel. */
  const live = (clientId: string) =>
    open(`/telemetry/live?season=0&scope=public&clientId=${clientId}`, [
      LIVE_PROTOCOL_V2,
      auth(shared),
    ])

  return { shared, presence, live }
}

const latestBans = (events: readonly PresenceServerEvent[]): readonly PresenceBan[] | undefined =>
  events.flatMap((event) => (event.type === 'presence-bans' ? [event.bans] : [])).at(-1)

it('keeps a painter banned from the server out of every room and the live channel until unbanned', async () => {
  const { shared, presence, live } = await start()
  const admin = await presence(ADMIN, 1, uuidV7())
  const browser = uuidV7()
  const onWorld = await presence(shared, 2, browser)
  const onAlliance = await presence(shared, 2, browser, {
    surface: 'alliance-headquarters',
    allianceId: '7',
  })

  admin.send({ type: 'presence-ban', sessionId: onWorld.sessionId, scope: 'server' })

  // Every room they were in closes them, and the administrator sees the ban with its scope.
  expect(await onWorld.closed).toBe(4003)
  expect(await onAlliance.closed).toBe(4003)
  await vi.waitFor(() =>
    expect(latestBans(admin.events)).toEqual([
      { wplaceUserId: 2, displayName: 'Painter 2', at: expect.any(Number), scope: 'server' },
    ]),
  )
  // Another account from that browser, on another surface, is refused; so is its live channel.
  // The token they used still works for everyone else.
  const banner = { surface: 'alliance-banner', allianceId: '9' }
  expect((await presence(shared, 3, browser, banner)).outcome).toBe(403)
  expect((await live(browser)).outcome).toBe(403)
  expect((await presence(shared, 4, uuidV7(), banner)).outcome).toBe('open')
  expect((await live(uuidV7())).outcome).toBe('open')

  admin.send({ type: 'presence-unban', wplaceUserId: 2, scope: 'server' })
  await vi.waitFor(() => expect(latestBans(admin.events)).toEqual([]))
  expect((await presence(shared, 2, browser, banner)).outcome).toBe('open')
})

it('closes the live channel a painter already had open when banned from the server', async () => {
  const { shared, presence, live } = await start()
  const admin = await presence(ADMIN, 1, uuidV7())
  const browser = uuidV7()
  const painter = await presence(shared, 2, browser)
  const banned = await live(browser)
  const other = await live(uuidV7())

  admin.send({ type: 'presence-ban', sessionId: painter.sessionId, scope: 'server' })

  expect(await banned.closed).toBe(4003)
  expect(other.socket.readyState).toBe(WebSocket.OPEN)
})
