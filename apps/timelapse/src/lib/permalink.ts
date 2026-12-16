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

/**
 * A speed's units as links write it, a number of archive time per second (`30s`, `45m`,
 * `1.5h`, `3d`), largest first, in milliseconds: the player's `short_name` and `parse_speed`
 * (tools/wplace-archive/bins/player/src/playback.rs).
 */
const SPEED_UNITS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }
/** The speeds the player plays: real time to a year a second. */
export const SLOWEST = SPEED_UNITS.s
export const FASTEST = 365 * SPEED_UNITS.d
/** The player's speed when a link names none. */
const DEFAULT_SPEED = SPEED_UNITS.h
const SPEED = /^(\d+(?:\.\d+)?)([dhms])$/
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
  const t = parseTime(query.get('t'))
  if (t !== undefined) link.t = t
  const speed = SPEED.exec(query.get('speed') ?? '')
  if (speed) {
    const value = Number(speed[1]) * SPEED_UNITS[speed[2] as keyof typeof SPEED_UNITS]
    if (value >= SLOWEST && value <= FASTEST) link.speed = value
  }
  return link
}

/** The moment `text` names as links write it (`2026-12-10T14:30Z`), in Unix milliseconds. */
export function parseTime(text: string | null): number | undefined {
  const time = TIME.exec(text ?? '')
  if (!time) return undefined
  const [year, month, day, hour, minute, second] = time.slice(1).map((v) => Number(v ?? 0))
  const t = Date.UTC(year, month - 1, day, hour, minute, second)
  // Date.UTC rolls over out-of-range fields (February 31st); a real moment reads back.
  return new Date(t).getUTCDate() === day && hour < 24 && minute < 60 ? t : undefined
}

/** `t` (Unix milliseconds) to the nearest minute, as links write it: `2026-12-10T14:30Z`. */
export function formatTime(t: number): string {
  const minute = new Date(Math.round(t / MINUTE_MS) * MINUTE_MS)
  return `${minute.toISOString().slice(0, 16)}Z`
}

/** The query (without `?`) linking to what `shown` shows. */
export function formatPermalink(shown: Shown): string {
  const parts = [placeQuery(shown)]
  if (shown.t < shown.newest) parts.push(`t=${formatTime(shown.t)}`)
  if (shown.speed !== DEFAULT_SPEED) parts.push(`speed=${speedName(shown.speed)}`)
  return parts.join('&')
}

/** `speed` in the largest unit it fills, to two decimals: `1s`, `45m`, `1.5h`, `3d`. */
export function speedName(speed: number): string {
  const [unit, ms] =
    Object.entries(SPEED_UNITS).find(([, ms]) => speed >= ms) ?? (['s', SPEED_UNITS.s] as const)
  return `${Number((speed / ms).toFixed(2))}${unit}`
}
