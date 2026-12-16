/**
 * What a link to the app unfurls as in chat apps and social sites: its title naming the place,
 * its description saying when, and its image (a card the Worker draws at `/card.webp`,
 * src/routes/card.webp/+server.ts), the art alone. A link to a moment gets a still; a link to a
 * span of time, an animation looping it. A bare link to the app introduces it.
 */

import { CANVAS_PIXELS, cssPerPixel, type Place, placeQuery, toCanvas } from '../geo.ts'
import { formatTime, type Permalink, type Span, formatSpan as spanQuery } from '../permalink.ts'
import { COUNTRIES, TOWNS } from './towns.ts'

/** The card's size in pixels, as wpa-card draws it (`wpa_card::SIZE`). */
export const CARD_SIZE = [1200, 630] as const
/** Whose site it is, above every preview's title. */
const SITE = 'Caelestis'
/** The app's name, as its page title: a bare link's title. */
const APP = 'Wplace timelapse'
/** The page's description (app.html): a bare link's. */
const DESCRIPTION =
  'Replay the Wplace canvas up to a few minutes ago. Fly anywhere, scrub back through time, and share a link or a clip.'
/** Bumped when cards change look, so the Worker's cache stops answering with old ones. */
const CARD_VERSION = 2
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

/** A UTC day as a preview says it: `10 Dec 2026`. */
const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

/** `t`'s UTC time of day: `14:30`, with seconds only when it has some. */
function clock(t: number): string {
  const time = new Date(t).toISOString().slice(11, 19)
  return time.endsWith(':00') ? time.slice(0, 5) : time
}

/** When `view` shows, as a preview says it: `on 10 Dec 2026 at 14:30 UTC`, `on 16 Dec 2026
 * from 02:00 to 08:00 UTC`, `from 15 Dec 2026 08:00 to 16 Dec 2026 08:00 UTC`. */
function when(view: CardView): string {
  if ('t' in view) return `on ${DAY.format(view.t)} at ${clock(view.t)} UTC`
  const { start, end } = view.span
  const [from, to] = [DAY.format(start), DAY.format(end)]
  if (from === to) return `on ${from} from ${clock(start)} to ${clock(end)} UTC`
  return `from ${from} ${clock(start)} to ${to} ${clock(end)} UTC`
}

/** The place a link's card shows: its own, zoomed so all of the view it was copied from (its
 * `fit`) fits the card, down to a hundredth of a level as links write it. */
function cardPlace({ place, fit }: Permalink): Place | undefined {
  if (!place || !fit) return place
  const zoomBy = Math.log2(Math.min(CARD_SIZE[0] / fit.width, CARD_SIZE[1] / fit.height))
  // The epsilon keeps a zoom already in hundredths, as 9.17 * 100 may land just under 917.
  return { ...place, zoom: Math.floor((place.zoom + zoomBy) * 100 + 1e-9) / 100 }
}

/** The view a link shows on its card, taken as it stands, or `undefined` for one without a
 * moment (it shows the newest). */
export function linkView(link: Permalink): CardView | undefined {
  const place = cardPlace(link)
  if (link.span) return { place, span: link.span }
  return link.t === undefined ? undefined : { place, t: link.t }
}

/**
 * The view `link`'s card shows, from an archive whose newest moment is `endMs`: a link
 * without a moment shows the newest to the minute, and a moment or span reaching past the
 * newest ends there, to the second as links write it, so the card never changes once drawn;
 * a span starting at or after the newest is a still of it. `pinned` tells whether that changed
 * the link's own view.
 */
export function resolve(link: Permalink, endMs: number): { view: CardView; pinned: boolean } {
  const newest = Math.floor(endMs / SECOND_MS) * SECOND_MS
  const place = cardPlace(link)
  if (link.span) {
    const end = Math.min(link.span.end, newest)
    if (end <= link.span.start) return { view: { place, t: end }, pinned: true }
    return { view: { place, span: { ...link.span, end } }, pinned: end !== link.span.end }
  }
  const t =
    link.t === undefined ? Math.floor(endMs / MINUTE_MS) * MINUTE_MS : Math.min(link.t, newest)
  return { view: { place, t }, pinned: t !== link.t }
}

/** The card's path for `view`, its query written as the app writes links (permalink.ts), so a
 * copied link's card and its page's `og:image` are the same card. It ends with the card's
 * version, so a crawler that kept an older look of the same view fetches the new one. */
export function cardPath(view: CardView): string {
  const version = `&v=${CARD_VERSION}`
  if ('span' in view) return `/card.webp?${spanQuery(view.place, view.span)}${version}`
  const place = view.place ? `${placeQuery(view.place)}&` : ''
  return `/card.webp?${place}t=${formatTime(view.t, SECOND_MS)}${version}`
}

/** What the Worker caches `view`'s card under: its numbers, so every link to the same view
 * shares a card and no two views do. A pace is keyed to the archive millisecond a second, as
 * one written in other words (`span` or `end`, `speed` or `duration`) may differ past that. */
export function cardKey(view: CardView): string {
  const { lat, lng, zoom } = view.place ?? {}
  const place = view.place ? `lat=${lat}&lng=${lng}&zoom=${zoom}&` : ''
  const when =
    't' in view
      ? `t=${view.t}`
      : `t=${view.span.start}&end=${view.span.end}&speed=${Math.round(view.span.speed)}`
  return `/card.webp?v=${CARD_VERSION}&${place}${when}`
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

/**
 * The preview of `link`, from an archive whose newest moment is `endMs`, or unknown when its
 * manifest couldn't be read: then the image's link is the link's own, and the card route
 * pins it. The title names the place, and the description when the card shows it; a bare link
 * gets the app's name and description.
 */
export function preview(link: Permalink, endMs: number | undefined): Preview {
  const view = endMs === undefined ? linkView(link) : resolve(link, endMs).view
  const place = cardPlace(link)
  const name = place && viewName(place)
  const shown = name ? `The Wplace canvas around ${name}` : 'The whole Wplace canvas'
  const bare = !place && !linkView(link)
  return {
    title: bare ? APP : (name ?? 'The whole canvas'),
    description: bare ? DESCRIPTION : view ? `Wplace ${when(view)}.` : 'Wplace as it is now.',
    image: view ? cardPath(view) : `/card.webp?${place ? placeQuery(place) : ''}`,
    imageAlt: view ? `${shown} ${when(view)}` : shown,
  }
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
