import { millis, type WplaceUserId } from '@caelestis/shared'
import { eq, sql } from 'drizzle-orm'
import { RelationalStore } from '../adapters/relational-store.js'
import { presenceBans } from '../db/schema.js'

/**
 * A painter an administrator banned: their Wplace account and every browser it connected from when
 * banned, by `browserHash`, so neither connects again where the ban holds.
 */
export interface StoredPresenceBan {
  readonly wplaceUserId: WplaceUserId
  /** Their Wplace name when banned. */
  readonly displayName: string
  /** When they were banned, in epoch milliseconds. */
  readonly at: number
  readonly browsers: readonly string[]
}

/** Server-wide bans: every room, surface and season of the server keeps these painters out. */
export interface PresenceBanStore {
  listServerBans(): Promise<readonly StoredPresenceBan[]>
  /** Store `ban`, replacing any earlier ban of the same account. */
  writeServerBan(ban: StoredPresenceBan): Promise<void>
  deleteServerBan(wplaceUserId: WplaceUserId): Promise<void>
}

/** The browser hashes in `browsers`; anything else is dropped, never matched. */
export const browserHashes = (browsers: unknown): string[] =>
  Array.isArray(browsers) ? browsers.filter((hash): hash is string => typeof hash === 'string') : []

export class RelationalPresenceBanStore extends RelationalStore implements PresenceBanStore {
  async listServerBans(): Promise<readonly StoredPresenceBan[]> {
    const rows = await this.database.select().from(presenceBans)
    return rows.map((row) => ({
      wplaceUserId: row.wplaceUserId,
      displayName: row.displayName,
      at: row.bannedAtMs,
      browsers: browserHashes(JSON.parse(row.browsers)),
    }))
  }

  async writeServerBan(ban: StoredPresenceBan): Promise<void> {
    const values = {
      displayName: ban.displayName,
      bannedAtMs: millis(ban.at),
      browsers: JSON.stringify(ban.browsers),
    }
    await this.database
      .insert(presenceBans)
      .values({ wplaceUserId: ban.wplaceUserId, ...values })
      .onConflictDoUpdate({
        target: [sql`${sql.identifier(presenceBans.wplaceUserId.name)}`],
        set: values,
      })
  }

  async deleteServerBan(wplaceUserId: WplaceUserId): Promise<void> {
    await this.database.delete(presenceBans).where(eq(presenceBans.wplaceUserId, wplaceUserId))
  }
}
