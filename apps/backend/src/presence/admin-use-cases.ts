import type { WplaceUserId } from '@caelestis/shared'
import { Effect } from 'effect'
import { SqlStoreService } from '../runtime/backend-runtime.js'
import { storage } from '../runtime/errors.js'
import type { StoredPresenceAdmin } from './admin-store.js'

/** Trust a Wplace account with `admin` scope by identity. Trusting one already trusted updates it. */
export const addServerAdmin = (admin: StoredPresenceAdmin) =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    yield* storage('addServerAdmin', () => sql.addServerAdmin(admin))
    return admin
  })

/** Every trusted account, in no particular order - the list is expected to stay short. */
export const listServerAdmins = () =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    const admins = yield* storage('listServerAdmins', () => sql.listServerAdmins())
    return { admins }
  })

/** Untrust an account. Absence is already untrusted, so this succeeds either way. */
export const deleteServerAdmin = (wplaceUserId: WplaceUserId) =>
  Effect.gen(function* () {
    const sql = yield* SqlStoreService
    yield* storage('deleteServerAdmin', () => sql.deleteServerAdmin(wplaceUserId))
  })
