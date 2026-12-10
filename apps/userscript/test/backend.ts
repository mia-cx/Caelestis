import { millis, type ServerInfo } from '@caelestis/shared'
import { createApp } from '../../backend/dist/app.js'
import { hashToken } from '../../backend/dist/auth/tokens.js'
import { openMemoryStores } from '../../backend/dist/node/memory-stores.js'
import { makeBackendContext } from '../../backend/dist/runtime/backend-runtime.js'

export const adminToken = 'USERSCRIPT-CONTRACT-ADMIN'
export const reportToken = 'USERSCRIPT-CONTRACT-REPORT'
export const readToken = 'USERSCRIPT-CONTRACT-READ'

const serverPath = (url: URL): string =>
  url.pathname.replace(/^\/backend(?:\/v1)?(?=\/|$)/, (prefix) =>
    prefix.endsWith('/v1') ? '/v1' : '',
  )

/** Route the userscript's configured `/backend/v1` URL through the real backend Hono app. */
export const backendFetch =
  (app: { fetch(request: Request): Response | Promise<Response> }, origin: string): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== origin)
      throw new Error(`unexpected server request: ${request.method} ${url}`)
    return await app.fetch(
      new Request(`https://backend.test${serverPath(url)}${url.search}`, request),
    )
  }

/** A one-use event-runner invite that backend 1.6.0 minted, seeded by `withRunnerInvite`. */
export const eventRunnerInvite = 'USERSCRIPT-CONTRACT-RUNNER-INVITE'

/** Exercise the built backend package without loading its compiler environment into Vitest. */
export const createTestBackend = async ({
  openAccess = false,
  withRunnerInvite = false,
  ...advertised
}: {
  openAccess?: boolean
  /** Seed `eventRunnerInvite` unredeemed; nothing mints one now. */
  withRunnerInvite?: boolean
} & Partial<Pick<ServerInfo, 'version' | 'build' | 'capture'>> = {}) => {
  const { sql, blobs, counters } = await openMemoryStores()
  const tokenHash = await hashToken(adminToken)
  await sql.insertAccessToken({
    tokenHash,
    label: 'Userscript contract admin',
    scope: 'admin',
    createdWithToken: tokenHash,
    createdAt: millis(1),
  })
  const reportTokenHash = await hashToken(reportToken)
  await sql.insertAccessToken({
    tokenHash: reportTokenHash,
    label: 'Userscript contract reporter',
    scope: 'report',
    createdWithToken: tokenHash,
    createdAt: millis(2),
  })
  if (withRunnerInvite)
    await sql.insertAccessToken({
      tokenHash: await hashToken(eventRunnerInvite),
      label: 'Organiser',
      scope: 'event_runner',
      createdWithToken: tokenHash,
      createdAt: millis(2),
      invite: true,
    })
  const readTokenHash = await hashToken(readToken)
  await sql.insertAccessToken({
    tokenHash: readTokenHash,
    label: 'Userscript contract reader',
    scope: 'read',
    createdWithToken: tokenHash,
    createdAt: millis(3),
  })
  return {
    sql,
    app: createApp(makeBackendContext(blobs, sql, counters), {
      server: {
        id: '00000000-0000-7000-8000-000000000000',
        name: 'Userscript contract server',
        auth: openAccess ? 'none' : 'access_token',
        ...advertised,
      },
      currentSeason: 3,
    }),
  }
}
