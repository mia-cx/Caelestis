import type { Millis } from '@caelestis/shared'
import type { AccountDeviceStore, AccountSighting, MachineInfo } from './store.js'

/** The server secret that keys IP hashes, so a leaked table can't be reversed by hashing every IP. */
const IP_SECRET = 'ip'

/** Longer header values are cut here, so one client can't fill a row. */
const MAX_HEADER_LENGTH = 512

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

const header = (headers: Headers, name: string): string | null =>
  headers.get(name)?.slice(0, MAX_HEADER_LENGTH) || null

/**
 * The client's IP from the header a trusted proxy sets, or null when the host names none.
 * `X-Forwarded-For` lists every hop; the trusted proxy appended the last one.
 */
export const clientIp = (headers: Headers, trustedHeader: string | undefined): string | null =>
  trustedHeader === undefined
    ? null
    : (headers.get(trustedHeader)?.split(',').at(-1)?.trim() ?? '') || null

const machineInfo = (headers: Headers): MachineInfo => ({
  userAgent: header(headers, 'user-agent'),
  acceptLanguage: header(headers, 'accept-language'),
  secChUa: header(headers, 'sec-ch-ua'),
  secChUaPlatform: header(headers, 'sec-ch-ua-platform'),
  secChUaMobile: header(headers, 'sec-ch-ua-mobile'),
})

/** HMAC-SHA256 of `ip` under `secret`, as lowercase hex. */
const hashIp = async (secret: string, ip: string): Promise<string> => {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(ip)))
}

/**
 * Records presence connections for moderators. `trustedIpHeader` names the header a trusted
 * proxy sets to the client's IP: `cf-connecting-ip` on Workers, the operator's choice on Node.
 */
export const accountSightings = (
  store: AccountDeviceStore,
  trustedIpHeader: string | undefined,
) => {
  let secret: Promise<string> | null = null
  const ipSecret = (): Promise<string> => {
    secret ??= store.serverSecret(IP_SECRET).catch((error: unknown) => {
      secret = null
      throw error
    })
    return secret
  }
  return async (
    request: Request,
    account: Pick<AccountSighting, 'wplaceUserId' | 'displayName' | 'browserHash'>,
    at: Millis,
  ): Promise<void> => {
    const ip = clientIp(request.headers, trustedIpHeader)
    await store.recordAccountSighting({
      ...account,
      ...machineInfo(request.headers),
      ipHash: ip === null ? null : await hashIp(await ipSecret(), ip),
      at,
    })
  }
}
