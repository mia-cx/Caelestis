/**
 * The app's links: Wplace's own keys plus a time, as in
 * `?lat=52.53627&lng=13.44727&zoom=12&t=2026-12-10T14:30Z` (decided in Caelestis #1293).
 *
 * - `lat`, `lng` and `zoom` name the view; a link without them opens on the whole archive.
 * - `t` names the moment shown, to the minute; without it a link opens at the newest moment
 *   published.
 * - `speed` appears only when playback runs at another speed than the default.
 * - `fit` names the size in CSS pixels of the view the link was copied from (`2560x1340`): the
 *   map, or a selection on it. Its preview card shows all of it; the player opens at `zoom`.
 *
 * A link may name a span of time to play, as embeds, exports' links and link previews do: `t`
 * starts it, and either `end` (a time, as `t`) or `span` (a length added to `t`, such as
 * `24h`, `3d` or `90m`) ends it; given both, `end` wins. Without `t` there is no span, and a
 * link with only `t` names a moment. Its pace is `speed` or `duration`, how long the span
 * plays (`15s`); with neither it plays at `SPAN_SPEED`, or faster to fit in `MAX_SPAN_PLAY`.
 *
 * Playing, the layers and any selection stay out: a link always opens paused.
 */

import { type Place, placeQuery } from './geo.ts'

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
/** `2026-12-10T14:30Z`, optionally with seconds. */
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/
/** `2560x1340`. */
const FIT = /^(\d+)x(\d+)$/

/** A stretch of time to play: Unix milliseconds, and archive milliseconds per second of
 * viewing. */
export type Span = { start: number; end: number; speed: number }

/** The size of a view in CSS pixels. */
export type Fit = { width: number; height: number }

/** A place, and the size of the view of it a link was copied from, when known. */
export type Framed = Place & { fit?: Fit }

/** What a link asks for; what it leaves out stays as the player opens. */
export type Permalink = {
  place?: Place
  /** The size of the view `place` was shown in. */
  fit?: Fit
  /** Unix milliseconds. */
  t?: number
  /** Archive milliseconds per second of viewing. */
  speed?: number
  /** Milliseconds of viewing the span plays in, as the link names it. */
  duration?: number
  /** The span to play, its speed resolved. */
  span?: Span
}

/** What a link is made from: the player's view. */
export type Shown = Framed & {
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
  const fit = FIT.exec(query.get('fit') ?? '')
  const [width, height] = [Number(fit?.[1]), Number(fit?.[2])]
  if (link.place && width > 0 && height > 0) link.fit = { width, height }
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
  const [year, month, day, hour, minute, second] = time.slice(1).map((v) => Number(v ?? 0))
  const t = Date.UTC(year, month - 1, day, hour, minute, second)
  // Date.UTC rolls over out-of-range fields (February 31st); a real moment reads back.
  return new Date(t).getUTCDate() === day && hour < 24 && minute < 60 ? t : undefined
}

/** `t` (Unix milliseconds) if a date can hold it, as a span's derived end may not. */
function moment(t: number): number | undefined {
  return Math.abs(t) <= LATEST ? t : undefined
}

/** `t` (Unix milliseconds) to the nearest minute, as links write it: `2026-12-10T14:30Z`; or
 * to the second, `2026-12-10T14:30:20Z`, its seconds left out when they're 0. */
export function formatTime(t: number, step = MINUTE_MS): string {
  const rounded = roundTo(t, step)
  const iso = new Date(rounded).toISOString()
  return `${rounded % MINUTE_MS ? iso.slice(0, 19) : iso.slice(0, 16)}Z`
}

/** `t` to the nearest multiple of `step`. */
function roundTo(t: number, step: number): number {
  return Math.round(t / step) * step
}

/** The length `text` names as a number and a unit (`90m`, `1.5h`), in milliseconds. */
function parseLength(text: string | null): number | undefined {
  const length = LENGTH.exec(text ?? '')
  const ms = length ? Number(length[1]) * UNITS[length[2] as keyof typeof UNITS] : 0
  return ms > 0 ? ms : undefined
}

/** `placeQuery(place)`, and its view's size when known: `…&fit=2560x1340`. */
export function viewQuery(place: Framed): string {
  if (!place.fit) return placeQuery(place)
  const [width, height] = [place.fit.width, place.fit.height].map((v) => Math.max(1, Math.round(v)))
  return `${placeQuery(place)}&fit=${width}x${height}`
}

/** The query (without `?`) linking to what `shown` shows. */
export function formatPermalink(shown: Shown): string {
  const parts = [viewQuery(shown)]
  if (shown.t < shown.newest) parts.push(`t=${formatTime(shown.t)}`)
  if (shown.speed !== DEFAULT_SPEED) parts.push(`speed=${speedName(shown.speed)}`)
  return parts.join('&')
}

/** The query (without `?`) linking to `place` and its `fit`, if any, playing `span`, in its
 * shortest form: `t` and `span`, its ends to the second (a whole minute written as one, so rounding never
 * moves either end); and the pace only when it isn't the default, as whichever of `speed`
 * and `duration` names it exactly in fewer characters. */
export function formatSpan(place: Framed | undefined, { start, end, speed }: Span): string {
  const length = end - start
  const named = exactName(roundTo(end, SECOND_MS) - roundTo(start, SECOND_MS))
  const parts = [
    ...(place ? [viewQuery(place)] : []),
    `t=${formatTime(start, SECOND_MS)}`,
    named ? `span=${named}` : `end=${formatTime(end, SECOND_MS)}`,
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
  return parts.join('&')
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
