/**
 * What a link to the app unfurls as in chat apps and social sites: its title naming the place,
 * its description saying when, and its image (a card the Worker draws at `/card.webp`,
 * src/routes/card.webp/+server.ts). A link to a moment gets a still; a link to a
 * span of time, an animation looping it. A bare link uses the fixed image at /social.png.
 */

import { discordComponentEmbed, discordEmbedScript } from '@caelestis/social/discord'
import { CANVAS_PIXELS, cssPerPixel, type Place, toCanvas } from '../geo.ts'
import { formatMoment, formatSpan, type LinkLook, type Permalink, type Span } from '../permalink.ts'
import { CARD_SIZE } from '../preview.ts'
import { HISTORY_CREDIT, MUSEUM, showsHistory } from '../startup.ts'
import type { Timelapse } from './archive.ts'
import { COUNTRIES, TOWNS } from './towns.ts'

const SOCIAL_SIZE = { width: 1200, height: 630 } as const
/** Source credits below the full HD view, in pixels (wpa-card's CREDIT_HEIGHT). */
const CREDIT_HEIGHT = 48
const PREVIEW_SIZE = { width: CARD_SIZE.width, height: CARD_SIZE.height + CREDIT_HEIGHT }
/** Keep place names centred on the shared spot even when neighbouring countries
 * appear at the edges of the full HD map. */
const NAME_AREA = [1200, 630] as const
/** The player's default preview, a pixel moon over Kyoto. */
export const APP: Preview = {
  title: 'Wplace Museum · Interactive map archive and timelapse maker',
  description:
    'Rewind the Wplace map to find pixel art that’s been painted over. Search for a place, compare two dates and download a timelapse for free.',
  image: '/social.png',
  imageAlt:
    'Wplace Museum · Rewind your corner of Wplace. A pixel moon over Kyoto at wplace.museum.',
}
/** Metadata for the introduction, which can be read without loading the map. */
export const ABOUT: Preview = {
  title: 'About Wplace Museum · The history of the Wplace map',
  description:
    'See how Kyoto’s pixel art changed between August 2025 and April 2026. Learn how to find old Wplace artwork, save a timelapse and explore the collection.',
  image: '/about.png',
  imageAlt: 'Wplace.Museum above a copper dome and a lantern-lit garden at dusk in pixel art.',
}
/** Bumped when cards change look, so the Worker's cache stops answering with old ones. */
const CARD_VERSION = 8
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
export type CardView = Pick<Permalink, 'place'> & LinkLook & ({ t: number } | { span: Span })

