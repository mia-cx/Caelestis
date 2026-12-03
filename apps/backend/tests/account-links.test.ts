import { millis, PRESENCE_PROTOCOL_V1 } from '@caelestis/shared'
import { expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { hashToken } from '../src/auth/tokens.js'
import { openMemoryStores } from '../src/node/memory-stores.js'
import type { SqlStore } from '../src/ports/sql-store.js'
import { noPresence, type PresenceConnection } from '../src/presence/port.js'
import { makeBackendContext } from '../src/runtime/backend-runtime.js'
import { adminToken } from './support/backend.js'

const READ_TOKEN = 'READ-TEST-TOKEN'
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0'

/** Presence refuses this painter, as it would a banned one. */
const REFUSED = 'Refused'

/** A backend behind a proxy that appends the client's address to `X-Forwarded-For`. */
const backend = async (store: (sql: SqlStore) => SqlStore = (sql) => sql) => {
  const { sql, blobs, counters } = await openMemoryStores()
  for (const [token, scope] of [
    [adminToken, 'admin'],
    [READ_TOKEN, 'read'],
  ] as const) {
    const tokenHash = await hashToken(token)
    await sql.insertAccessToken({
      tokenHash,
      label: scope,
      scope,
      createdWithToken: tokenHash,
      createdAt: millis(1),
    })
  }
  // The websocket itself is the host's; the route only has to reach it.
  const presence = (season: number, surface: Parameters<typeof noPresence>[1]) => ({
    ...noPresence(season, surface),
    connect: async ({ painter }: PresenceConnection) =>
      new Response(null, { status: painter.displayName === REFUSED ? 403 : 204 }),
  })
  const context = makeBackendContext(blobs, store(sql), counters, undefined, { presence })
  const app = createApp(context, {
    server: {
      id: '00000000-0000-7000-8000-000000000000',
      name: 'Test server',
      auth: 'access_token',
    },
    currentSeason: 3,
    clientIpHeader: 'x-forwarded-for',
  })
  return app
}

type App = Awaited<ReturnType<typeof backend>>

const connect = async (
  app: App,
  painter: { id: number; name: string; clientId: string; forwardedFor: string; userAgent: string },
) => {
  const query = new URLSearchParams({
    season: '3',
    painterId: String(painter.id),
    painterName: painter.name,
    clientId: painter.clientId,
  })
  const response = await app.fetch(
    new Request(`https://backend.test/v1/telemetry/presence?${query}`, {
      headers: {
        upgrade: 'websocket',
        'sec-websocket-protocol': PRESENCE_PROTOCOL_V1,
        authorization: `Bearer ${READ_TOKEN}`,
        'x-forwarded-for': painter.forwardedFor,
        'user-agent': painter.userAgent,
        'accept-language': 'nl-NL,nl;q=0.9',
        'sec-ch-ua-platform': '"Windows"',
      },
    }),
  )
  expect(response.status).toBe(painter.name === REFUSED ? 403 : 204)
}

const accounts = (app: App, token: string) =>
  app.fetch(
    new Request('https://backend.test/v1/admin/accounts', {
      headers: { authorization: `Bearer ${token}` },
    }),
  )

const BROWSER_A = '01890f3e-7b2c-7abc-8def-00000000000a'
const BROWSER_B = '01890f3e-7b2c-7abc-8def-00000000000b'
const BROWSER_C = '01890f3e-7b2c-7abc-8def-00000000000c'

it('links accounts that connected from one browser, network or machine description', async () => {
  const app = await backend()
  // Each client claims a different first hop; only the proxy's own last entry counts.
  await connect(app, {
    id: 1,
    name: 'Scout',
    clientId: BROWSER_A,
    forwardedFor: '10.0.0.1, 203.0.113.5',
    userAgent: CHROME,
  })
  await connect(app, {
    id: 2,
    name: 'Spy',
    clientId: BROWSER_B,
    forwardedFor: '10.0.0.2, 203.0.113.5',
    userAgent: CHROME,
  })
  await connect(app, {
    id: 2,
    name: 'Spy',
    clientId: BROWSER_B,
    forwardedFor: '203.0.113.5',
    userAgent: CHROME,
  })
  await connect(app, {
    id: 3,
    name: 'Alt',
    clientId: BROWSER_A,
    forwardedFor: '198.51.100.9',
    userAgent: FIREFOX,
  })
  await connect(app, {
    id: 4,
    name: 'Bystander',
    clientId: BROWSER_C,
    forwardedFor: '192.0.2.44',
    userAgent: FIREFOX.replace('145', '144'),
  })
  await connect(app, {
    id: 5,
    name: REFUSED,
    clientId: BROWSER_A,
    forwardedFor: '203.0.113.5',
    userAgent: CHROME,
  })

  // Sightings are written after the reply, so read once all of them have landed.
  const body = await vi.waitFor(async () => {
    const response = await accounts(app, adminToken)
    expect(response.status).toBe(200)
    const read = (await response.json()) as {
      accounts: { wplaceUserId: number; displayName: string; devices: Record<string, unknown>[] }[]
      links: { kind: string; key: string; wplaceUserIds: number[] }[]
    }
    expect(read.accounts.flatMap((account) => account.devices)).toHaveLength(4)
    expect(read.accounts.find((account) => account.wplaceUserId === 2)?.devices).toEqual([
      expect.objectContaining({ connections: 2 }),
    ])
    return read
  })
  expect(
    body.links.map((link) => ({ kind: link.kind, ids: [...link.wplaceUserIds].sort() })),
  ).toEqual([
    { kind: 'browser', ids: [1, 3] },
    { kind: 'ip', ids: [1, 2] },
    { kind: 'machine', ids: [1, 2] },
  ])
  expect(body.links[2]?.key).toBe(`${CHROME} · "Windows" · nl-NL,nl;q=0.9`)
  expect(JSON.stringify(body)).not.toContain('203.0.113.5')

  const spy = body.accounts.find((account) => account.wplaceUserId === 2)
  expect(spy?.displayName).toBe('Spy')
  expect(spy?.devices).toEqual([
    expect.objectContaining({
      ipHash: body.links[1]?.key,
      userAgent: CHROME,
      acceptLanguage: 'nl-NL,nl;q=0.9',
      secChUaPlatform: '"Windows"',
      secChUa: null,
      connections: 2,
    }),
  ])
  expect(body.accounts.map((account) => account.wplaceUserId).sort()).toEqual([1, 2, 3, 4])
})

it('keeps a painter connecting, and out of the logs, when their sighting fails to save', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const app = await backend((sql) => ({
      ...sql,
      // A database error quotes the values it failed to bind.
      recordAccountSighting: async (sighting) => {
        throw new Error(`insert failed: ${sighting.displayName}, ${sighting.userAgent}`)
      },
    }))
    await connect(app, {
      id: 2,
      name: 'Spy',
      clientId: BROWSER_B,
      forwardedFor: '203.0.113.5',
      userAgent: CHROME,
    })
    await vi.waitFor(() => expect(logged).toHaveBeenCalled())
    const output = logged.mock.calls.flat().map(String).join('\n')
    expect(output).not.toContain('Spy')
    expect(output).not.toContain('Chrome')
  } finally {
    logged.mockRestore()
  }
})

it('shows linked accounts to administrators only', async () => {
  const app = await backend()
  expect((await accounts(app, READ_TOKEN)).status).toBe(403)
})
