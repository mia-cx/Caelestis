import {
  isUuidV7,
  isWorkIdentity,
  LIVE_AUTH_PREFIX,
  LIVE_PROTOCOL_V1,
  LIVE_PROTOCOL_V2,
  millis,
  PRESENCE_PROTOCOL_V1,
  parseLiveCredentialProtocol,
  parseWholeNumber,
  satisfiesScope,
} from '@caelestis/shared'
import { Effect, Context as Services } from 'effect'
import { type Context, Hono } from 'hono'
import {
  type AuthOptions,
  authenticateRequest,
  type Caller,
  requireScopeEffect,
} from '../auth/middleware.js'
import { hashToken } from '../auth/tokens.js'
import { normalizeMetricClientIdentity } from '../metrics/request-metrics.js'
import { accountSightings } from '../moderation/sighting.js'
import { isWplaceAdmin } from '../presence/admin-store.js'
import {
  type BackendRuntime,
  LiveSyncService,
  PresenceService,
  SqlStoreService,
} from '../runtime/backend-runtime.js'
import { runBackendHttp } from '../runtime/hono.js'
import { parseSurface } from './params.js'

const LIVE_PROTOCOLS = [LIVE_PROTOCOL_V2, LIVE_PROTOCOL_V1] as const

/** The protocol a websocket asked for and the credential it carries, or null when malformed. */
const liveAuthorization = (
  header: string | undefined,
  authorizationHeader: string | undefined,
  presence: boolean,
): { readonly authorization?: string; readonly protocol: 1 | 2 } | null => {
  if (header === undefined) return null
  const protocols = header.split(',').map((protocol) => protocol.trim())
  const selected = presence
    ? protocols.find((protocol) => protocol === PRESENCE_PROTOCOL_V1)
    : LIVE_PROTOCOLS.find((protocol) => protocols.includes(protocol))
  if (selected === undefined) return null
  const protocol = selected === LIVE_PROTOCOL_V2 ? 2 : 1
  const credentials = protocols.filter((candidate) => candidate.startsWith(LIVE_AUTH_PREFIX))
  if (credentials.length > 1) return null
  const credential = credentials[0]
  if (credential === undefined) {
    return authorizationHeader === undefined
      ? { protocol }
      : { authorization: authorizationHeader, protocol }
  }
  const token = parseLiveCredentialProtocol(credential)
  return token === null ? null : { authorization: `Bearer ${token}`, protocol }
}

/** A client's own `major.minor.patch`, whatever metrics make of it; undefined when malformed. */
const clientVersionOf = (c: Context): string | undefined => {
  const version = c.req.query('clientVersion')
  return version !== undefined && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : undefined
}

const metricClientOf = (c: Context) =>
  normalizeMetricClientIdentity(
    c.req.query('client') ?? 'unknown',
    c.req.query('clientVersion') ?? 'unknown',
  )

/** Anonymous readers share one token, so their client id tells their connections apart. */
const isAnonymous = (caller: Caller): boolean => caller.token === null && caller.scope === 'read'

/** One connection's identity: the caller's credential plus the client id it names, or null. */
const clientHashOf = (c: Context, caller: Caller): Promise<string | null> => {
  const clientId = c.req.query('clientId')
  return clientId === undefined || !isUuidV7(clientId)
    ? Promise.resolve(null)
    : hashToken(`${caller.tokenHash}\u0000${clientId}`)
}

/** Workers admit a socket with 101 and Node with 200; every refusal is a 4xx or 5xx. */
const ADMISSION_REFUSED = 400

/** Keep `work` running after the reply. Workers need `waitUntil`; Node runs the promise anyway. */
const afterResponse = (c: Context, work: Promise<void>): void => {
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    // Hono throws when the host passed no ExecutionContext, as on Node; `work` is already running.
  }
}

const NOT_SERVED = 'season is not served by this live endpoint'
const INVALID_CLIENT_ID = 'clientId must be a UUID'

