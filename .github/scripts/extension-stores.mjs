/**
 * Submits a released extension to one store. A store without its credentials is skipped with a
 * notice, so a release goes to whichever stores are set up.
 *
 *   node .github/scripts/extension-stores.mjs chrome <extension.zip>
 *   node .github/scripts/extension-stores.mjs edge <extension.zip>
 *   node .github/scripts/extension-stores.mjs firefox <extension.zip> <source.zip>
 *   node .github/scripts/extension-stores.mjs testflight <extension.zip> <build-number>
 *
 * Chrome: CHROME_SERVICE_ACCOUNT_KEY, CHROME_PUBLISHER_ID, CHROME_ITEM_ID. A version the store
 * already has is skipped. A submission of an older version still in review is cancelled in favour
 * of this one.
 * Edge: EDGE_PRODUCT_ID, EDGE_CLIENT_ID, EDGE_API_KEY. A store still reviewing the previous version
 * is skipped.
 * Firefox: AMO_JWT_ISSUER, AMO_JWT_SECRET. Skipped until the add-on exists on addons.mozilla.org,
 * and when it already has this version.
 * TestFlight: APP_STORE_CONNECT_KEY, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID. Takes each
 * build that safari-upload.sh uploaded once App Store Connect has processed it, adds the release
 * notes as What to Test, puts it in the group with a public link, and sends it to Beta App Review.
 *
 * Each store publishes the version once its review approves it.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createSign } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fitReleaseNotes, releaseNotesFor } from './release-notes.mjs'

const AMO_RELEASE_NOTES_LIMIT = 3_000
/** Chrome revision states that neither publish nor review the version, so a retry submits it again. */
const ENDED_CHROME_STATES = new Set(['REJECTED', 'CANCELLED'])
const POLL_MS = 5_000
const POLL_LIMIT = 60
const WEB_EXT = 'web-ext@10.8.0'
const ADDON_ID = 'caelestis@mia.cx'
/** App Store Connect's ID for the Caelestis app record. */
const APP_STORE_APP_ID = '6842353825'
/** The platforms safari-upload.sh uploads, as App Store Connect names them. */
const TESTFLIGHT_PLATFORMS = ['IOS', 'MAC_OS']
const TESTFLIGHT_NOTES_LIMIT = 4_000
/** External TestFlight states of a build that Beta App Review already has, or has passed. */
const SUBMITTED_STATES = new Set([
  'WAITING_FOR_BETA_REVIEW',
  'IN_BETA_REVIEW',
  'BETA_APPROVED',
  'READY_FOR_BETA_TESTING',
  'IN_BETA_TESTING',
])
const PROCESSING_POLL_MS = 30_000
/** Half an hour of processing, at PROCESSING_POLL_MS. */
const PROCESSING_POLL_LIMIT = 60

const notice = (message) => console.log(`::notice::${message}`)
const wait = (ms = POLL_MS) => new Promise((resolve) => setTimeout(resolve, ms))
const seconds = () => Math.floor(Date.now() / 1000)
const jwtPart = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** The named variables, or null with a notice when any is missing. */
const credentials = (store, names) => {
  const values = names.map((name) => process.env[name])
  if (values.every(Boolean)) return values
  notice(`${store} credentials are not set up; skipping ${store}.`)
  return null
}

const manifestVersion = (zip) =>
  JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8' })).version

const request = async (url, init) => {
  const response = await fetch(url, init)
  const text = await response.text()
  if (!response.ok) throw new Error(`${init.method} ${url} failed with ${response.status}: ${text}`)
  return { response, body: text === '' ? {} : JSON.parse(text) }
}

const readChangelog = () =>
  readFileSync(new URL('../../apps/userscript/CHANGELOG.md', import.meta.url), 'utf8')

/**
 * The versions' changelog bullets as plain text, fitted to a store's limit. Pass them newest first;
 * with more than one, each starts with its version number.
 */
const storeNotes = (versions, limit) => {
  const changelog = readChangelog()
  const plain = (version) =>
    releaseNotesFor(changelog, version)
      .split('\n')
      .filter((line) => !line.startsWith('#'))
      .map((line) => line.replace(/^- [0-9a-f]{7,}: /, '- '))
      .join('\n')
      .trim()
  return fitReleaseNotes(
    versions.length === 1
      ? plain(versions[0])
      : versions.map((version) => `${version}\n${plain(version)}`).join('\n\n'),
    limit,
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: This script runs directly in GitHub Actions, outside Turbo.
    `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/tag/userscript-v${versions[0]}`,
  )
}

