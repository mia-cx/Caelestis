/**
 * The App Store Connect API, for the Caelestis app record. The key comes from
 * APP_STORE_CONNECT_KEY (the .p8 contents), APP_STORE_CONNECT_KEY_ID and APP_STORE_CONNECT_ISSUER_ID.
 *
 *   node .github/scripts/app-store-connect.mjs uploaded <IOS|MAC_OS> <version> <build-number>
 *
 * exits 0 when App Store Connect already has that build, and 1 when it doesn't.
 */
import { createSign } from 'node:crypto'
import { pathToFileURL } from 'node:url'

/** App Store Connect's ID for the Caelestis app record. */
export const APP_STORE_APP_ID = '6842353825'

const jwtPart = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const seconds = () => Math.floor(Date.now() / 1000)

/** Calls the API with the given key, and resolves to the response body. Throws on an error status. */
export const appStoreConnect =
  ({ key, keyId, issuer }) =>
  async (method, path, data) => {
    const unsigned = `${jwtPart({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${jwtPart({
      iss: issuer,
      aud: 'appstoreconnect-v1',
      iat: seconds(),
      exp: seconds() + 600,
    })}`
    const signature = createSign('SHA256')
      .update(unsigned)
      .sign({ key, dsaEncoding: 'ieee-p1363' }, 'base64url')
    const url = `https://api.appstoreconnect.apple.com/v1/${path}`
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${unsigned}.${signature}`,
        'Content-Type': 'application/json',
      },
      body: data === undefined ? undefined : JSON.stringify({ data }),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${url} failed with ${response.status}: ${text}`)
    return text === '' ? {} : JSON.parse(text)
  }

/** The query for one uploaded build, with its TestFlight details included. */
export const buildQuery = (platform, version, build) =>
  `builds?filter[app]=${APP_STORE_APP_ID}&filter[version]=${build}&filter[preReleaseVersion.version]=${version}&filter[preReleaseVersion.platform]=${platform}&include=buildBetaDetail`

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, platform, version, build] = process.argv.slice(2)
  if (command !== 'uploaded' || build === undefined) {
    throw new Error('Usage: app-store-connect.mjs uploaded <IOS|MAC_OS> <version> <build-number>')
  }
  const api = appStoreConnect({
    // biome-ignore-start lint/suspicious/noUndeclaredEnvVars: This script runs directly in GitHub Actions, outside Turbo.
    key: process.env.APP_STORE_CONNECT_KEY,
    keyId: process.env.APP_STORE_CONNECT_KEY_ID,
    issuer: process.env.APP_STORE_CONNECT_ISSUER_ID,
    // biome-ignore-end lint/suspicious/noUndeclaredEnvVars: This script runs directly in GitHub Actions, outside Turbo.
  })
  const { data } = await api('GET', buildQuery(platform, version, build))
  process.exitCode = data.length > 0 ? 0 : 1
}
