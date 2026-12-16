/**
 * Embeds: the timelapse looping a span of time at one view, in an iframe on another site, as
 * in `/embed?lat=48.8566&lng=2.3522&zoom=13&start=2026-12-10T12:00Z&span=24h`. It takes the
 * app's links (`permalink.ts`); without a span it loops the last day published.
 */

import { placeQuery } from './geo.ts'
import { formatSpan, loopSpeed, parsePermalink, type Span } from './permalink.ts'

/** The snippet's size in CSS pixels, a 16:9 frame. */
export const EMBED_SIZE = { width: 640, height: 360 }
/** The embed's strip under the map, in CSS pixels (`--strip` in routes/embed/+page.svelte):
 * the map is the frame above it. */
export const STRIP = 44
/** The iframe's accessible name. */
const TITLE = 'Wplace timelapse'
/** What an embed of a moment loops: the day up to it. */
const DAY_MS = 86_400_000

/** The `<iframe>` showing the embed at `src`, `width` × `height` CSS pixels. */
export function embedCode(src: string, { width, height } = EMBED_SIZE): string {
  const url = src.replaceAll('&', '&amp;')
  return `<iframe src="${url}" width="${width}" height="${height}" title="${TITLE}" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`
}

/** The span an embed of the moment `t` loops: the day up to it, at the default pace. */
export function dayBefore(t: number): Span {
  return { start: t - DAY_MS, end: t, speed: loopSpeed(DAY_MS) }
}

/** Pages whose links embed: the app and its embeds. */
const EMBEDDABLE = ['/', '/embed']
/** How long a site may keep an oEmbed answer, in seconds. */
export const OEMBED_CACHE_AGE = 86_400

/**
 * The oEmbed answer (https://oembed.com) to `request`, an `/oembed` URL whose `url` is a link
 * into the app on the same origin, or an embed: a `rich` iframe of it, an app link's span or
 * the day up to its moment, within `maxwidth` × `maxheight` if given. Undefined for any other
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
  const src = `${request.origin}/embed?${embedQuery(link)}`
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

/** The embed's query for `link`: an embed's own, or an app link's view and span, or the day
 * up to its moment. */
function embedQuery(link: URL): string {
  if (link.pathname === '/embed') return link.searchParams.toString()
  const { place, t, span } = parsePermalink(link.searchParams)
  const played = span ?? (t !== undefined ? dayBefore(t) : undefined)
  if (played) return formatSpan(place, played)
  return place ? placeQuery(place) : ''
}
