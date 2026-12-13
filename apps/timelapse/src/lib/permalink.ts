/**
 * The app's links: Wplace's own keys plus a time, as in
 * `?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z` (decided in Caelestis #1293).
 *
 * - `lat`, `lng` and `zoom` name the view; a link without them opens on the whole archive.
 * - `t` names the moment shown, to the minute; without it a link opens at the newest moment
 *   published.
 * - `speed` appears only when playback runs at another speed than the default.
 *
 * Playing, the layers and any selection stay out: a link always opens paused.
 */

import { type Place, placeQuery } from './geo.ts'

/** Playback speeds as links name them, in archive milliseconds per second of viewing; the
 * player's `SPEEDS` (tools/wplace-archive/bins/player/src/playback.rs). */
const SPEEDS: Record<string, number> = {
  '1s': 1_000,
  '1m': 60_000,
  '10m': 600_000,
  '1h': 3_600_000,
  '6h': 21_600_000,
  '1d': 86_400_000,
}
/** The player's speed when a link names none. */
const DEFAULT_SPEED = SPEEDS['1h']
/** The zoom a link with a place but no zoom opens at, as on Wplace. */
const DEFAULT_ZOOM = 14.5
const MINUTE_MS = 60_000
/** `2026-12-10T14:30Z`, optionally with seconds. */
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/

/** What a link asks for; what it leaves out stays as the player opens. */
export type Permalink = {
  place?: Place
  /** Unix milliseconds. */
  t?: number
  /** Archive milliseconds per second of viewing. */
  speed?: number
}

/** What a link is made from: the player's view. */
export type Shown = Place & {
  /** The moment shown and the newest moment published, Unix milliseconds. */
  t: number
  newest: number
  speed: number
}

/** The link in a URL's query, ignoring anything it can't read. */
export function parsePermalink(query: URLSearchParams): Permalink {
  const link: Permalink = {}
  const number = (key: string) => {
    const text = query.get(key)
    const value = text === null || text.trim() === '' ? Number.NaN : Number(text)
    return Number.isFinite(value) ? value : undefined
  }
  const [lat, lng, zoom] = [number('lat'), number('lng'), number('zoom')]
  if (lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    link.place = { lat, lng, zoom: zoom ?? DEFAULT_ZOOM }
  }
  const time = TIME.exec(query.get('t') ?? '')
  if (time) {
    const [year, month, day, hour, minute, second] = time.slice(1).map((v) => Number(v ?? 0))
    const t = Date.UTC(year, month - 1, day, hour, minute, second)
    // Date.UTC rolls over out-of-range fields (February 31st); a real moment reads back.
    if (new Date(t).getUTCDate() === day && hour < 24 && minute < 60) link.t = t
  }
  const speed = SPEEDS[query.get('speed') ?? '']
  if (speed !== undefined) link.speed = speed
  return link
}

/** The query (without `?`) linking to what `shown` shows. */
export function formatPermalink(shown: Shown): string {
  const parts = [placeQuery(shown)]
  if (shown.t < shown.newest) {
    const minute = new Date(Math.round(shown.t / MINUTE_MS) * MINUTE_MS)
    parts.push(`t=${minute.toISOString().slice(0, 16)}Z`)
  }
  const speed = Object.keys(SPEEDS).find((key) => SPEEDS[key] === shown.speed)
  if (speed && shown.speed !== DEFAULT_SPEED) parts.push(`speed=${speed}`)
  return parts.join('&')
}
