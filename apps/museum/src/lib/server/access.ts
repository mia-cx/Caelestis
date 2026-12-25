import { env } from 'cloudflare:workers'
import { createRemoteJWKSet, jwtVerify } from 'jose'

/** The shortest recorder token taken: 32 characters, so an empty or placeholder one never is. */
const MIN_TOKEN = 32

type Keys = ReturnType<typeof createRemoteJWKSet>
/** Each team's public keys, which jose fetches, caches and fetches again when they rotate. */
const keys = new Map<string, Keys>()

function keysOf(team: string): Keys {
  let known = keys.get(team)
  if (!known) {
    known = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', team))
    keys.set(team, known)
  }
  return known
}

/**
 * Whether Cloudflare Access let this request through to the admin page. Access guards the path,
 * but the Worker also answers on hosts and in deployments it doesn't cover, so the Worker checks
 * the token Access adds: signed by the team's keys, for this application, and not expired. With
 * Access not configured, nobody is let in.
 *
 * `vite dev` lets everyone in. `import.meta.env.DEV` is a constant, `false` in every build, so no
 * setting can turn that on in a deployed one.
 */
export async function isAdmin(request: Request): Promise<boolean> {
  if (import.meta.env.DEV) return true
  const { ACCESS_TEAM: team, ACCESS_AUD: audience } = env
  const token = request.headers.get('cf-access-jwt-assertion')
  if (!team || !audience || !token) return false
  try {
    await jwtVerify(token, keysOf(team), {
      issuer: new URL(team).origin,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    })
    return true
  } catch (reason) {
    // Visitors get a 404 either way; the Worker's log says why Mia did.
    console.warn(`admin: refused: ${reason instanceof Error ? reason.message : reason}`)
    return false
  }
}

/** Whether a request comes from the recorder: it knows the secret both were given. */
export async function isRecorder(request: Request): Promise<boolean> {
  const expected = env.RECORDER_TOKEN ?? ''
  if (expected.length < MIN_TOKEN) return false
  const given = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''
  // Comparing hashes: how long it takes says nothing about the token.
  const hash = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).join()
  return (await hash(given)) === (await hash(expected))
}
