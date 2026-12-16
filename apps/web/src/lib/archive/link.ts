/**
 * Links into the Wplace timelapse. Its links use Wplace's own `lat`, `lng` and `zoom` keys plus
 * `t`, the moment shown; `span` and `duration` make `t` the start of a stretch of time to play
 * (apps/timelapse/src/lib/permalink.ts).
 */

import { ARCHIVE_URL } from '#lib/site.js'

/** A view of the canvas, and optionally a moment as `2026-12-16T14:07Z`. */
export interface ArchiveView {
  readonly lat: number
  readonly lng: number
  readonly zoom?: number
  readonly t?: string
  /** How long after `t` to play, as `30m` or `500d`. */
  readonly span?: string
  /** How long the span takes to play, as `15s`. */
  readonly duration?: string
}

/**
 * `view` in the timelapse app, which opens paused on it, or in its embed (`/embed`), which
 * loops the view's span while it is on screen, or the last day without one.
 */
export function archiveLink(view: ArchiveView, page: '' | 'embed' = ''): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(view)) {
    if (value !== undefined) query.set(key, String(value))
  }
  return `${ARCHIVE_URL}${page}?${query}`
}

const NUMBER = String.raw`[-+]?\d+(?:\.\d+)?`
/** "35.6812, 139.7671", as Wplace's and most maps' "copy coordinates" write them. */
const PAIR = new RegExp(String.raw`^(${NUMBER})\s*[,;\s]\s*(${NUMBER})$`)

/**
 * The view a painter pasted: a Wplace link (`?lat=…&lng=…&zoom=…`), a timelapse link, or a
 * latitude and longitude. Anything else, or a place off the globe, is undefined.
 */
export function parseView(text: string): ArchiveView | undefined {
  const trimmed = text.trim()
  const pair = PAIR.exec(trimmed)
  if (pair) return onGlobe({ lat: Number(pair[1]), lng: Number(pair[2]) })
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const query = url.searchParams
  if (!query.has('lat') || !query.has('lng')) return undefined
  const zoom = Number(query.get('zoom') ?? Number.NaN)
  const t = query.get('t') ?? undefined
  return onGlobe({
    lat: Number(query.get('lat')),
    lng: Number(query.get('lng')),
    ...(Number.isFinite(zoom) && { zoom }),
    ...(t && { t }),
  })
}

function onGlobe(view: ArchiveView): ArchiveView | undefined {
  return Math.abs(view.lat) <= 90 && Math.abs(view.lng) <= 180 ? view : undefined
}
