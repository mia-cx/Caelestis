import type { AccountDevice } from './store.js'

/**
 * What several accounts share, strongest evidence first: the same browser storage, the same
 * network, or only the same browser build, platform and language.
 */
export const LINK_KINDS = ['browser', 'ip', 'machine'] as const
export type LinkKind = (typeof LINK_KINDS)[number]

/** Accounts that share one browser, network, or machine description. */
export interface AccountLink {
  readonly kind: LinkKind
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

/** A device's headers as one line, or null when it sent no User-Agent to compare. */
const machineKey = (device: AccountDevice): string | null =>
  device.userAgent === null
    ? null
    : [
        device.userAgent,
        device.secChUa,
        device.secChUaPlatform,
        device.secChUaMobile,
        device.acceptLanguage,
      ]
        .filter((part) => part !== null)
        .join(' · ')

const keyOf: Record<LinkKind, (device: AccountDevice) => string | null> = {
  browser: (device) => device.browserHash,
  ip: (device) => device.ipHash,
  machine: machineKey,
}

/**
 * Every account with its devices, most recently seen first, and every browser, network and
 * machine description two or more of them share, largest group first within each kind.
 */
export const linkAccounts = (
  devices: readonly AccountDevice[],
): { accounts: AccountSummary[]; links: AccountLink[] } => {
  const accounts = new Map<number, AccountDevice[]>()
  for (const device of devices) {
    const held = accounts.get(device.wplaceUserId)
    if (held === undefined) accounts.set(device.wplaceUserId, [device])
    else held.push(device)
  }
  const links = LINK_KINDS.flatMap((kind) => {
    const shared = new Map<string, Set<number>>()
    for (const device of devices) {
      const key = keyOf[kind](device)
      if (key === null) continue
      const ids = shared.get(key) ?? new Set()
      shared.set(key, ids.add(device.wplaceUserId))
    }
    return [...shared]
      .filter(([, ids]) => ids.size > 1)
      .map(([key, ids]) => ({ kind, key, wplaceUserIds: [...ids] }))
      .sort((a, b) => b.wplaceUserIds.length - a.wplaceUserIds.length)
  })
  return {
    // `devices` arrives newest first, so each account's first device names it and orders it.
    accounts: [...accounts].map(([wplaceUserId, owned]) => ({
      wplaceUserId,
      displayName: owned[0]?.displayName ?? '',
      devices: owned,
    })),
    links,
  }
}