const chrome = async (zip) => {
  const found = credentials('Chrome Web Store', [
    'CHROME_SERVICE_ACCOUNT_KEY',
    'CHROME_PUBLISHER_ID',
    'CHROME_ITEM_ID',
  ])
  if (found === null) return
  const [serviceAccount, publisher, itemId] = found
  // Read first: a pending review is cancelled below, so a missing zip must fail before that.
  const bytes = readFileSync(zip)
  const key = JSON.parse(serviceAccount)
  const api = 'https://chromewebstore.googleapis.com'
  const item = `publishers/${publisher}/items/${itemId}`

  // Google's service-account flow: trade a self-signed JWT for an access token.
  const now = seconds()
  const unsigned = `${jwtPart({ alg: 'RS256', typ: 'JWT' })}.${jwtPart({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/chromewebstore',
    aud: key.token_uri,
    iat: now,
    exp: now + 3600,
  })}`
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')
  const { body: token } = await request(key.token_uri, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
  })
  const call = (method, path, init = {}) =>
    request(`${api}${path}`, {
      ...init,
      method,
      headers: { authorization: `Bearer ${token.access_token}`, ...init.headers },
    }).then(({ body }) => body)
  const status = () => call('GET', `/v2/${item}:fetchStatus`)

  // A store retry runs every store again, and Chrome refuses a version it already has.
  const current = await status()
  const version = manifestVersion(zip)
  const revisions = [current.publishedItemRevisionStatus, current.submittedItemRevisionStatus]
  if (
    revisions.some(
      (revision) =>
        !ENDED_CHROME_STATES.has(revision?.state) &&
        revision?.distributionChannels?.some((channel) => channel.crxVersion === version),
    )
  ) {
    notice(`The Chrome Web Store already has ${version}; skipping the Chrome Web Store.`)
    return
  }

  if (current.submittedItemRevisionStatus?.state === 'PENDING_REVIEW') {
    await call('POST', `/v2/${item}:cancelSubmission`)
    notice('Cancelled the Chrome Web Store submission still in review.')
  }

  const upload = await call('POST', `/upload/v2/${item}:upload`, {
    headers: { 'content-type': 'application/zip' },
    body: bytes,
  })
  let state = upload.uploadState
  // The API reference names the in-progress state both ways.
  const uploading = () => state === 'IN_PROGRESS' || state === 'UPLOAD_IN_PROGRESS'
  for (let poll = 0; uploading() && poll < POLL_LIMIT; poll++) {
    await wait()
    state = (await status()).lastAsyncUploadState ?? state
  }
  if (state !== 'SUCCEEDED') throw new Error(`Chrome Web Store upload ended in state ${state}`)

  const published = await call('POST', `/v2/${item}:publish`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
  })
  console.log(`Submitted ${upload.crxVersion ?? zip} to the Chrome Web Store: ${published.state}`)
  for (const warning of published.warningInfo?.warnings ?? []) {
    console.log(`::warning::${warning.description}`)
  }
}

