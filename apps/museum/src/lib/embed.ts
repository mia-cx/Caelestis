/**
 * Embeds: the timelapse looping a span of time at one view, in an iframe on another site, as
 * in `/embed?lat=48.8566&lng=2.3522&zoom=13&t=2026-12-10T12:00Z&end=2026-12-11T12:00Z`. It takes the app's
 * links (`permalink.ts`): a span, or the day up to a lone moment, or without either the last
 * day published.
 */

import { placeQuery } from './geo.ts'
import { formatSpan, loopSpeed, type Permalink, parsePermalink, type Span } from './permalink.ts'
import { MUSEUM } from './startup.ts'

/** The snippet's size in CSS pixels, a 16:9 frame. */
export const EMBED_SIZE = { width: 640, height: 360 }
/** The embed's strip under the map, in CSS pixels (`--strip` in routes/embed/+page.svelte):
 * the map is the frame above it. */
export const STRIP = 44
/** The narrowest embed whose strip fits its controls in their narrow layout: play, a usable
 * scrubber, the short time and the theme button, in CSS pixels. */
const MIN_WIDTH = 240
/** The map in a snippet's frame, above its strip: what an embed's zoom is chosen for. */
export const EMBED_MAP = { width: EMBED_SIZE.width, height: EMBED_SIZE.height - STRIP }
/** The iframe's accessible name. */
const TITLE = 'Wplace timelapse'
/** What an embed of a moment loops: the day up to it. */
const DAY_MS = 86_400_000

/** The `<iframe>` showing the embed at `src`, `width` × `height` CSS pixels. */
export function embedCode(src: string, { width, height } = EMBED_SIZE): string {
  const url = src.replaceAll('&', '&amp;')
  return `<iframe src="${url}" width="${width}" height="${height}" title="${TITLE}" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`
}

/** The span an embed of the moment `t` loops: the day up to it, at `speed`, or in `duration`,
 * or at the default pace. */
export function dayBefore(
  t: number,
  { speed, duration }: Pick<Permalink, 'speed' | 'duration'> = {},
): Span {
  return { start: t - DAY_MS, end: t, speed: speed ?? loopSpeed(DAY_MS, duration) }
}

/** The span an embed of `link` loops: its span, or the day up to its moment at the link's pace;
 * none for a link without either, which loops the last day published. */
export function embedSpan(link: Permalink): Span | undefined {
  return link.span ?? (link.t !== undefined ? dayBefore(link.t, link) : undefined)
}

/** What an embed's link lets the viewer do: move and zoom the map (`interactive=true`), and use
 * the embed's own controls, unless the host page draws them (`controls=false`). */
export function embedOptions(query: URLSearchParams) {
  return {
    interactive: query.get('interactive') === 'true',
    controls: query.get('controls') !== 'false',
  }
}

/** Pages whose links embed: the app and its embeds. */
const EMBEDDABLE = ['/', '/embed']
/** How long a site may keep an oEmbed answer, in seconds. */
export const OEMBED_CACHE_AGE = 86_400

/**
 * Returns a rich oEmbed iframe for a player or embed link on the same origin, including the
 * museum's www alias. Plays the link's span or the day up to its moment within the requested
 * size. Returns undefined for other links or when the controls leave no room for the map.
 */
export function oembed(request: URL) {
  const query = request.searchParams
  const link = URL.parse(query.get('url') ?? '')
  // The www redirect preserves the nested replay URL in the query.
  if (link?.origin === 'https://www.wplace.museum') link.hostname = 'wplace.museum'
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
  // Limits too small for the strip's controls get no embed; at 16:9 that also leaves a map.
  if (width < MIN_WIDTH) return
  // A smaller frame zooms out by as much as its map shrank, so the same area stays in it. The
  // strip keeps its height, so a narrowed map shrinks more down than across.
  const shrink = Math.min(width / EMBED_MAP.width, (height - STRIP) / EMBED_MAP.height)
  const src = `${request.origin}/embed?${embedQuery(link, Math.log2(shrink))}`
  return {
    version: '1.0',
    type: 'rich',
    title: TITLE,
    provider_name: MUSEUM,
    provider_url: `${request.origin}/`,
    html: embedCode(src, { width, height }),
    width,
    height,
    cache_age: OEMBED_CACHE_AGE,
  }
}

/** The embed's query for `link`, its zoom moved by `zoomBy`: an embed's own, or an app link's
 * view, look and span, or the day up to its moment. */
function embedQuery(link: URL, zoomBy: number): string {
  const parsed = parsePermalink(link.searchParams)
  const { place } = parsed
  const fitted = place && { ...place, zoom: place.zoom + zoomBy }
  if (link.pathname === '/embed') {
    const query = new URLSearchParams(link.searchParams)
    if (fitted) query.set('zoom', String(Number(fitted.zoom.toFixed(2))))
    return query.toString()
  }
  const played = embedSpan(parsed)
  if (played) return formatSpan(fitted, played, { street: parsed.street, flash: parsed.flash })
  // The last day published, at the link's pace and with its look if it names them.
  const query = new URLSearchParams(fitted ? placeQuery(fitted) : '')
  for (const key of ['speed', 'duration', 'street', 'flash']) {
    const value = link.searchParams.get(key)
    if (value !== null) query.set(key, value)
  }
  return query.toString()
}
