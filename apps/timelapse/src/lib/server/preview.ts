/**
 * What a link to the app unfurls as in chat apps and social sites: its title, its image (a
 * card the Worker draws at `/card.webp`, src/routes/card.webp/+server.ts) and the band on that
 * image naming the place and moment. A link to a moment gets a still; a link to a span of
 * time, an animation looping it.
 */

import { CANVAS_PIXELS, cssPerPixel, type Place, toCanvas } from '../geo.ts'
import type { Permalink } from '../permalink.ts'
import { COUNTRIES, TOWNS } from './towns.ts'

/** The card's size in pixels, as wpa-card draws it (`wpa_card::SIZE`). */
export const CARD_SIZE = [1200, 630] as const
/** The app's name, as its page title. */
export const SITE = 'Wplace timelapse'
/** The page's description (app.html). */
export const DESCRIPTION =
  'Watch the whole Wplace canvas change, up to a few minutes ago. Fly anywhere, scrub through time, and export a clip.'
/** Bumped when cards change look, so the Worker's cache stops answering with old ones. */
const CARD_VERSION = 1
const SECOND_MS = 1_000
const MINUTE_MS = 60_000
/** Views at least this deep are named for their biggest place; from `COUNTRY_ZOOM`, for its
 * country; shallower ones span too much for either. */
const TOWN_ZOOM = 9
const COUNTRY_ZOOM = 5
/** How far around a deep view a town still names it, as a street view inside a city rarely
 * holds the city's own point. */
const NEARBY_METRES = 15_000
/** Metres along a canvas pixel at the equator. */
const EQUATOR_METRES_PER_PIXEL = 40_075_016.686 / CANVAS_PIXELS

/** A span of time a link loops: Unix milliseconds, played at `speed` archive milliseconds a
 * second. */
export type Span = { start: number; end: number; speed: number }
/** A link as the card reads it: a permalink, and the span it loops, if any. */
export type Link = Permalink & { span?: Span }
/** What a card shows: a place (the whole canvas without one), at a moment or over a span. */
export type CardView = { place?: Place } & ({ t: number } | { span: Span })

/** A link's preview: what its tags say, and its card. */
export type Preview = {
  title: string
  description: string
  /** The card's path and query. */
  image: string
  imageAlt: string
}

/** What the band on a card says. */
export type Band = { title: string; line: string }