const edge = async (zip) => {
  const found = credentials('Microsoft Edge Add-ons', [
    'EDGE_PRODUCT_ID',
    'EDGE_CLIENT_ID',
    'EDGE_API_KEY',
  ])
  if (found === null) return
  const [product, clientId, apiKey] = found
  const base = `https://api.addons.microsoftedge.microsoft.com/v1/products/${product}/submissions`
  const headers = { authorization: `ApiKey ${apiKey}`, 'x-clientid': clientId }
  const call = async (method, path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      method,
      headers: { ...headers, ...init.headers },
    })
    if (response.status === 401) {
      console.log(
        '::warning::Edge rejected EDGE_API_KEY. Keys expire: create a new one under Publish API in Partner Center and update the extension-stores secret.',
      )
    }
    if (!response.ok) {
      throw new Error(`${method} ${path} failed with ${response.status}: ${await response.text()}`)
    }
    return response
  }
  /** Follows an accepted operation until it settles, and returns its final status. */
  const settle = async (path, accepted) => {
    const operation = accepted.headers.get('location')?.split('/').pop()
    for (let poll = 0; poll < POLL_LIMIT; poll++) {
      const result = await (await call('GET', `${path}/operations/${operation}`)).json()
      if (result.status !== 'InProgress') return result
      await wait()
    }
    throw new Error(`Edge operation ${operation} is still in progress`)
  }

  /** Whether the operation went through; false when Edge is still reviewing the previous version. */
  const succeeded = (step, result) => {
    if (result.errorCode === 'InProgressSubmission') {
      notice('Edge is still reviewing the previous version; skipping Edge.')
      return false
    }
    if (result.status === 'Succeeded') return true
    throw new Error(`Edge ${step} failed: ${result.message} ${JSON.stringify(result.errors)}`)
  }

  const upload = await settle(
    '/draft/package',
    await call('POST', '/draft/package', {
      headers: { 'content-type': 'application/zip' },
      body: readFileSync(zip),
    }),
  )
  if (!succeeded('upload', upload)) return
  const published = await settle(
    '',
    await call('POST', '', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notes: 'Built from the GitHub release of Caelestis.' }),
    }),
  )
  if (succeeded('submission', published)) {
    console.log(`Submitted to Microsoft Edge Add-ons: ${published.message}`)
  }
}

const firefox = async (zip, source) => {
  const found = credentials('addons.mozilla.org', ['AMO_JWT_ISSUER', 'AMO_JWT_SECRET'])
  if (found === null) return
  const [issuer, secret] = found

  // Listing lookup is public. Authenticate only when web-ext submits an existing listing below.
  const addon = await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${ADDON_ID}/`)
  if (addon.status === 404) {
    notice(`${ADDON_ID} has no addons.mozilla.org listing yet; skipping Firefox.`)
    return
  }
  if (!addon.ok)
    throw new Error(`addons.mozilla.org answered ${addon.status}: ${await addon.text()}`)
  const version = manifestVersion(zip)

  const work = mkdtempSync(join(tmpdir(), 'caelestis-amo-'))
  const extension = join(work, 'extension')
  execFileSync('unzip', ['-q', zip, '-d', extension])
  const notes = storeNotes([version], AMO_RELEASE_NOTES_LIMIT)
  const metadata = join(work, 'amo.json')
  writeFileSync(
    metadata,
    JSON.stringify({
      version: {
        approval_notes:
          'Built with esbuild and minified. BUILD-EXTENSION.md at the root of the attached source archive gives the Node.js and pnpm versions and the one build command.',
        release_notes: { 'en-US': notes },
      },
    }),
  )
  const signed = spawnSync(
    'npx',
    [
      '--yes',
      WEB_EXT,
      'sign',
      '--channel=listed',
      `--source-dir=${extension}`,
      `--artifacts-dir=${join(work, 'signed')}`,
      `--upload-source-code=${source}`,
      `--amo-metadata=${metadata}`,
      '--approval-timeout=0',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret },
    },
  )
  process.stdout.write(signed.stdout)
  process.stderr.write(signed.stderr)
  if (signed.status === 0) return
  // AMO never takes a version number twice, live, in review or rejected, so a retry has nothing to
  // send. web-ext uploads the source archive after creating the version, so an earlier run that
  // failed in between left the version without it.
  if (`${signed.stdout}${signed.stderr}`.includes(`Version ${version} already exists.`)) {
    console.log(
      `::warning::addons.mozilla.org already has ${version}; skipping Firefox. If an earlier run failed after creating it, attach the source archive at https://addons.mozilla.org/developers/addon/caelestis/versions.`,
    )
    return
  }
  throw new Error(`web-ext sign exited with ${signed.status ?? signed.signal}`)
}

