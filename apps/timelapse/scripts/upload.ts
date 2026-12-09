/**
 * `pnpm upload <timelapse dir> [--remote]` copies what `wpa-encode` wrote into the TIMELAPSE
 * bucket: the local one `vite dev` serves, or with `--remote` the one on Cloudflare.
 *
 * Only files that changed go up, so uploading again after an encode is quick. manifest.json
 * goes last, so the player never reads a manifest that names pages the bucket lacks.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { R2Bucket } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'

const MANIFEST = 'manifest.json'
const PARALLEL = 16
const TYPES: Record<string, string> = { json: 'application/json', seg: 'application/octet-stream' }

const args = process.argv.slice(2)
const remote = args.includes('--remote')
const dir = args.find((arg) => arg !== '--remote')
if (!dir) throw new Error('Usage: pnpm upload <timelapse dir> [--remote]')

const entries = await readdir(dir, { recursive: true, withFileTypes: true })
const keys = entries
  // Dotfiles are the encoder's own bookkeeping.
  .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
  .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .sort((a, b) => Number(a === MANIFEST) - Number(b === MANIFEST))

const { env, dispose } = await getPlatformProxy<{ TIMELAPSE: R2Bucket }>({ remoteBindings: remote })
let uploaded = 0
const upload = async (key: string) => {
  const bytes = await readFile(join(dir, key))
  const md5 = createHash('md5').update(bytes).digest('hex')
  if ((await env.TIMELAPSE.head(key))?.etag === md5) return
  const contentType = TYPES[key.split('.').pop() ?? '']
  await env.TIMELAPSE.put(key, bytes, { httpMetadata: { contentType } })
  uploaded++
}

const pages = keys.slice(0, -1)
for (let i = 0; i < pages.length; i += PARALLEL) {
  await Promise.all(pages.slice(i, i + PARALLEL).map(upload))
}
await upload(MANIFEST)
await dispose()
console.log(
  `Uploaded ${uploaded} of ${keys.length} files to the ${remote ? 'remote' : 'local'} bucket.`,
)
