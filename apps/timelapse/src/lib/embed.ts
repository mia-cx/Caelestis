/**
 * Embeds: the timelapse looping a stretch of time at one view, in an iframe on another site,
 * as in `/embed?lat=48.8566&lng=2.3522&zoom=13&from=2026-12-10T12:00Z&to=2026-12-11T12:00Z`.
 *
 * - `lat`, `lng` and `zoom` name the view, as in the app's links; without them, the whole map.
 * - `from` and `to` name the span, as links write `t`. Without `to` it ends at the newest
 *   moment, without `from` a day before `to`; the player keeps both within the archive.
 * - `speed`, as links write it, only when the span shouldn't play in about `LOOP_SECONDS`.
 *
 * An app link reads as an embed too, its `t` ending the span, so `/oembed` takes either.
 */

import { type Place, placeQuery } from './geo.ts'
import { FASTEST, formatTime, parsePermalink, parseTime, SLOWEST, speedName } from './permalink.ts'

/** Seconds of viewing a span plays in when its embed names no speed. */
export const LOOP_SECONDS = 15
/** The snippet's size in CSS pixels, a 16:9 frame. */
export const EMBED_SIZE = { width: 640, height: 360 }
/** The iframe's accessible name. */
const TITLE = 'Wplace timelapse'

/** What an embed asks for; what it leaves out the player decides. */
export type Embed = {
  place?: Place
  /** Unix milliseconds. */
  from?: number
  to?: number
  /** Archive milliseconds per second of viewing. */
  speed?: number
}

/** The embed in a URL's query, ignoring anything it can't read. */
export function parseEmbed(query: URLSearchParams): Embed {
  const { place, t, speed } = parsePermalink(query)
  return { place, from: parseTime(query.get('from')), to: parseTime(query.get('to')) ?? t, speed }
}

/** The query (without `?`) of the embed showing `embed`. */
export function formatEmbed({ place, from, to, speed }: Embed): string {
  return [
    place && placeQuery(place),
    from !== undefined && `from=${formatTime(from)}`,
    to !== undefined && `to=${formatTime(to)}`,
    speed !== undefined && `speed=${speedName(speed)}`,
  ]
    .filter(Boolean)
    .join('&')
}

/** The speed that plays `span` (Unix milliseconds) in about `LOOP_SECONDS`, within the
 * speeds the player plays. */
export function loopSpeed([from, to]: [number, number]): number {
  return Math.min(FASTEST, Math.max(SLOWEST, (to - from) / LOOP_SECONDS))
}

/** The `<iframe>` showing the embed at `src`, `width` × `height` CSS pixels. */
export function embedCode(src: string, { width, height } = EMBED_SIZE): string {
  const url = src.replaceAll('&', '&amp;')
  return `<iframe src="${url}" width="${width}" height="${height}" title="${TITLE}" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`
}

/** Pages whose links embed: the app and its embeds. */
const EMBEDDABLE = ['/', '/embed']
/** How long a site may keep an oEmbed answer, in seconds. */
export const OEMBED_CACHE_AGE = 86_400

/**
 * The oEmbed answer (https://oembed.com) to `request`, an `/oembed` URL whose `url` is a link
 * into the app on the same origin, or an embed: a `rich` iframe of its view, an app link's
 * moment ending the span, within `maxwidth` × `maxheight` if given. Undefined for any other
 * link.
 */
export function oembed(request: URL) {
  const query = request.searchParams
  const link = URL.parse(query.get('url') ?? '')
  if (!link || link.origin !== request.origin || !EMBEDDABLE.includes(link.pathname)) return
  const room = (key: string, size: number) => {
    const max = Number(query.get(key))
    return max > 0 ? max / size : 1
  }
  const scale = Math.min(
    1,
    room('maxwidth', EMBED_SIZE.width),
    room('maxheight', EMBED_SIZE.height),
  )
  const width = Math.floor(EMBED_SIZE.width * scale)
  const height = Math.floor(EMBED_SIZE.height * scale)
  const src = `${request.origin}/embed?${formatEmbed(parseEmbed(link.searchParams))}`
  return {
    version: '1.0',
    type: 'rich',
    title: TITLE,
    provider_name: TITLE,
    provider_url: `${request.origin}/`,
    html: embedCode(src, { width, height }),
    width,
    height,
    cache_age: OEMBED_CACHE_AGE,
  }
}
