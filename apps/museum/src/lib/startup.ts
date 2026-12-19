/**
 * What the page fetches for the player while its wasm compiles: the live timelapse's
 * manifest, which the shell already preloads (hooks.server.ts), and the index chunks of the
 * coarsest levels, which every first view reads. The player takes each through `prime`
 * rather than fetching it again.
 */

import type { Credit, Player } from './player.ts'

/** Public name used in search results, link previews and embeds. */
export const MUSEUM = 'Wplace Museum'

/** Map credits shared by the player and static pictures without loading MapLibre. */
export const BASEMAP_CREDIT = [
  { name: 'OpenFreeMap', url: 'https://openfreemap.org' },
  { name: '©\u00a0OpenMapTiles', url: 'https://www.openmaptiles.org/' },
  { name: 'Data from OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
]

/** The R2 bucket the archive publishes to, behind Cloudflare's cache. */
export const ARCHIVE = 'https://cdn.wplace.museum'
/** Where the page reads the archive: in dev, through the dev server's proxy to it
 * (vite.config.ts). */
export const CDN = import.meta.env.DEV ? '/cdn' : ARCHIVE
/**
 * The canvas before the archive started, built from Wplace Daily Archives by
 * `wpa-backfill`: played before the archive's own (`CDN`) as one timeline while shown, and
 * fetched only then. Left out while it isn't published.
 */
const HISTORY = `${CDN}/eralyon`
/** Who collected the older history's snapshots, credited wherever it plays. */
export const HISTORY_CREDIT: Credit = {
  name: 'Wplace Daily Archives',
  url: 'https://wplace.eralyon.net',
  maintainer: 'Hugi-R',
  maintainerUrl: 'https://github.com/Hugi-R/wplace-daily-archives',
  note: '',
}

/** Whether a page opening at the moment `opening` (Unix milliseconds) shows the older
 * history: when it falls before the live archive's start, `liveStart`, as far as both are
 * known. */
export function showsHistory(opening: number | undefined, liveStart: number | undefined): boolean {
  return opening !== undefined && liveStart !== undefined && opening < liveStart
}

/** The player's `start` sources and `later` ones: the older history in the timeline while
 * `archives` shows it, otherwise fetched only once shown. */
export function sources(archives: boolean): [string[], string[]] {
  return archives ? [[HISTORY, CDN], []] : [[CDN], [HISTORY]]
}

/** The finest level fetched ahead. From here up each level is one index chunk, about 130 KB
 * in all; finer ones depend on the view. */
const WARM_LEVEL = 5

/** The live manifest, as far as the page reads it: when its timelapse starts (Unix
 * milliseconds), and each index chunk's `[pack, offset, length]` by `<level>/<y>/<x>`. */
type Manifest = { start_ms: number; chunks?: Record<string, [number, number, number]> }

/** A request the player makes, started ahead of it: a URL, the byte range read, if any,
 * and its bytes, `null` when there are none. */
type Primed = { url: string; range?: [number, number]; bytes: Promise<Uint8Array | null> }

export type WarmUp = {
  /** When the live timelapse starts, Unix milliseconds; unknown if its manifest failed. */
  start?: number
  /** Hands the player what was fetched for it. */
  prime: (player: Player) => void
}

/** Starts fetching what the player reads first, resolving once the live manifest is in. If
 * it fails, the player fetches it itself and reports why. */
export async function warmUp(): Promise<WarmUp> {
  const url = `${CDN}/manifest.json`
  const bytes = fetchBytes(url)
  const manifest: Manifest | undefined = await bytes
    .then((body) => (body ? JSON.parse(new TextDecoder().decode(body)) : undefined))
    .catch(() => undefined)
  if (!manifest) return { prime: () => {} }
  const chunks: Primed[] = Object.entries(manifest.chunks ?? {})
    .filter(([key]) => Number(key.split('/')[0]) >= WARM_LEVEL)
    .map(([, [pack, offset, length]]) => {
      const range: [number, number] = [offset, offset + length]
      const url = `${CDN}/packs/${pack}.pack`
      return { url, range, bytes: fetchBytes(url, range) }
    })
  const primed = [{ url, bytes }, ...chunks]
  return {
    start: manifest.start_ms,
    prime: (player) => {
      for (const { url, range, bytes } of primed) player.prime(url, range?.[0], range?.[1], bytes)
    },
  }
}

/** The body of `url`, or of its bytes `range` (end exclusive), as the player's loader reads
 * it: `null` for a 404. */
async function fetchBytes(url: string, range?: [number, number]): Promise<Uint8Array | null> {
  const headers = range && { Range: `bytes=${range[0]}-${range[1] - 1}` }
  const response = await fetch(url, { headers })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${response.statusText}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A server that ignores Range sends the whole file.
  return range && response.status === 200 ? bytes.subarray(...range) : bytes
}
