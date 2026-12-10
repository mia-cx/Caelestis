import { Hono } from 'hono'
import {
  addServerAdmin,
  deleteServerAdmin,
  listServerAdmins,
} from '../presence/admin-use-cases.js'
import type { BackendRuntime } from '../runtime/backend-runtime.js'
import { runBackendHttp } from '../runtime/hono.js'
import { INVALID_NAME, isName, jsonObject, wholeNumber } from './params.js'

const INVALID_WPLACE_USER_ID = 'wplaceUserId must be a non-negative integer'

/**
 * Admin-by-identity administration, admin-only throughout, the same way `tokens.ts` is: a trusted
 * `wplaceUserId` grants `admin` scope to whichever connection reports it (see
 * routes/telemetry-live.ts), so only an existing admin may add or remove one.
 */
export const createPresenceAdminRoutes = (runtime: BackendRuntime) => {
  const routes = new Hono()

  routes.post('/', async (c) => {
    const body = await jsonObject(c)
    if (body === null) return c.json({ error: 'invalid body' }, 400)
    const { wplaceUserId, displayName } = body
    const id = wholeNumber(wplaceUserId)
    if (id === null) return c.json({ error: INVALID_WPLACE_USER_ID }, 400)
    if (!isName(displayName)) return c.json({ error: INVALID_NAME }, 400)

    return runBackendHttp(
      c,
      runtime,
      addServerAdmin({ wplaceUserId: id, displayName, at: Date.now() }),
      (trusted) => c.json(trusted, 201),
    )
  })

  routes.get('/', async (c) => runBackendHttp(c, runtime, listServerAdmins(), (page) => c.json(page)))

  routes.delete('/:wplaceUserId', async (c) => {
    const id = wholeNumber(c.req.param('wplaceUserId'))
    if (id === null) return c.json({ error: INVALID_WPLACE_USER_ID }, 400)
    // 204 either way, like tokens.ts's revoke - a retry after a lost response still succeeds.
    return runBackendHttp(c, runtime, deleteServerAdmin(id), () => c.body(null, 204))
  })

  return routes
}