/** A link's preview: what its tags say, and its card. */
export type Preview = {
  title: string
  description: string
  /** Includes the place when Discord uses the archive name as its heading. */
  discordDescription?: string
  historic?: boolean
  /** The image path, including the query for a rendered card. */
  image: string
  imageAlt: string
  /** X gets a replay's last moment as a standalone still. */
  twitterStill?: { image: string; alt: string }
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

/** The view a link shows on its card, taken as it stands, or `undefined` for one without a
 * moment (it shows the newest). Only a span has changes to flash. */
export function linkView(link: Permalink): CardView | undefined {
  const { place, street, theme, flash, span, t } = link
  if (span) return { place, street, theme, flash, span }
  return t === undefined ? undefined : { place, street, theme, t }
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
  const { place, street, theme, flash } = link
  if (link.span) {
    const end = Math.min(link.span.end, newest)
    if (end <= link.span.start) return { view: { place, street, theme, t: end }, pinned: true }
    return {
      view: { place, street, theme, flash, span: { ...link.span, end } },
      pinned: end !== link.span.end,
    }
  }
  const t =
    link.t === undefined ? Math.floor(endMs / MINUTE_MS) * MINUTE_MS : Math.min(link.t, newest)
  return { view: { place, street, theme, t }, pinned: t !== link.t }
}

/** The card's path for `view`, its query written as the app writes links (permalink.ts), so a
 * copied link's card and its page's `og:image` are the same card. It ends with the card's
 * version, so a crawler that kept an older look of the same view fetches the new one. */
export function cardPath(view: CardView): string {
  const query =
    'span' in view
      ? formatSpan(view.place, view.span, view)
      : formatMoment(view.place, view.t, view)
  return `/card.webp?${query}&v=${CARD_VERSION}`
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
  const street = view.street === false ? '&street=false' : ''
  const theme = view.theme === 'day' ? '&theme=day' : ''
  const flash = view.flash ? '&flash=true' : ''
  return `/card.webp?v=${CARD_VERSION}&${place}${when}${street}${theme}${flash}`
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
    const half = NAME_AREA.map((side) => Math.max(side / 2 / cssPerPixel(place.zoom), nearby))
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

/** Only links to a place, moment or span need a card drawn from the archive. */
export function hasView(link: Permalink): boolean {
  return !!link.place || link.t !== undefined || !!link.span
}

/**
 * The preview of `link`, from the live archive's bounds, or unknown when its
 * manifest couldn't be read: then the image's link is the link's own, and the card route
 * pins it. The title names the place, and the description when the card shows it; a bare link
 * gets the app's name and description.
 */
export function preview(
  link: Permalink,
  live: Pick<Timelapse, 'start' | 'end'> | undefined,
): Preview {
  if (!hasView(link)) return APP
  const view = live ? resolve(link, live.end).view : linkView(link)
  const name = link.place && viewName(link.place)
  const title = name ?? 'The whole canvas'
  const time = view ? when(view) : 'as it is now'
  const shown = name ? `The Wplace canvas around ${name}` : 'The whole Wplace canvas'
  const last = view &&
    'span' in view && {
      place: view.place,
      street: view.street,
      theme: view.theme,
      t: view.span.end,
    }
  return {
    title,
    description: `Wplace ${time}.`,
    discordDescription: `${title} ${time}.`,
    historic:
      showsHistory(view && earliest(view), live?.start) || showsHistory(link.compare, live?.start),
    image: view ? cardPath(view) : `/card.webp?${formatMoment(link.place, link.t, link)}`,
    imageAlt: view ? `${shown} ${when(view)}` : shown,
    twitterStill: last ? { image: cardPath(last), alt: `${shown} ${when(last)}` } : undefined,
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
  const png = preview.image.endsWith('.png')
  const { width, height } = png ? SOCIAL_SIZE : PREVIEW_SIZE
  const tags: [string, string, string][] = [
    ['property', 'og:site_name', MUSEUM],
    ['property', 'og:type', 'website'],
    ['property', 'og:url', url.href],
    ['property', 'og:title', preview.title],
    ['property', 'og:description', preview.description],
    ['property', 'og:image', image],
    ['property', 'og:image:type', png ? 'image/png' : 'image/webp'],
    ['property', 'og:image:width', String(width)],
    ['property', 'og:image:height', String(height)],
    ['property', 'og:image:alt', preview.imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', preview.title],
    ['name', 'twitter:description', preview.description],
    [
      'name',
      'twitter:image',
      preview.twitterStill ? new URL(preview.twitterStill.image, url).href : image,
    ],
    ['name', 'twitter:image:alt', preview.twitterStill?.alt ?? preview.imageAlt],
  ]
  const html = tags.map(
    ([key, name, content]) => `<meta ${key}="${name}" content="${attribute(content)}" />`,
  )
  const embed = discordComponentEmbed(
    {
      title: `${MUSEUM} · Timelapse archive`,
      description: preview.discordDescription ?? preview.description,
      image,
      imageAlt: preview.imageAlt,
      url: url.href,
      credits: preview.historic
        ? [`Historic snapshots: ${HISTORY_CREDIT.name} by ${HISTORY_CREDIT.maintainer}`]
        : undefined,
    },
    'Visit the museum',
  )
  html.push(discordEmbedScript(embed))
  return html.join('\n    ')
}

/** The first moment `view` shows. */
export const earliest = (view: CardView) => ('t' in view ? view.t : view.span.start)
