import { env } from 'cloudflare:workers'
import type { RequestEvent } from '@sveltejs/kit'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handle } from '../../hooks.server.ts'
import { isRecorder } from './access.ts'

const TEAM = 'https://team.cloudflareaccess.com'
const AUDIENCE = 'the-admin-application'
const own = await generateKeyPair('RS256')
const forger = await generateKeyPair('RS256')

type Claims = { audience?: string; issuer?: string; expires?: string; key?: CryptoKey }

/** A token as Access signs them, but for what `claims` changes. */
const token = ({ audience = AUDIENCE, issuer = TEAM, expires = '1h', key }: Claims = {}) =>
  new SignJWT({ email: 'mia@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuedAt('-2h')
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(expires)
    .sign(key ?? own.privateKey)

/** The status of an admin route for a request carrying `jwt`. */
async function open(jwt?: string, route = '/admin') {
  const headers = jwt ? { 'cf-access-jwt-assertion': jwt } : undefined
  const event = {
    url: new URL(route, 'https://museum.test'),
    route: { id: route },
    request: new Request(`https://museum.test${route}`, { headers }),
  }
  const response = await handle({
    event: event as RequestEvent,
    resolve: async () => new Response('the page'),
  })
  return response.status
}

beforeEach(() => {
  // As in a build: `vite dev` alone lets everyone in.
  vi.stubEnv('DEV', false)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (url: URL | string) => {
    expect(String(url)).toBe(`${TEAM}/cdn-cgi/access/certs`)
    const key = { ...(await exportJWK(own.publicKey)), kid: 'key-1', alg: 'RS256' }
    return Response.json({ keys: [key] })
  })
  Object.assign(env, { ACCESS_TEAM: TEAM, ACCESS_AUD: AUDIENCE })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const name of ['ACCESS_TEAM', 'ACCESS_AUD', 'RECORDER_TOKEN'] as const) delete env[name]
})

describe('the admin page', () => {
  it('opens for a token Access signed, on every route under it', async () => {
    expect(await open(await token())).toBe(200)
    expect(await open(await token(), '/admin/watches')).toBe(200)
  })

  it.each([
    ['missing', async () => undefined],
    ['not a token', async () => 'nonsense'],
    ['forged', () => token({ key: forger.privateKey })],
    ['for another application', () => token({ audience: 'another' })],
    ['from another team', () => token({ issuer: 'https://other.cloudflareaccess.com' })],
    ['expired', () => token({ expires: '-1h' })],
    [
      'unsigned',
      async () => {
        const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url')
        return `${encode({ alg: 'none' })}.${encode({ aud: AUDIENCE, iss: TEAM, exp: 4e9 })}.`
      },
    ],
  ])('stays shut for a token that is %s', async (_, made) => {
    expect(await open(await made())).toBe(404)
    expect(await open(await made(), '/admin/watches')).toBe(404)
  })

  it.each(['ACCESS_TEAM', 'ACCESS_AUD'] as const)('stays shut without %s', async (name) => {
    delete env[name]
    expect(await open(await token())).toBe(404)
  })
})

describe('the recorder', () => {
  const TOKEN = 'a'.repeat(64)
  const asks = (authorization?: string) =>
    isRecorder(
      new Request('https://museum.test/recorder', {
        headers: authorization ? { authorization } : undefined,
      }),
    )

  it('is known by its token alone', async () => {
    env.RECORDER_TOKEN = TOKEN
    expect(await asks(`Bearer ${TOKEN}`)).toBe(true)
    for (const wrong of [undefined, 'Bearer ', `Bearer ${'b'.repeat(64)}`])
      expect(await asks(wrong)).toBe(false)
  })

  it.each([undefined, '', 'short'])('is nobody while the token is %j', async (configured) => {
    env.RECORDER_TOKEN = configured
    expect(await asks(`Bearer ${configured ?? ''}`)).toBe(false)
  })
})
