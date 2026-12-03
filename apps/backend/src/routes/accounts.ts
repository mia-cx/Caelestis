import { Context as Services } from 'effect'
import { Hono } from 'hono'
import { linkAccounts } from '../moderation/links.js'
import { type BackendRuntime, SqlStoreService } from '../runtime/backend-runtime.js'

/**
 * Moderation: which Wplace accounts connected presence from the same browser, network, or machine
 * description in the last 30 days, and every account's devices.
 */
export const createAccountRoutes = (runtime: BackendRuntime) => {
  const store = Services.get(runtime.context, SqlStoreService)
  return new Hono().get('/', async (c) => {
    c.header('cache-control', 'no-store')
    return c.json(linkAccounts(await store.listAccountDevices()))
  })
}