export const createTelemetryLiveRoutes = (
  runtime: BackendRuntime,
  auth: AuthOptions,
  currentSeason: number,
  clientIpHeader?: string,
) => {
  const routes = new Hono()
  const presence = Services.get(runtime.context, PresenceService)
  const sql = Services.get(runtime.context, SqlStoreService)
  const recordSighting = accountSightings(sql, clientIpHeader)
  const liveSync = Services.get(runtime.context, LiveSyncService)
  const isServed = (c: Context): boolean =>
    parseWholeNumber(c.req.query('season')) === currentSeason

  const upgrade =
    (
      presence: boolean,
      connect: (c: Context, caller: Caller, protocol: 1 | 2) => Promise<Response>,
    ) =>
    async (c: Context) => {
      if (c.req.header('upgrade')?.toLowerCase() !== 'websocket')
        return c.json({ error: 'websocket upgrade required' }, 426)
      const credentials = liveAuthorization(
        c.req.header('sec-websocket-protocol'),
        c.req.header('authorization'),
        presence,
      )
      if (credentials === null) return c.json({ error: 'invalid websocket protocol' }, 400)
      return runBackendHttp(
        c,
        runtime,
        Effect.flatMap(authenticateRequest(credentials.authorization, auth, 'read'), (caller) =>
          isServed(c)
            ? Effect.promise(() => connect(c, caller, credentials.protocol))
            : Effect.succeed(c.json({ error: NOT_SERVED }, 404)),
        ),
        (response) => response,
      )
    }

  routes.get('/presence/online', requireScopeEffect(runtime, auth, 'read'), async (c) => {
    c.header('cache-control', 'no-store')
    if (!isServed(c)) return c.json({ error: NOT_SERVED }, 404)
    const surface = parseSurface(c.req.query('surface'), c.req.query('allianceId'))
    if (surface === null) return c.json({ error: 'invalid drawing surface' }, 400)
    return c.json({ online: await presence(currentSeason, surface).online() })
  })

  routes.get(
    '/presence',
    upgrade(true, async (c, caller) => {
      const surface = parseSurface(c.req.query('surface'), c.req.query('allianceId'))
      const painter = {
        wplaceUserId: parseWholeNumber(c.req.query('painterId')),
        displayName: c.req.query('painterName'),
      }
      if (surface === null || !isWorkIdentity(painter))
        return c.json({ error: 'invalid drawing surface or painter identity' }, 400)
      const clientHash = await clientHashOf(c, caller)
      if (clientHash === null) return c.json({ error: INVALID_CLIENT_ID }, 400)
      const browserHash = await hashToken(`browser\u0000${c.req.query('clientId')}`)
      const publisherId = c.req.query('publisherId')
      if (publisherId !== undefined && !isUuidV7(publisherId))
        return c.json({ error: 'publisherId must be a UUID' }, 400)
      const metricClient = metricClientOf(c)
      const clientVersion = clientVersionOf(c)
      // An account an administrator trusted by wplaceUserId (see admin-store.ts) connects as
      // admin even on a lesser token - but it still needs a real one (at least `report`), so a
      // stranger cannot claim someone else's wplaceUserId with no credential of their own.
      const credentialScope =
        !satisfiesScope(caller.scope, 'admin') &&
        satisfiesScope(caller.scope, 'report') &&
        isWplaceAdmin(await sql.listServerAdmins(), painter.wplaceUserId)
          ? 'admin'
          : caller.scope
      const response = await presence(currentSeason, surface).connect(
        {
          season: currentSeason,
          surface,
          painter,
          credentialScope,
          ...(credentialScope === caller.scope ? {} : { tokenScope: caller.scope }),
          tokenHash: caller.tokenHash,
          clientHash,
          browserHash,
          ...(publisherId === undefined ? {} : { publisherId }),
          ...(clientVersion === undefined ? {} : { clientVersion }),
          anonymous: isAnonymous(caller),
          revocable: caller.token !== null,
          metricClient: metricClient.client,
          metricClientVersion: metricClient.clientVersion,
        },
        c.req.raw,
      )
      // Only admitted sessions count, and moderation never holds up the handshake.
      if (response.status < ADMISSION_REFUSED)
        afterResponse(
          c,
          recordSighting(
            c.req.raw,
            { wplaceUserId: painter.wplaceUserId, displayName: painter.displayName, browserHash },
            millis(Date.now()),
          ).catch((error: unknown) =>
            // Database errors quote their bound values, which identify the painter.
            console.error(
              JSON.stringify({
                event: 'presence-sighting-failed',
                error: error instanceof Error ? error.name : typeof error,
              }),
            ),
          ),
        )
      return response
    }),
  )

  routes.get(
    '/live',
    upgrade(false, async (c, caller, protocol) => {
      const requestedScope = c.req.query('scope')
      const scope =
        requestedScope === 'public' || (requestedScope === 'admin' && caller.scope === 'admin')
          ? requestedScope
          : null
      if (scope === null) return c.json({ error: 'visibility scope mismatch' }, 403)
      const lastRevisionRaw = c.req.query('revision')
      const lastRevision = lastRevisionRaw === undefined ? null : parseWholeNumber(lastRevisionRaw)
      if (lastRevisionRaw !== undefined && lastRevision === null) {
        return c.json({ error: 'revision must be a non-negative integer' }, 400)
      }
      const anonymous = isAnonymous(caller)
      const clientHash = anonymous ? await clientHashOf(c, caller) : caller.tokenHash
      if (clientHash === null) return c.json({ error: INVALID_CLIENT_ID }, 400)
      // A browser banned from the server gets no live channel either; its tokens stay, as others
      // share them. Clients before 1.13 name their browser only when anonymous.
      const clientId = c.req.query('clientId')
      const browserHash =
        clientId !== undefined && isUuidV7(clientId)
          ? await hashToken(`browser\u0000${clientId}`)
          : undefined
      const metricClient = metricClientOf(c)
      return liveSync.connect(
        {
          season: currentSeason,
          scope,
          credentialScope: caller.scope,
          tokenHash: caller.tokenHash,
          clientHash,
          ...(browserHash === undefined ? {} : { browserHash }),
          anonymous,
          revocable: caller.token !== null,
          lastRevision,
          metricClient: metricClient.client,
          metricClientVersion: metricClient.clientVersion,
          protocol,
          stateVector: c.req.query('stateVector') === '1',
        },
        c.req.raw,
      )
    }),
  )

  return routes
}
