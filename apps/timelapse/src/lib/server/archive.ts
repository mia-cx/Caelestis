/**
 * The archive as the Worker reads it for link previews: each timelapse's manifest, and byte
 * ranges of its packs (tools/wplace-archive/docs/format-4.md), from the CDN in front of the
 * bucket. The live archive is at the bucket's root, its older history (built from Wplace Daily
 * Archives' snapshots) at `eralyon/`, as the page plays them (src/routes/+page.svelte).
 */

import { ARCHIVE } from '../startup.ts'

/** Where the live archive is, and its older history. */
export const LIVE = ARCHIVE
export const HISTORY = `${ARCHIVE}/eralyon`
/** How long the Worker keeps a manifest, here and in Cloudflare's cache: uploads land hours
 * apart, and a preview a minute behind is still a moment the archive published. */
const MANIFEST_SECONDS = 60
/** The longest a request waits for a manifest, its own fetch or one another request started. */
const MANIFEST_TIMEOUT_MS = 10_000

/** A timelapse: where it is, its manifest's bytes, and the times it runs between, Unix
 * milliseconds. */
export type Timelapse = { base: string; bytes: Uint8Array; start: number; end: number }

const kept = new Map<string, { until: number; timelapse: Promise<Timelapse> }>()

/** Settles after `ms`, on a timer of the request that waits for it. */
export const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * The timelapse at `base`, its manifest at most a minute old. Requests share one fetch, so
 * each waits at most `MANIFEST_TIMEOUT_MS` for it: a request cancelled when its client hangs up
 * takes its fetches with it, which then never settle. A fetch that fails or runs out of time
 * isn't kept, and the next request fetches again.
 */
export function timelapse(base: string): Promise<Timelapse> {
  const now = Date.now()
  let known = kept.get(base)
  if (!known || known.until <= now) {
    known = { until: now + MANIFEST_SECONDS * 1000, timelapse: fetchTimelapse(base) }
    kept.set(base, known)
  }
  const { timelapse: fetched } = known
  const late = delay(MANIFEST_TIMEOUT_MS).then(() => {
    throw new Error(`${base}/manifest.json took over ${MANIFEST_TIMEOUT_MS} ms`)
  })
  return Promise.race([fetched, late]).catch((error) => {
    if (kept.get(base)?.timelapse === fetched) kept.delete(base)
    throw error
  })
}

async function fetchTimelapse(base: string): Promise<Timelapse> {
  const response = await fetch(`${base}/manifest.json`, {
    cf: { cacheEverything: true, cacheTtl: MANIFEST_SECONDS },
    signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`${base}/manifest.json answered HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const { start_ms, end_ms } = JSON.parse(new TextDecoder().decode(bytes))
  return { base, bytes, start: start_ms, end: end_ms }
}

/** `length` bytes from `offset` of pack `pack` of the timelapse at `base`. */
export async function packRange(
  base: string,
  pack: number,
  offset: number,
  length: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetch(`${base}/packs/${pack}.pack`, {
    headers: { Range: `bytes=${offset}-${offset + length - 1}` },
    signal,
  })
  if (!response.ok) throw new Error(`${base}/packs/${pack}.pack answered HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A server that ignores Range sends the whole pack.
  return response.status === 200 ? bytes.subarray(offset, offset + length) : bytes
}
