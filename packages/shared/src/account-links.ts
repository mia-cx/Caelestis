import type { Millis } from './time.js'

/** Every presence connection one Wplace account made from one browser on one network. */
export interface AccountDevice {
  readonly wplaceUserId: number
  readonly displayName: string
  /** The browser's client id hashed without its credential. */
  readonly browserHash: string
  /** The server's keyed hash of the client IP, or null when the host could not tell the IP. */
  readonly ipHash: string | null
  readonly userAgent: string | null
  readonly acceptLanguage: string | null
  readonly secChUa: string | null
  readonly secChUaPlatform: string | null
  readonly secChUaMobile: string | null
  readonly firstSeen: Millis
  readonly lastSeen: Millis
  readonly connections: number
}

/**
 * What several accounts share, strongest evidence first: the same browser storage, the same
 * network, or only the same browser build, platform and language.
 */
export const ACCOUNT_LINK_KINDS = ['browser', 'ip', 'machine'] as const
export type AccountLinkKind = (typeof ACCOUNT_LINK_KINDS)[number]

/** Accounts that share one browser, network, or machine description. */
export interface AccountLink {
  readonly kind: AccountLinkKind
  /** The shared browser hash, IP hash, or machine description. */
  readonly key: string
  readonly wplaceUserIds: readonly number[]
}

/** One account and every device it connected from, newest first. */
export interface AccountSummary {
  readonly wplaceUserId: number
  /** The name it used most recently. */
  readonly displayName: string
  readonly devices: readonly AccountDevice[]
}

/** `GET /admin/accounts`: the last 30 days of presence connections, for moderators. */
export interface LinkedAccountsResponse {
  /** Most recently seen first. */
  readonly accounts: readonly AccountSummary[]
  /** By kind in `ACCOUNT_LINK_KINDS` order, largest group first within each kind. */
  readonly links: readonly AccountLink[]
}
