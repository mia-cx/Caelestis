/**
 * The app's links: Wplace's own keys plus a time, as in
 * `?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z` (decided in Caelestis #1293).
 *
 * - `lat`, `lng` and `zoom` name the view; a link without them opens on the whole archive.
 * - `t` names the moment shown, to the second; without it a link opens at the newest moment
 *   published.
 * - `speed` appears only when playback runs at another speed than the default.
 * - `compare` pins a second moment to the left of `t` on the full map.
 * - `street=false` hides the street map. It is on by default.
 * - `flash=true` flashes pixels white as they change during playback, in the link's preview too.
 * - `theme=day` draws the link's preview in the day theme. Previews are drawn at night by
 *   default. The page keeps the viewer's own theme.
 *
 * A link may name a span of time to play, as embeds, exports' links and link previews do: `t`
 * starts it, and either `end` (a time, as `t`) or `span` (a length added to `t`, such as
 * `24h`, `3d` or `90m`) ends it; given both, `end` wins. Without `t` there is no span, and a
 * link with only `t` names a moment. Its pace is `speed` or `duration`, how long the span
 * plays (`15s`); with neither it plays at `SPAN_SPEED`, or faster to fit in `MAX_SPAN_PLAY`.
 *
 * Playback state, other layers and any selection stay out. A link always opens paused.
 */

import { type Place, placeQuery } from './geo.ts'
import type { Theme } from './theme.ts'

/**
 * The units links write lengths and speeds in (`30s`, `45m`, `1.5h`, `3d`), largest first, in
 * milliseconds: as the player's `short_name` and `parse_speed`
 * (tools/wplace-archive/bins/player/src/playback.rs).
 */
const UNITS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }
/** The speeds the player plays: real time to a year a second. */
const SLOWEST = UNITS.s
const FASTEST = 365 * UNITS.d
/** The player's speed when a link names none. */
const DEFAULT_SPEED = UNITS.h
/** A span's speed when its link names no speed or duration: six hours a second... */
const SPAN_SPEED = 6 * UNITS.h
/** ...unless that takes longer than this many milliseconds of viewing; then it plays in this. */
const MAX_SPAN_PLAY = 30_000
const LENGTH = /^(\d+(?:\.\d+)?)([dhms])$/
/** The zoom a link with a place but no zoom opens at, as on Wplace. */
const DEFAULT_ZOOM = 14.5
const MINUTE_MS = 60_000
const SECOND_MS = 1_000
/** The furthest a date reaches from 1970 either way, in milliseconds. */
const LATEST = 8.64e15
/** `2026-12-10T14:30Z`, optionally with seconds and milliseconds. */
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{3}))?)?Z$/

/** A stretch of time to play: Unix milliseconds, and archive milliseconds per second of
 * viewing. */
export type Span = { start: number; end: number; speed: number }

/** What a link asks for; what it leaves out stays as the player opens. */
export type Permalink = {
  place?: Place
  /** Show the street map unless explicitly disabled. */
  street?: boolean
  /** The theme its preview is drawn in: night unless it names day. */
  theme?: Theme
  /** Flash what playback changes. */
  flash?: boolean
  /** Unix milliseconds. */
  t?: number
  /** A left-hand moment to compare with the one at `t`. */
  compare?: number
  /** Archive milliseconds per second of viewing. */
  speed?: number
  /** Milliseconds of viewing the span plays in, as the link names it. */
  duration?: number
  /** The span to play, its speed resolved. */
  span?: Span
}

/** How a link's view is drawn. */
export type LinkLook = Pick<Permalink, 'street' | 'theme' | 'flash'>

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
  const street = query.get('street')
  if (street === 'true' || street === 'false') link.street = street === 'true'
  const theme = query.get('theme')
  if (theme === 'day' || theme === 'night') link.theme = theme
  if (query.get('flash') === 'true') link.flash = true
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
  const speed = parseLength(query.get('speed'))
  if (speed !== undefined && speed >= SLOWEST && speed <= FASTEST) link.speed = speed
  const duration = parseLength(query.get('duration'))
  if (duration !== undefined) link.duration = duration
  // `t` starts a span when an `end` or a `span` follows it, `end` first; alone it's a moment.
  const [end, length] = [parseTime(query.get('end')), parseLength(query.get('span'))]
  const to =
    t === undefined ? undefined : (end ?? (length !== undefined ? moment(t + length) : undefined))
  if (t !== undefined && to !== undefined && t < to) {
    link.span = { start: t, end: to, speed: link.speed ?? loopSpeed(to - t, duration) }
  }
  const compare = parseTime(query.get('compare'))
  if (compare !== undefined && t !== undefined && !link.span) link.compare = compare
  return link
}

/** The speed that plays `length` milliseconds of archive in `duration` milliseconds of
 * viewing, within the speeds the player plays. Without a duration, `SPAN_SPEED`, or faster
 * to play it in `MAX_SPAN_PLAY`. */
