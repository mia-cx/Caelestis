import { env } from 'cloudflare:workers'
import { createECDH, randomBytes } from 'node:crypto'
import { decrypt } from 'http_ece'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as subscriptions from '../push/+server.ts'
import { POST } from './+server.ts'

const TOKEN = 'watcher-token'

/** KV as the Worker uses it: keys with metadata, listed in pages. */
function memoryKv() {
  const entries = new Map<string, unknown>()
  return {
    put: async (key: string, _value: string, { metadata }: { metadata?: unknown } = {}) =>
      void entries.set(key, metadata),
    delete: async (key: string) => void entries.delete(key),
    list: async () => ({
      keys: [...entries].map(([name, metadata]) => ({ name, metadata })),
      list_complete: true as const,
      cacheStatus: null,
    }),
  }
}

/** A browser's push keys and the subscription it sends the museum. */
function browser(endpoint: string) {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16).toString('base64url')
  const subscription = { endpoint, keys: { p256dh: ecdh.getPublicKey('base64url'), auth } }
  /** What this browser reads from a push to it. */
  const read = (body: Uint8Array) =>
    JSON.parse(
      decrypt(Buffer.from(body), {
        version: 'aes128gcm',
        privateKey: ecdh,
        authSecret: auth,
      }).toString(),
    )
  return { subscription, read }
}

const call = <T extends (event: never) => unknown>(handler: T, init: RequestInit = {}) =>
  handler({
    request: new Request('https://wplace.museum/api', init),
  } as Parameters<T>[0]) as ReturnType<T>

const subscribe = (subscription: object) =>
  call(subscriptions.PUT, { method: 'PUT', body: JSON.stringify(subscription) })

const notify = (authorization: string | undefined, message = { title: 'Event', body: 'Soon' }) =>
  call(POST, {
    method: 'POST',
    headers: authorization ? { authorization } : {},
    body: JSON.stringify(message),
  })

/** What each push service was sent, by endpoint, and how it answers. */
let pushed: { endpoint: string; headers: Headers; body: Uint8Array }[]
let answer: (endpoint: string) => number

beforeEach(async () => {
  const vapid = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair
  Object.assign(env, {
    PUSH: memoryKv(),
    NOTIFY_TOKEN: TOKEN,
    VAPID_PRIVATE_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)),
  })
  pushed = []
  answer = () => 201
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    pushed.push({
      endpoint: url.href,
      headers: new Headers(init.headers),
      body: init.body as Uint8Array,
    })
    return new Response(null, { status: answer(url.href) })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('notifying subscribed browsers', () => {
  it('pushes the message to every browser, readable only with its own keys', async () => {
    const chrome = browser('https://fcm.googleapis.com/fcm/send/chrome')
    const firefox = browser('https://updates.push.services.mozilla.com/wpush/v2/firefox')
    await subscribe(chrome.subscription)
    await subscribe(firefox.subscription)

    const response = await notify(`Bearer ${TOKEN}`, { title: 'Halloween', body: 'Rewards ready' })

    expect(await response.json()).toEqual({ sent: 2, failed: 0, gone: 0 })
    const to = (endpoint: string) => pushed.find((push) => push.endpoint === endpoint)!
    expect(chrome.read(to(chrome.subscription.endpoint).body)).toEqual({
      title: 'Halloween',
      body: 'Rewards ready',
    })
    expect(firefox.read(to(firefox.subscription.endpoint).body)).toEqual({
      title: 'Halloween',
      body: 'Rewards ready',
    })
  })

  it('signs each push with the key browsers subscribe with, for that push service', async () => {
    await subscribe(browser('https://web.push.apple.com/QGuQyavXutnMH').subscription)
    const key = new Uint8Array(await (await call(subscriptions.GET)).arrayBuffer())

    await notify(`Bearer ${TOKEN}`)

    const [{ headers }] = pushed
    expect(headers.get('content-encoding')).toBe('aes128gcm')
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.get('authorization') ?? '') ?? []
    expect(k).toBe(Buffer.from(key).toString('base64url'))
    const [head, claims, signature] = jwt.split('.')
    const verifier = await crypto.subtle.importKey(
      'raw',
      key,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    const signed = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifier,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${head}.${claims}`),
    )
    expect(signed).toBe(true)
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      aud: 'https://web.push.apple.com',
    })
  })

  it('refuses a wrong or missing token and pushes nothing', async () => {
    await subscribe(browser('https://fcm.googleapis.com/fcm/send/chrome').subscription)

    expect((await notify(`Bearer ${TOKEN}x`)).status).toBe(401)
    expect((await notify(undefined)).status).toBe(401)
    expect(pushed).toEqual([])
  })

  it('forgets browsers the push service no longer knows and keeps those that failed', async () => {
    const gone = 'https://fcm.googleapis.com/fcm/send/gone'
    const expired = 'https://fcm.googleapis.com/fcm/send/expired'
    const down = 'https://fcm.googleapis.com/fcm/send/down'
    for (const endpoint of [gone, expired, down]) await subscribe(browser(endpoint).subscription)
    answer = (endpoint) => ({ [gone]: 410, [expired]: 404 })[endpoint] ?? 503

    const first = await notify(`Bearer ${TOKEN}`)
    expect(await first.json()).toEqual({ sent: 0, failed: 1, gone: 2 })

    pushed = []
    await notify(`Bearer ${TOKEN}`)
    expect(pushed.map((push) => push.endpoint)).toEqual([down])
  })

  it('reports failure when no push got through, so the watcher announces it again', async () => {
    await subscribe(browser('https://fcm.googleapis.com/fcm/send/down').subscription)
    answer = () => 503
    expect((await notify(`Bearer ${TOKEN}`)).status).toBe(502)

    answer = () => 201
    expect((await notify(`Bearer ${TOKEN}`)).status).toBe(200)
  })
})

describe('subscriptions', () => {
  it('stops notifying a browser that unsubscribes', async () => {
    const { subscription } = browser('https://fcm.googleapis.com/fcm/send/chrome')
    await subscribe(subscription)
    await call(subscriptions.DELETE, { method: 'DELETE', body: JSON.stringify(subscription) })

    expect(await (await notify(`Bearer ${TOKEN}`)).json()).toEqual({ sent: 0, failed: 0, gone: 0 })
    expect(pushed).toEqual([])
  })

  it('refuses endpoints that are not a push service, so the Worker posts nowhere else', async () => {
    for (const endpoint of [
      'https://example.com/fcm.googleapis.com',
      'https://storage.googleapis.com/b/o',
    ]) {
      expect((await subscribe(browser(endpoint).subscription)).status).toBe(400)
    }
  })

  it('refuses keys no push can be encrypted for, or that would not fit in storage', async () => {
    const { subscription } = browser('https://fcm.googleapis.com/fcm/send/chrome')
    const withKeys = (keys: Partial<typeof subscription.keys>) => ({
      ...subscription,
      keys: { ...subscription.keys, ...keys },
    })
    expect((await subscribe(withKeys({ p256dh: `BA${'A'.repeat(85)}` }))).status).toBe(400)
    expect(
      (await subscribe(withKeys({ auth: `${subscription.keys.auth}${' '.repeat(600)}` }))).status,
    ).toBe(400)
  })
})