/** `t` as a card shows it: `2026-12-10 14:30 UTC`, with seconds only when it has some. */
export function formatMoment(t: number): string {
  const iso = new Date(t).toISOString()
  const seconds = iso.slice(17, 19)
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}${seconds === '00' ? '' : `:${seconds}`} UTC`
}

/** `start` to `end` as a card shows them, leaving out of `end` what it shares with `start`:
 * `2026-12-15 08:00 – 12-16 08:00 UTC`, `2026-12-16 02:00 – 08:00 UTC`. */
export function formatSpan(start: number, end: number): string {
  const [from, to] = [formatMoment(start).slice(0, -4), formatMoment(end)]
  const shared =
    from.slice(0, 10) === to.slice(0, 10) ? 11 : from.slice(0, 4) === to.slice(0, 4) ? 5 : 0
  return `${from} – ${to.slice(shared)}`
}

/** `t` as links write it: `2026-12-10T14:30Z`, with seconds only when it has some. */
function linkMoment(t: number): string {
  const iso = new Date(t).toISOString()
  const seconds = iso.slice(17, 19)
  return `${iso.slice(0, 16)}${seconds === '00' ? '' : `:${seconds}`}Z`
}

/** The view a link shows on its card, taken as it stands, or `undefined` for one without a
 * moment (it shows the newest). */
export function linkView(link: Link): CardView | undefined {
  if (link.span) return { place: link.place, span: link.span }
  return link.t === undefined ? undefined : { place: link.place, t: link.t }
}

/**
 * The view `link`'s card shows, from an archive whose newest moment is `endMs`: a link
 * without a moment shows the newest to the minute, and a moment or span reaching past the
 * newest ends there, to the second as links write it, so the card never changes once drawn.
 * `pinned` tells whether that changed the link's own view.
 */
export function resolve(link: Link, endMs: number): { view: CardView; pinned: boolean } {
  const newest = Math.floor(endMs / SECOND_MS) * SECOND_MS
  if (link.span) {
    const end = Math.min(link.span.end, newest)
    return {
      view: { place: link.place, span: { ...link.span, end } },
      pinned: end !== link.span.end,
    }
  }
  const t =
    link.t === undefined ? Math.floor(endMs / MINUTE_MS) * MINUTE_MS : Math.min(link.t, newest)
  return { view: { place: link.place, t }, pinned: t !== link.t }
}

/** The place's part of a query. */
const placeQuery = (place: Place | undefined) =>
  place ? `lat=${place.lat}&lng=${place.lng}&zoom=${place.zoom}&` : ''

/** The card's path for `view`, in the app's link vocabulary: a span starts at `t`. */
export function cardPath(view: CardView): string {
  const when =
    't' in view
      ? `t=${linkMoment(view.t)}`
      : `t=${linkMoment(view.span.start)}&end=${linkMoment(view.span.end)}&speed=${view.span.speed / 1000}s`
  return `/card.webp?${placeQuery(view.place)}${when}`
}

/** What the Worker caches `view`'s card under: its exact numbers, so every link to the same
 * view shares a card and no two views do. */
export function cardKey(view: CardView): string {
  const when =
    't' in view
      ? `t=${view.t}`
      : `t=${view.span.start}&end=${view.span.end}&speed=${view.span.speed}`
  return `/card.webp?v=${CARD_VERSION}&${placeQuery(view.place)}${when}`
}

/**
 * The name of the view `place` shows on a card: its biggest place in view (or within 15 km of
 * it), deep enough in; its country, further out; else its coordinates.
 */
export function viewName(place: Place): string {
  if (place.zoom >= COUNTRY_ZOOM) {
    const [x, y] = toCanvas(place.lat, place.lng)
    const nearby =
      NEARBY_METRES / (EQUATOR_METRES_PER_PIXEL * Math.cos((place.lat * Math.PI) / 180))
    const half = CARD_SIZE.map((side) => Math.max(side / 2 / cssPerPixel(place.zoom), nearby))
    const inView = TOWNS.find(([, , lat, lng]) => {
      const [tx, ty] = toCanvas(lat, lng)
      // Across the antimeridian, the nearer copy of the world.
      const dx = Math.abs(((tx - x + CANVAS_PIXELS * 1.5) % CANVAS_PIXELS) - CANVAS_PIXELS / 2)
      return dx <= half[0] && Math.abs(ty - y) <= half[1]
    })
    if (inView) {
      const [name, country] = [inView[0], COUNTRIES[inView[1]]]
      if (place.zoom < TOWN_ZOOM || name === country) return country
      return `${name}, ${country}`
    }
  }
  const degrees = (v: number, positive: string, negative: string) =>
    `${Math.abs(v).toFixed(3)}° ${v < 0 ? negative : positive}`
  return `${degrees(place.lat, 'N', 'S')}, ${degrees(place.lng, 'E', 'W')}`
}

/** When `view` shows, as a card says it. */
const when = (view: CardView) =>
  't' in view ? formatMoment(view.t) : formatSpan(view.span.start, view.span.end)

/**
 * The preview of `link`, from an archive whose newest moment is `endMs`, or unknown when its
 * manifest couldn't be read: then the image's link is the link's own, and the card route
 * pins it.
 */
export function preview(link: Link, endMs: number | undefined): Preview {
  const view = endMs === undefined ? linkView(link) : resolve(link, endMs).view
  const name = link.place ? viewName(link.place) : undefined
  // The title names the link's own moment; a link to the newest opens on a later one later.
  const own = linkView(link)
  const title = [name ?? SITE, own && when(own)].filter(Boolean).join(' · ')
  const shown = name ? `The Wplace canvas around ${name}` : 'The whole Wplace canvas'
  return {
    title,
    description: DESCRIPTION,
    image: view ? cardPath(view) : `/card.webp?${placeQuery(link.place).slice(0, -1)}`,
    imageAlt: view ? `${shown}${'t' in view ? ' at ' : ', '}${when(view)}` : shown,
  }
}

/** The band on `view`'s card, on the site at `host`. */
export function band(view: CardView, host: string): Band {
  return { title: view.place ? viewName(view.place) : SITE, line: `${when(view)} · ${host}` }
}

const attribute = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

/** `preview`'s tags for the page at `url`, as HTML. */
export function metaTags(preview: Preview, url: URL): string {
  const image = new URL(preview.image, url).href
  const tags: [string, string, string][] = [
    ['property', 'og:site_name', SITE],
    ['property', 'og:type', 'website'],
    ['property', 'og:url', url.href],
    ['property', 'og:title', preview.title],
    ['property', 'og:description', preview.description],
    ['property', 'og:image', image],
    ['property', 'og:image:type', 'image/webp'],
    ['property', 'og:image:width', String(CARD_SIZE[0])],
    ['property', 'og:image:height', String(CARD_SIZE[1])],
    ['property', 'og:image:alt', preview.imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', preview.title],
    ['name', 'twitter:description', preview.description],
    ['name', 'twitter:image', image],
    ['name', 'twitter:image:alt', preview.imageAlt],
  ]
  return tags
    .map(([key, name, content]) => `<meta ${key}="${name}" content="${attribute(content)}" />`)
    .join('\n    ')
}

/** The first moment `view` shows. */
export const earliest = (view: CardView) => ('t' in view ? view.t : view.span.start)
