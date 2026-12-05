import type { AccountDevice, Millis } from '@caelestis/shared'
import { desc, eq, lt, sql } from 'drizzle-orm'
import { RelationalStore } from '../adapters/relational-store.js'
import { accountDevices, serverSecrets } from '../db/schema.js'
import type { AccountDeviceStore, AccountSighting } from './store.js'

/** The stored IP hash for a sighting whose IP is unknown; the primary key cannot hold NULL. */
const UNKNOWN_IP = ''

const SECRET_BYTES = 32

export class RelationalAccountDeviceStore extends RelationalStore implements AccountDeviceStore {
  async recordAccountSighting(sighting: AccountSighting): Promise<void> {
    const machine = {
      displayName: sighting.displayName,
      userAgent: sighting.userAgent,
      acceptLanguage: sighting.acceptLanguage,
      secChUa: sighting.secChUa,
      secChUaPlatform: sighting.secChUaPlatform,
      secChUaMobile: sighting.secChUaMobile,
    }
    await this.database
      .insert(accountDevices)
      .values({
        wplaceUserId: sighting.wplaceUserId,
        browserHash: sighting.browserHash,
        ipHash: sighting.ipHash ?? UNKNOWN_IP,
        ...machine,
        firstSeenMs: sighting.at,
        lastSeenMs: sighting.at,
        connections: 1,
      })
      .onConflictDoUpdate({
        target: [
          accountDevices.wplaceUserId,
          accountDevices.browserHash,
          accountDevices.ipHash,
        ].map((column) => sql`${sql.identifier(column.name)}`),
        set: {
          ...machine,
          lastSeenMs: sighting.at,
          connections: sql`${accountDevices.connections} + 1`,
        },
      })
  }

  async listAccountDevices(): Promise<AccountDevice[]> {
    const rows = await this.database
      .select()
      .from(accountDevices)
      .orderBy(desc(accountDevices.lastSeenMs))
    return rows.map(({ ipHash, firstSeenMs, lastSeenMs, ...row }) => ({
      ...row,
      ipHash: ipHash === UNKNOWN_IP ? null : ipHash,
      firstSeen: firstSeenMs,
      lastSeen: lastSeenMs,
    }))
  }

  async pruneAccountDevices(before: Millis): Promise<void> {
    await this.database.delete(accountDevices).where(lt(accountDevices.lastSeenMs, before))
  }

  async serverSecret(name: string): Promise<string> {
    const value = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(SECRET_BYTES))))
    // Two first reads race to one row: whichever insert lands, both read it back.
    await this.database.insert(serverSecrets).values({ name, value }).onConflictDoNothing()
    const rows = await this.database
      .select({ value: serverSecrets.value })
      .from(serverSecrets)
      .where(eq(serverSecrets.name, name))
    const stored = rows[0]
    if (stored === undefined) throw new Error(`server secret ${name} was not stored`)
    return stored.value
  }
}
