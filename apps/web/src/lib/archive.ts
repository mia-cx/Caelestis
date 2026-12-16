/**
 * Archive player URLs and credits for `/archive/`.
 *
 * Production builds target `https://archive.caelest.is/`. Staging builds target
 * `https://staging.archive.caelest.is/` when `CAELESTIS_SITE_URL` is staging or
 * `CLOUDFLARE_ENV=staging`, and `CAELESTIS_ARCHIVE_URL` overrides either.
 */

export const PRODUCTION_ARCHIVE_URL = 'https://archive.caelest.is/'
export const STAGING_ARCHIVE_URL = 'https://staging.archive.caelest.is/'

export interface ArchiveEnv {
  readonly siteUrl?: string
  readonly archiveUrl?: string
  readonly cloudflareEnv?: string
}

export interface ArchiveView {
  readonly lat: number
  readonly lng: number
  readonly zoom: number
  /** UTC moment formatted as `YYYY-MM-DDTHH:MMZ`. */
  readonly t?: string
  /** Playback pace accepted by the player, e.g. `7d` or `6h`. */
  readonly speed?: string
}

/** Initial framing for the embedded player: Kyoto during its August 2025 buildup, ready to play. */
export const DEFAULT_ARCHIVE_VIEW: ArchiveView = {
  lat: 35.0116,
  lng: 135.7681,
  zoom: 12,
  t: '2025-08-28T22:00Z',
  speed: '7d',
}

export const ERALYON_CREDIT = {
  name: 'Wplace Daily Archives',
  url: 'https://wplace.eralyon.net',
  maintainer: 'Hugi-R',
  maintainerUrl: 'https://github.com/Hugi-R/wplace-daily-archives',
} as const

function withTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`
}

function roundCoord(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)))
}

/** Resolve the standalone archive player origin for the current build environment. */
export function resolveArchiveUrl(env: ArchiveEnv): string {
  const explicit = env.archiveUrl?.trim()
  if (explicit) return withTrailingSlash(explicit)
  if (
    env.siteUrl?.trim() === 'https://staging.caelest.is' ||
    env.cloudflareEnv?.trim() === 'staging'
  ) {
    return STAGING_ARCHIVE_URL
  }
  return PRODUCTION_ARCHIVE_URL
}

/** Build a direct permalink (`/?lat=…&lng=…&zoom=…&t=…`) to the real archive player. */
export function buildArchivePlayerUrl(baseUrl: string, view: ArchiveView): string {
  const params = [
    `lat=${roundCoord(view.lat, 5)}`,
    `lng=${roundCoord(view.lng, 5)}`,
    `zoom=${roundCoord(view.zoom, 2)}`,
  ]
  if (view.t) params.push(`t=${view.t}`)
  if (view.speed) params.push(`speed=${view.speed}`)
  return `${withTrailingSlash(baseUrl)}?${params.join('&')}`
}

/** Hostname label for standalone archive links (`archive.caelest.is` or staging host). */
export function archiveHost(baseUrl: string): string {
  return new URL(baseUrl).host
}
