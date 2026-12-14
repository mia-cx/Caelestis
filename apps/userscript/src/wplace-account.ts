import {
  isRecord,
  type PainterIdentity,
  TRANSPARENT_INDEX,
  WPLACE_PALETTE,
} from '@caelestis/shared'
import { count, log, warn } from './debug.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { nextPixelObservation } from './pixel-observation.js'
import { discardResponseBody } from './response.js'
import { forgetCharges, observeCharges, observeChargesSignedOut } from './wplace-charges.js'
import { observePixelsPainted, observeSignedOut } from './wplace-level.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/**
 * What wplace knows about the signed-in user.
 *
 * `/me` returns `extraColorsBitmap`, a mask over the *premium* colours in palette order — bit 0 is
 * the first premium entry, not palette index 0. Free colours are not in the mask because everyone
 * has them.
 *
 * This is what makes the "Owned" colour preset mean anything. Without it the preset can only guess,
 * which is worse than not offering it.
 */

let owned: ReadonlySet<number> | null = null
let identity: PainterIdentity | null = null
let identityUnavailable = false
let lastAttemptAt: number | null = null
let loading: Promise<void> | null = null
const ACCOUNT_TIMEOUT_MS = 10_000
const ACCOUNT_JSON_BYTES = 16 * 1024

const readBoundedJson = async (response: Response): Promise<unknown> => {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > ACCOUNT_JSON_BYTES) {
    await discardResponseBody(response)
    throw new RangeError(`response exceeds ${ACCOUNT_JSON_BYTES} bytes`)
  }
  if (response.body === null) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > ACCOUNT_JSON_BYTES) {
        await reader.cancel()
        throw new RangeError(`response exceeds ${ACCOUNT_JSON_BYTES} bytes`)
      }
      text += decoder.decode(part.value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  return text === '' ? null : JSON.parse(text)
}

const premiumIndices = (): readonly number[] =>
  WPLACE_PALETTE.filter(
    (colour) => colour.kind === 'premium' && colour.index !== TRANSPARENT_INDEX,
  ).map((colour) => colour.index)

/** Re-read `/me` when colour settings are shown, while respecting the shared negative cache. */
export const refreshAccount = (rerender?: () => void): void => {
  const before = owned
  void loadAccount(30_000).then(() => {
    if (owned === before || rerender === undefined) return
    try {
      rerender()
    } catch (error) {
      warn('account refresh callback failed', String(error))
    }
  })
}

/** Palette indices this account can place, or null when we have not been able to ask. */
export const ownedColours = (): ReadonlySet<number> | null => owned

/** Public wplace identity used only for opted-in template-area telemetry. */
export const accountIdentity = (): PainterIdentity | null => identity

/** Whether Wplace definitively rejected or omitted the identity, rather than a request failing. */
export const accountIdentityKnownUnavailable = (): boolean => identityUnavailable

const replaceIdentity = (next: PainterIdentity | null): void => {
  identity = next
  identityUnavailable = next === null
}

const ownedFrom = (mask: unknown): ReadonlySet<number> | null => {
  if (
    typeof mask !== 'number' ||
    !Number.isSafeInteger(mask) ||
    (mask !== -1 && (mask < 0 || mask > 0xffff_ffff))
  )
    return null
  const set = new Set<number>()
  // -1 is all bits set, which is how wplace says "everything".
  premiumIndices().forEach((paletteIndex, bit) => {
    if (mask === -1 || (mask & (1 << bit)) !== 0) set.add(paletteIndex)
  })
  log('owned colours read from /me', { premium: set.size, mask })
  return set
}

/**
 * Take in one `/me` reading, ours or Wplace's own: the body, or null when Wplace refused the
 * account (signed out) or the body was unreadable. `requested` and `arrived` are where the read's
 * request and its response's arrival fall in the page's event order, each taken as it happened.
 */
const applyMe = (body: unknown, requested: number, arrived: number): void => {
  if (!isRecord(body)) {
    owned = null
    replaceIdentity(null)
    observeChargesSignedOut()
    observeSignedOut()
    return
  }
  const { id, name } = body
  const userId = Number.isSafeInteger(id) && Number(id) >= 0 ? Number(id) : null
  if (!observeCharges(body.charges, Date.now(), requested, userId)) forgetCharges()
  observePixelsPainted(body.pixelsPainted, arrived, userId)
  replaceIdentity(
    userId !== null && typeof name === 'string' && name.length > 0 && name.length <= 256
      ? { wplaceUserId: userId, displayName: name }
      : null,
  )
  owned = ownedFrom(body.extraColorsBitmap)
}

const isSignedOut = (response: Response): boolean =>
  response.status === 401 || response.status === 403

const fetchAccount = async (): Promise<void> => {
  identityUnavailable = false
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(new Error('request timed out')),
    ACCOUNT_TIMEOUT_MS,
  )
  try {
    const requested = nextPixelObservation()
    const response = await fetch(`${BACKEND_ORIGIN}/me`, {
      credentials: 'include',
      signal: controller.signal,
    })
    const arrived = nextPixelObservation()
    if (!response.ok) {
      if (isSignedOut(response)) applyMe(null, requested, arrived)
      log(`/me said ${response.status}; owned colours unavailable`)
      return
    }
    applyMe(await readBoundedJson(response), requested, arrived)
  } catch (error) {
    // Signed out, offline, or blocked. The preset simply stays unavailable.
    warn('could not read /me', String(error))
  } finally {
    clearTimeout(timeout)
    lastAttemptAt = Date.now()
  }
}

export const loadAccount = async (maxAgeMs = 60_000): Promise<void> => {
  if (lastAttemptAt !== null && Date.now() - lastAttemptAt < maxAgeMs) return
  if (loading !== null) return loading
  loading = fetchAccount().finally(() => {
    loading = null
  })
  return loading
}

const accountRoute: RequestRoute = (request) => {
  if (request.url.origin !== BACKEND_ORIGIN || request.url.pathname !== '/me') return undefined
  if (!request.isGet()) return undefined
  // Routes run before the request is sent.
  const requested = nextPixelObservation()
  return {
    response: (response) => {
      const arrived = nextPixelObservation()
      if (response.ok) {
        void response
          .clone()
          .json()
          .then((body) => applyMe(body, requested, arrived))
          .catch(() => count('telemetry:account-response-unreadable'))
      } else if (isSignedOut(response)) {
        applyMe(null, requested, arrived)
      }
      return response
    },
  }
}

/** Follow Wplace's own `/me` reads, which the userscript's fetch never sees. */
export const observeAccountReads = (): void => {
  observePageRequests(accountRoute)
}