const testflight = async (zip, build) => {
  const found = credentials('App Store Connect', [
    'APP_STORE_CONNECT_KEY',
    'APP_STORE_CONNECT_KEY_ID',
    'APP_STORE_CONNECT_ISSUER_ID',
  ])
  if (found === null) return
  const [key, keyId, issuer] = found
  const version = manifestVersion(zip)
  const api = (method, path, data) => {
    const unsigned = `${jwtPart({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${jwtPart({
      iss: issuer,
      aud: 'appstoreconnect-v1',
      iat: seconds(),
      exp: seconds() + 600,
    })}`
    const signature = createSign('SHA256')
      .update(unsigned)
      .sign({ key, dsaEncoding: 'ieee-p1363' }, 'base64url')
    return request(`https://api.appstoreconnect.apple.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${unsigned}.${signature}`,
        'Content-Type': 'application/json',
      },
      body: data === undefined ? undefined : JSON.stringify({ data }),
    })
  }

  // The group with a public link, which anyone can join.
  const { body: groups } = await api(
    'GET',
    `betaGroups?filter[app]=${APP_STORE_APP_ID}&filter[publicLinkEnabled]=true`,
  )
  const group = groups.data[0]
  if (group === undefined) throw new Error('TestFlight has no group with a public link')
  // Releases in the changelog older than this one, newest first.
  const releases = [...readChangelog().matchAll(/^## (\S+)\s*$/gm)].map(([, release]) => release)
  const older = releases.slice(releases.indexOf(version) + 1)

  /** Notes for every release since the platform's last version on TestFlight, so none goes unmentioned. */
  const whatsNewFor = async (platform) => {
    const { body } = await api(
      'GET',
      `preReleaseVersions?filter[app]=${APP_STORE_APP_ID}&filter[platform]=${platform}&limit=200`,
    )
    const onTestFlight = new Set(body.data.map(({ attributes }) => attributes.version))
    const last = older.findIndex((release) => onTestFlight.has(release))
    return storeNotes(
      [version, ...(last === -1 ? [] : older.slice(0, last))],
      TESTFLIGHT_NOTES_LIMIT,
    )
  }

  const publish = async (platform) => {
    const name = `${platform} ${version} (${build})`
    // App Store Connect processes an upload, then readies it for external testing, which takes
    // minutes. A rerun finds the build further along and finishes what's left.
    let id
    let state
    for (let attempt = 1; ; attempt++) {
      const { body } = await api(
        'GET',
        `builds?filter[app]=${APP_STORE_APP_ID}&filter[version]=${build}&filter[preReleaseVersion.version]=${version}&filter[preReleaseVersion.platform]=${platform}&include=buildBetaDetail`,
      )
      id = body.data[0]?.id
      state = body.included?.[0]?.attributes.externalBuildState
      if (state !== undefined && state !== 'PROCESSING') break
      if (attempt === PROCESSING_POLL_LIMIT)
        throw new Error(`App Store Connect is still processing ${name}`)
      await wait(PROCESSING_POLL_MS)
    }
    if (state !== 'READY_FOR_BETA_SUBMISSION' && !SUBMITTED_STATES.has(state))
      throw new Error(`TestFlight can't send ${name} to Beta App Review: ${state}`)
    const buildRef = { data: { type: 'builds', id } }

    const whatsNew = await whatsNewFor(platform)
    const { body: localizations } = await api('GET', `builds/${id}/betaBuildLocalizations`)
    const localization = localizations.data.find(({ attributes }) => attributes.locale === 'en-US')
    if (localization === undefined) {
      await api('POST', 'betaBuildLocalizations', {
        type: 'betaBuildLocalizations',
        attributes: { locale: 'en-US', whatsNew },
        relationships: { build: buildRef },
      })
    } else {
      await api('PATCH', `betaBuildLocalizations/${localization.id}`, {
        type: 'betaBuildLocalizations',
        id: localization.id,
        attributes: { whatsNew },
      })
    }
    // Adding a build the group already has changes nothing.
    await api('POST', `betaGroups/${group.id}/relationships/builds`, [buildRef.data])
    if (state === 'READY_FOR_BETA_SUBMISSION') {
      await api('POST', 'betaAppReviewSubmissions', {
        type: 'betaAppReviewSubmissions',
        relationships: { build: buildRef },
      })
    }
  }

  // One platform failing still leaves the other to finish.
  const failures = (await Promise.allSettled(TESTFLIGHT_PLATFORMS.map(publish)))
    .filter(({ status }) => status === 'rejected')
    .map(({ reason }) => reason.message)
  if (failures.length > 0) throw new Error(failures.join('\n'))
}

const stores = { chrome, edge, firefox, testflight }
const [store, ...files] = process.argv.slice(2)
const submit = stores[store]
if (submit === undefined || files.length === 0) {
  throw new Error(
    'Usage: extension-stores.mjs chrome|edge <zip> | firefox <zip> <source.zip> | testflight <zip> <build-number>',
  )
}
await submit(...files)
