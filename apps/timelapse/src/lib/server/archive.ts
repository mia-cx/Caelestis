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

/** A timelapse: where it is, its manifest's bytes, and the times it runs between, Unix
 * milliseconds. */
export type Timelapse = { base: string; bytes: Uint8Array; start: number; end: number }

const kept = new Map<string, { until: number; timelapse: Promise<Timelapse> }>()

/** The timelapse at `base`, its manifest at most a minute old. */
export function timelapse(base: string): Promise<Timelapse> {
  const now = Date.now()
  const known = kept.get(base)
  if (known && known.until > now) return known.timelapse
  const fetched = fetchTimelapse(base)
  kept.set(base, { until: now + MANIFEST_SECONDS * 1000, timelapse: fetched })
  // A failure is fetched again next time, not kept.
  fetched.catch(() => {
    if (kept.get(base)?.timelapse === fetched) kept.delete(base)
  })
  return fetched
}

async function fetchTimelapse(base: string): Promise<Timelapse> {
  const response = await fetch(`${base}/manifest.json`, {
    cf: { cacheEverything: true, cacheTtl: MANIFEST_SECONDS },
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
