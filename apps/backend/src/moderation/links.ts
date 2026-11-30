import {
  ACCOUNT_LINK_KINDS,
  type AccountDevice,
  type AccountLink,
  type AccountLinkKind,
  type AccountSummary,
  type LinkedAccountsResponse,
} from '@caelestis/shared'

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

const keyOf: Record<AccountLinkKind, (device: AccountDevice) => string | null> = {
  browser: (device) => device.browserHash,
  ip: (device) => device.ipHash,
  machine: machineKey,
}

/**
 * Every account with its devices, and every browser, network and machine description two or more
 * of them share. `devices` must arrive newest first.
 */
export const linkAccounts = (devices: readonly AccountDevice[]): LinkedAccountsResponse => {
  const accounts = new Map<number, AccountDevice[]>()
  for (const device of devices) {
    const held = accounts.get(device.wplaceUserId)
    if (held === undefined) accounts.set(device.wplaceUserId, [device])
    else held.push(device)
  }
  const links = ACCOUNT_LINK_KINDS.flatMap((kind): AccountLink[] => {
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
    // Each account's first device is its newest, so it names the account and orders the list.
    accounts: [...accounts].map(
      ([wplaceUserId, owned]): AccountSummary => ({
        wplaceUserId,
        displayName: owned[0]?.displayName ?? '',
        devices: owned,
      }),
    ),
    links,
  }
}
