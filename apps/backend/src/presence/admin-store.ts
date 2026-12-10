import type { Millis, WplaceUserId } from '@caelestis/shared'
import { eq, sql } from 'drizzle-orm'
import { RelationalStore } from '../adapters/relational-store.js'
import { presenceAdmins } from '../db/schema.js'

/** A Wplace account an administrator trusted with `admin` scope by identity, not by token. */
export interface StoredPresenceAdmin {
  readonly wplaceUserId: WplaceUserId
  /** Their Wplace name when trusted. */
  readonly displayName: string
  /** When they were trusted, in epoch milliseconds. */
  readonly at: number
}

/**
 * The mirror image of `PresenceBanStore`: instead of keeping accounts out, it lets a presence
 * connection whose self-reported `wplaceUserId` is here carry `admin` scope on top of whatever its
 * own token already grants. A credential is still required to connect at all - see
 * `isWplaceAdmin`'s caller.
 */
export interface PresenceAdminStore {
  listServerAdmins(): Promise<readonly StoredPresenceAdmin[]>
  addServerAdmin(admin: StoredPresenceAdmin): Promise<void>
  deleteServerAdmin(wplaceUserId: WplaceUserId): Promise<void>
}

/** Whether `wplaceUserId` is on `admins` - the connection still needs its own real credential. */
export const isWplaceAdmin = (
  admins: readonly StoredPresenceAdmin[],
  wplaceUserId: WplaceUserId,
): boolean => admins.some((admin) => admin.wplaceUserId === wplaceUserId)

export class RelationalPresenceAdminStore extends RelationalStore implements PresenceAdminStore {
  async listServerAdmins(): Promise<readonly StoredPresenceAdmin[]> {
    const rows = await this.database.select().from(presenceAdmins)
    return rows.map((row) => ({
      wplaceUserId: row.wplaceUserId,
      displayName: row.displayName,
      at: row.trustedAtMs,
    }))
  }

  async addServerAdmin({ wplaceUserId, displayName, at }: StoredPresenceAdmin): Promise<void> {
    await this.database
      .insert(presenceAdmins)
      .values({ wplaceUserId, displayName, trustedAtMs: at as Millis })
      .onConflictDoUpdate({
        target: [sql`${sql.identifier(presenceAdmins.wplaceUserId.name)}`],
        set: { displayName, trustedAtMs: at as Millis },
      })
  }

  async deleteServerAdmin(wplaceUserId: WplaceUserId): Promise<void> {
    await this.database.delete(presenceAdmins).where(eq(presenceAdmins.wplaceUserId, wplaceUserId))
  }
}
