// Web Push from the Worker with WebCrypto: payloads encrypted as aes128gcm (RFC 8291) and
// signed for the push service with VAPID (RFC 8292).
import { env } from 'cloudflare:workers'

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. */
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }

/** What a notification shows. */
export type Message = { title: string; body: string }

/** The browsers' push services, so the Worker posts to no other host: Chrome's (FCM, and
 * jmt17.google.com for older registrations), Firefox's, Safari's and Edge's (WNS). */
const PUSH_SERVICES =
  /^(fcm\.googleapis\.com|jmt17\.google\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/
/** Keeps a subscription inside KV's 1024 bytes of metadata, where it is stored. */
const MAX_ENDPOINT = 800
/** Who push services contact about the museum's notifications (the VAPID `sub`). */
const CONTACT = 'https://wplace.museum'
/** How long a push service holds a notification for a browser that is offline: a day. */
const TTL_S = 86_400
/** How long the VAPID signature is good for, inside the 24 hours push services allow. */
const VAPID_LIFETIME_S = 12 * 3600
/** The one record a payload is sent in; push services take bodies up to 4096 bytes. */
const RECORD_SIZE = 4096
/** The length of a subscription's authentication secret. */
const AUTH_BYTES = 16
/** A key as browsers send it, short enough for any real key. */
const BASE64URL = /^[A-Za-z0-9_-]{1,100}$/

const text = new TextEncoder()

const fromBase64url = (value: string) =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))

const toBase64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

/**
 * A subscription from a visitor's browser, or `undefined` when it isn't one to a push service
 * with keys a push can be encrypted for: a P-256 point and a 16-byte secret.
 */
export async function parseSubscription(value: unknown): Promise<Subscription | undefined> {
  if (typeof value !== 'object' || value === null) return
  const { endpoint, keys } = value as Partial<Record<keyof Subscription, unknown>>
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT || !URL.canParse(endpoint))
    return
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.port || !PUSH_SERVICES.test(url.hostname)) return
  if (typeof keys !== 'object' || keys === null) return
  const { p256dh, auth } = keys as Record<string, unknown>
  // Unpadded base64url only: atob would also take spaces, which pad the stored metadata.
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return
  if (!BASE64URL.test(p256dh) || !BASE64URL.test(auth)) return
  try {
    if (fromBase64url(auth).length !== AUTH_BYTES) return
    const ecdh = { name: 'ECDH', namedCurve: 'P-256' }
    await crypto.subtle.importKey('raw', fromBase64url(p256dh), ecdh, false, [])
  } catch {
    // Not base64url, or not a point on the curve.
    return
  }
  return { endpoint, keys: { p256dh, auth } }
}

/** The SHA-256 of `value`, in hex. */
export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', text.encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Subscriptions are keyed by their endpoint's hash, so unsubscribing needs only the endpoint. */
export async function store(subscription: Subscription): Promise<void> {
  await env.PUSH.put(await sha256(subscription.endpoint), '', { metadata: subscription })
}

export async function remove(endpoint: string): Promise<void> {
  await env.PUSH.delete(await sha256(endpoint))
}

/** The VAPID public key subscriptions are made with: the private key's point, uncompressed. */
export function publicKey(): Uint8Array<ArrayBuffer> {
  const { x = '', y = '' } = JSON.parse(env.VAPID_PRIVATE_KEY) as JsonWebKey
  return concat(new Uint8Array([0x04]), fromBase64url(x), fromBase64url(y))
}

type Outcome = 'sent' | 'failed' | 'gone'

/**
 * Pushes `message` to every subscription and waits until each push service has answered.
 * Subscriptions a push service no longer knows (404 or 410) are deleted.
 */
export async function notifyAll(message: Message): Promise<Record<Outcome, number>> {
  const counts = { sent: 0, failed: 0, gone: 0 }
  const payload = text.encode(JSON.stringify(message))
  let cursor: string | undefined
  do {
    const page = await env.PUSH.list<Subscription>({ cursor })
    const outcomes = await Promise.all(
      page.keys.map(({ name, metadata }) => (metadata ? push(name, metadata, payload) : 'failed')),
    )
    for (const outcome of outcomes) counts[outcome]++
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return counts
}

async function push(
  key: string,
  subscription: Subscription,
  payload: Uint8Array,
): Promise<Outcome> {
  const service = new URL(subscription.endpoint)
  try {
    const response = await fetch(service, {
      method: 'POST',
      headers: {
        authorization: await vapid(service.origin),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(TTL_S),
      },
      body: await encrypt(payload, subscription.keys),
      // Push services answer directly; a redirect would lead off the checked host.
      redirect: 'manual',
    })
    if (response.ok) return 'sent'
    if (response.status === 404 || response.status === 410) {
      await env.PUSH.delete(key)
      return 'gone'
    }
    console.error(`push to ${service.host}: ${response.status} ${await response.text()}`)
  } catch (error) {
    console.error(`push to ${service.host}:`, error)
  }
  return 'failed'
}

/** The `Authorization` header that tells the push service at `audience` the museum sent it. */
async function vapid(audience: string): Promise<string> {
  const json = (value: object) => toBase64url(text.encode(JSON.stringify(value)))
  const exp = Math.floor(Date.now() / 1000) + VAPID_LIFETIME_S
  const unsigned = `${json({ typ: 'JWT', alg: 'ES256' })}.${json({ aud: audience, exp, sub: CONTACT })}`
  const key = await crypto.subtle.importKey(
    'jwk',
    JSON.parse(env.VAPID_PRIVATE_KEY),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    text.encode(unsigned),
  )
  return `vapid t=${unsigned}.${toBase64url(new Uint8Array(signature))}, k=${toBase64url(publicKey())}`
}

/** `payload` encrypted for the browser holding `keys`, as one aes128gcm record (RFC 8291). */
async function encrypt(
  payload: Uint8Array,
  keys: Subscription['keys'],
): Promise<Uint8Array<ArrayBuffer>> {
  const browserKey = fromBase64url(keys.p256dh)
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' }
  const local = (await crypto.subtle.generateKey(ecdh, true, ['deriveBits'])) as CryptoKeyPair
  const localKey = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey))
  const browser = await crypto.subtle.importKey('raw', browserKey, ecdh, false, [])
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: browser },
    local.privateKey,
    256,
  )

  const hkdf = async (salt: BufferSource, secret: BufferSource, info: BufferSource, bits: number) =>
    crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']),
      bits,
    )
  const label = (name: string) => text.encode(`${name}\0`)
  const ikm = await hkdf(
    fromBase64url(keys.auth),
    shared,
    concat(label('WebPush: info'), browserKey, localKey),
    256,
  )
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, label('Content-Encoding: aes128gcm'), 128)
  const nonce = await hkdf(salt, ikm, label('Content-Encoding: nonce'), 96)

  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 2 marks the last record, unpadded.
  const record = concat(payload, new Uint8Array([2]))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, record)
  const header = new Uint8Array(21)
  header.set(salt)
  new DataView(header.buffer).setUint32(16, RECORD_SIZE)
  header[20] = localKey.length
  return concat(header, localKey, new Uint8Array(sealed))
}