export function loopSpeed(length: number, duration?: number): number {
  const speed =
    duration === undefined
      ? Math.max(SPAN_SPEED, length / (MAX_SPAN_PLAY / 1000))
      : length / (duration / 1000)
  return Math.min(FASTEST, Math.max(SLOWEST, speed))
}

/** The moment `text` names as links write it (`2026-12-10T14:30Z`), in Unix milliseconds. */
export function parseTime(text: string | null): number | undefined {
  const time = TIME.exec(text ?? '')
  if (!time) return undefined
  const [year, month, day, hour, minute, second, ms] = time.slice(1).map((v) => Number(v ?? 0))
  const t = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  // Date.UTC rolls over out-of-range fields (February 31st); a real moment reads back.
  return new Date(t).getUTCDate() === day && hour < 24 && minute < 60 && second < 60 ? t : undefined
}

/** `t` (Unix milliseconds) if a date can hold it, as a span's derived end may not. */
function moment(t: number): number | undefined {
  return Math.abs(t) <= LATEST ? t : undefined
}

/** The second shown at the playhead, in Unix milliseconds. */
export function displayedSecond(t: number): number {
  return Math.floor(t / SECOND_MS) * SECOND_MS
}

/** Keep exact replay endpoints, including a legacy span ending between seconds. */
export function formatTime(t: number): string {
  const iso = new Date(t).toISOString()
  if (t % SECOND_MS) return iso
  return `${t % MINUTE_MS ? iso.slice(0, 19) : iso.slice(0, 16)}Z`
}

/** The length `text` names as a number and a unit (`90m`, `1.5h`), in milliseconds. */
function parseLength(text: string | null): number | undefined {
  const length = LENGTH.exec(text ?? '')
  const ms = length ? Number(length[1]) * UNITS[length[2] as keyof typeof UNITS] : 0
  return ms > 0 ? ms : undefined
}

/** The query (without `?`) linking to what `shown` shows. */
export function formatPermalink(shown: Shown, look?: LinkLook): string {
  const t = shown.t < shown.newest ? displayedSecond(shown.t) : undefined
  return formatMoment(shown, t, look, shown.speed)
}

/** Keep both sides in screen order, even while the left one follows the playhead. */
export function formatComparison(
  place: Place,
  left: number,
  right: number,
  look?: LinkLook,
): string {
  return `${formatMoment(place, Math.floor(right), look)}&compare=${formatTime(Math.floor(left))}`
}

/** `look` as links write it: only what differs from the defaults. */
function lookParts({ street, theme, flash }: LinkLook): string[] {
  return [
    ...(street === false ? ['street=false'] : []),
    ...(theme === 'day' ? ['theme=day'] : []),
    ...(flash ? ['flash=true'] : []),
  ]
}

/** A moment at a place, or the latest view when no time is given. */
export function formatMoment(
  place: Place | undefined,
  t?: number,
  look: LinkLook = {},
  speed = DEFAULT_SPEED,
): string {
  const parts = place ? [placeQuery(place)] : []
  if (t !== undefined) parts.push(`t=${formatTime(t)}`)
  if (speed !== DEFAULT_SPEED) parts.push(`speed=${speedName(speed)}`)
  return [...parts, ...lookParts(look)].join('&')
}

/** Write both UTC endpoints so readers can check the dates at a glance. Include a
 * non-default pace as whichever of `speed` and `duration` names it exactly in fewer characters. */
export function formatSpan(
  place: Place | undefined,
  { start, end, speed }: Span,
  look: LinkLook = {},
): string {
  const length = end - start
  const parts = [
    ...(place ? [placeQuery(place)] : []),
    `t=${formatTime(start)}`,
    `end=${formatTime(end)}`,
  ]
  if (!near(speed, loopSpeed(length))) {
    const paces = Object.entries({ speed, duration: (length / speed) * 1000 }).flatMap(
      ([key, ms]) => {
        const name = exactName(ms)
        return name ? [`${key}=${name}`] : []
      },
    )
    const [shortest = `speed=${speedName(speed)}`] = paces.sort((a, b) => a.length - b.length)
    parts.push(shortest)
  }
  return [...parts, ...lookParts(look)].join('&')
}

/** `ms` as its shortest name in one unit to at most two decimals (`90m`, `1d`), if one reads
 * back exactly. */
function exactName(ms: number): string | undefined {
  const names = Object.entries(UNITS)
    .map(([unit, size]) => `${Number((ms / size).toFixed(2))}${unit}`)
    .filter((name) => {
      const back = parseLength(name)
      return back !== undefined && near(back, ms)
    })
  return names.sort((a, b) => a.length - b.length)[0]
}

/** Whether `a` and `b` are equal but for floating-point rounding. */
function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))
}

/** `speed` in the largest unit it fills, to two decimals, as the player's speed button names
 * it: `1s`, `45m`, `1.5h`, `3d`. */
function speedName(speed: number): string {
  const [unit, ms] =
    Object.entries(UNITS).find(([, ms]) => speed >= ms) ?? (['s', UNITS.s] as const)
  return `${Number((speed / ms).toFixed(2))}${unit}`
}
