import type { Millis } from '@caelestis/shared'

/** How long a device row lives after its last connection. */
export const ACCOUNT_DEVICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000

/** What a browser sends about itself unprompted; null for a header it did not send. */
export interface MachineInfo {
  readonly userAgent: string | null
  readonly acceptLanguage: string | null
  readonly secChUa: string | null
  readonly secChUaPlatform: string | null
  readonly secChUaMobile: string | null
}

/** One presence connection by one Wplace account. */
export interface AccountSighting extends MachineInfo {
  readonly wplaceUserId: number
  readonly displayName: string
  readonly browserHash: string
  /** The keyed hash of the client IP, or null when the host could not tell the IP. */
  readonly ipHash: string | null
  readonly at: Millis
}

/** Every connection one account made from one browser on one network, folded together. */
export interface AccountDevice extends Omit<AccountSighting, 'at'> {
  readonly firstSeen: Millis
  readonly lastSeen: Millis
  readonly connections: number
}

export interface AccountDeviceStore {
  /** Add a connection to its device row, creating the row on first sight. */
  recordAccountSighting(sighting: AccountSighting): Promise<void>
  /** Every device row, newest connection first. */
  listAccountDevices(): Promise<AccountDevice[]>
  /** Delete device rows last seen before `before`. */
  pruneAccountDevices(before: Millis): Promise<void>
  /** This server's own secret of this name: random, made on first read, never exported. */
  serverSecret(name: string): Promise<string>
}
