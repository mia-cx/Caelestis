/**
 * `pnpm context:upload <dir> [glossa-url]`: posts a `context:capture` directory to Glossa. Each app's
 * catalog is a Glossa project, `caelestis-<app>`, and gets the screenshots that show its messages,
 * which replace the ones it had. The URL defaults to `GLOSSA_URL`.
 *
 * In GitHub Actions (with `id-token: write`) it signs the upload with an OIDC token whose audience
 * is Glossa's origin. Elsewhere it sends none, for a local Glossa dev server.
 */
import { readdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { splitManifest } from './split.mjs'

/** One catalog per app, in a directory named after it. */
const CATALOGS = new URL('../../packages/i18n/messages/', import.meta.url)
/** Glossa refuses larger uploads. */
const MAX_BYTES = 90 * 1024 * 1024
/** Content types for the files a capture writes: screenshots, renders, and their assets. */
const TYPES = {
  png: 'image/png',
  html: 'text/html',
  css: 'text/css',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
}

const [dir, url = process.env.GLOSSA_URL] = process.argv.slice(2)
if (!dir || !url) {
  console.error('Usage: pnpm context:upload <dir> [glossa-url]  (or set GLOSSA_URL)')
  process.exit(2)
}
const origin = new URL(url).origin

/** A GitHub Actions OIDC token for `audience`, or undefined outside Actions. */
const actionsToken = async (audience) => {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: request, ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer } =
    process.env
  if (!request || !bearer) return undefined
  const tokenUrl = new URL(request)
  tokenUrl.searchParams.set('audience', audience)
  const response = await fetch(tokenUrl, { headers: { authorization: `Bearer ${bearer}` } })
  if (!response.ok) throw new Error(`GitHub refused an OIDC token: HTTP ${response.status}`)
  return (await response.json()).value
}

const root = resolve(dir)
const capture = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))

/** Uploads what `capture` shows of `app`'s messages to its Glossa project. */
const upload = async (app) => {
  const { $schema, ...catalog } = JSON.parse(
    await readFile(new URL(`${app}/en.json`, CATALOGS), 'utf8'),
  )
  const split = await splitManifest(capture, new Set(Object.keys(catalog)), (file) =>
    readFile(join(root, file), 'utf8'),
  )
  const manifest = JSON.stringify(split)
  const form = new FormData()
  form.set('manifest', manifest)
  let bytes = manifest.length
  const files = [
    ...split.screenshots.flatMap((shot) => [shot.file, ...(shot.render ? [shot.render.file] : [])]),
    ...split.assets,
  ]
  for (const file of files) {
    const content = await readFile(join(root, file))
    bytes += content.length
    const type = TYPES[extname(file).slice(1)] ?? 'application/octet-stream'
    // Each file's field is its path in the capture directory, which the manifest names it by.
    form.set(file, new Blob([content], { type }), file)
  }
  const size = `${Math.round(bytes / 2 ** 20)} MB`
  if (bytes > MAX_BYTES) throw new Error(`The upload is ${size}; Glossa takes up to 90 MB`)

  const token = await actionsToken(origin)
  const response = await fetch(`${url.replace(/\/+$/, '')}/api/projects/caelestis-${app}/context`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`Glossa answered HTTP ${response.status}: ${body}`)
  const { screenshots, messages } = JSON.parse(body)
  console.log(
    `${app}: Glossa took ${screenshots} screenshots placing ${messages} messages, ${size}.`,
  )
}

for (const app of await readdir(CATALOGS)) {
  try {
    await upload(app)
  } catch (error) {
    // One project's upload failing still leaves the others' worth sending.
    console.error(`${app} failed:`, error)
    process.exitCode = 1
  }
}
