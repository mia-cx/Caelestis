import { millis, type Scope, satisfiesScope, type WplaceUserId } from '@caelestis/shared'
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

/** A ban to add: the account, and the browser it connected from when one is known. */
export interface NewServerBan extends Omit<StoredPresenceBan, 'browsers'> {
  readonly browserHash?: string
}

/** Server-wide bans:every room, surface and season of the server keeps these painters out. */
export interface PresenceBanStore {
  listServerBans(): Promise<readonly StoredPresenceBan[]>
  /** Ban an account, or add `browserHash` to its ban, keeping an earlier ban's name and time. */
  addServerBan(ban: NewServerBan): Promise<void>
  deleteServerBan(wplaceUserId: WplaceUserId): Promise<void>
}

/** Close code and reason for a socket whose painter or browser was banned. */
export const BANNED_CLOSE = 4003
export const BANNED_REASON = 'banned from this server'

/** Whether `bans` cover a live connection's browser. An administrator's credential never is. */
export const isBrowserBanned = (
  bans: readonly StoredPresenceBan[],
  { browserHash, credentialScope }: { browserHash?: string; credentialScope?: Scope },
): boolean =>
  browserHash !== undefined &&
  !satisfiesScope(credentialScope ?? 'read', 'admin') &&
  bans.some(({ browsers }) => browsers.includes(browserHash))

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

  async addServerBan({ browserHash, ...ban }: NewServerBan): Promise<void> {
    const browsers = presenceBans.browsers
    const quoted = JSON.stringify(browserHash ?? '')
    // One statement, so bans of the same account from two rooms at once keep both browsers.
    const appended =
      this.client.dialect === 'postgres'
        ? sql`CASE WHEN strpos(${browsers}, ${quoted}) > 0 THEN ${browsers} ELSE (${browsers}::jsonb || jsonb_build_array(${browserHash}::text))::text END`
        : this.client.dialect === 'mariadb'
          ? sql`IF(LOCATE(${quoted}, ${browsers}) > 0, ${browsers}, JSON_ARRAY_APPEND(${browsers}, '$', ${browserHash}))`
          : sql`CASE WHEN instr(${browsers}, ${quoted}) > 0 THEN ${browsers} ELSE json_insert(${browsers}, '$[#]', ${browserHash}) END`
    await this.database
      .insert(presenceBans)
      .values({
        wplaceUserId: ban.wplaceUserId,
        displayName: ban.displayName,
        bannedAtMs: millis(ban.at),
        browsers: JSON.stringify(browserHash === undefined ? [] : [browserHash]),
      })
      .onConflictDoUpdate({
        target: [sql`${sql.identifier(presenceBans.wplaceUserId.name)}`],
        set: { browsers: browserHash === undefined ? sql`${browsers}` : appended },
      })
  }

  async deleteServerBan(wplaceUserId: WplaceUserId): Promise<void> {
    await this.database.delete(presenceBans).where(eq(presenceBans.wplaceUserId, wplaceUserId))
  }
}
