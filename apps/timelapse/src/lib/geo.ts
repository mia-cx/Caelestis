/**
 * Where things are on the map, in the terms the page needs: latitude and longitude, web-map
 * zoom levels, and Wplace's tiles. Wplace's canvas is the Web Mercator world cut into
 * 2048 × 2048 tiles of 1000 × 1000 pixels: tile (x, y) is slippy tile 11/x/y.
 */

/** A spot on the map: degrees, and a web-map zoom level when it has one. */
export type Spot = { lat: number; lng: number; zoom?: number }

/** A view of the map: its centre and web-map zoom level. */
export type Place = { lat: number; lng: number; zoom: number }

/** A web map's tile side in CSS pixels, at every zoom level. */
const MAP_TILE = 512
/** Wplace tiles along each side of the world, and pixels along each side of a tile. */
const TILES = 2048
export const TILE_PIXELS = 1000
/** The latitude where the Mercator square ends. */
const MAX_LAT = 85.05112877980659

/** The world point under `lat`/`lng`, from 0 to 1 across (wrapping) and down. */
function project(lat: number, lng: number): [number, number] {
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180
  const x = ((((lng + 180) / 360) % 1) + 1) % 1
  const y = (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2
  return [x, y]
}

/** The latitude and longitude at world point `x`, `y` (0 to 1), longitude in -180..180. */
function unproject(x: number, y: number): { lat: number; lng: number } {
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
  const lng = (((x % 1) + 1) % 1) * 360 - 180
  return { lat, lng }
}

/** Pixels along each side of Wplace's canvas: the world. */
export const CANVAS_PIXELS = TILES * TILE_PIXELS

/** The canvas pixel position of `lat`/`lng`: `x` from 0 to `CANVAS_PIXELS` across, `y` down. */
export function toCanvas(lat: number, lng: number): [number, number] {
  const [x, y] = project(lat, lng)
  return [x * CANVAS_PIXELS, y * CANVAS_PIXELS]
}

/** The latitude and longitude at canvas pixel position `x`, `y`. */
export function fromCanvas(x: number, y: number): { lat: number; lng: number } {
  return unproject(x / CANVAS_PIXELS, y / CANVAS_PIXELS)
}

/** CSS pixels a canvas pixel spans on a map at web-map zoom `zoom`. */
export function cssPerPixel(zoom: number): number {
  return (MAP_TILE * 2 ** zoom) / CANVAS_PIXELS
}

/** The spot `dx`, `dy` CSS pixels from the centre of a map showing `place`. */
export function spotAt(place: Place, dx: number, dy: number): Spot {
  const world = MAP_TILE * 2 ** place.zoom
  const [x, y] = project(place.lat, place.lng)
  return {
    ...unproject(x + dx / world, Math.max(0, Math.min(1, y + dy / world))),
    zoom: place.zoom,
  }
}

/** An area of the map in degrees. `east` may run past 180 for an area across the antimeridian. */
export type Bounds = [west: number, south: number, east: number, north: number]

/** Room left around an area fitted to the map, as a share of the map's side. */
const FIT_MARGIN = 1.2
/** The deepest a fitted area opens, so a city-state still shows its surroundings. */
const FIT_MAX_ZOOM = 8

/** The view showing all of `bounds` on a `width` × `height` CSS pixel map. */
export function framing([west, south, east, north]: Bounds, width: number, height: number): Place {
  const top = project(north, 0)[1]
  const bottom = project(south, 0)[1]
  const zoom = Math.log2(
    Math.min(width / ((east - west) / 360), height / (bottom - top)) / MAP_TILE / FIT_MARGIN,
  )
  const { lat } = unproject(0, (top + bottom) / 2)
  const { lng } = unproject((west + east) / 2 / 360 + 0.5, 0)
  return { lat, lng, zoom: Math.min(zoom, FIT_MAX_ZOOM) }
}

/** The Wplace tile at `lat`/`lng`. */
export function tileAt(lat: number, lng: number): { x: number; y: number } {
  const [x, y] = project(lat, lng)
  const clamp = (v: number) => Math.min(TILES - 1, Math.floor(v * TILES))
  return { x: clamp(x), y: clamp(y) }
}

/** Wplace's link to `place` (its own `lat`, `lng` and `zoom` keys). */
export function wplaceLink(place: Place): string {
  return `https://wplace.live/?${placeQuery(place)}`
}

/** The centre a link will actually open at, to about a metre. */
export function linkCentre({ lat, lng }: Spot) {
  return { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) }
}

/** `lat=…&lng=…&zoom=…`, to about a metre and a hundredth of a zoom level. */
export function placeQuery(place: Place): string {
  const { lat, lng } = linkCentre(place)
  return `lat=${lat}&lng=${lng}&zoom=${Number(place.zoom.toFixed(2))}`
}

const NUMBER = String.raw`[-+]?\d+(?:\.\d+)?`
/** "48.8566, 2.3522" or "48.8566° N 2.3522° E": a latitude and a longitude, each with an
 * optional degree sign and hemisphere. */
const PAIR = new RegExp(
  String.raw`^(${NUMBER})\s*°?\s*([NS])?\s*[,;\s]\s*(${NUMBER})\s*°?\s*([EW])?$`,
  'i',
)
/** OpenStreetMap's `#map=zoom/lat/lng`. */
const OSM_HASH = new RegExp(`map=(${NUMBER})/(${NUMBER})/(${NUMBER})`)
/** Google Maps' `@lat,lng,zoomz`. */
const GOOGLE_AT = new RegExp(`@(${NUMBER}),(${NUMBER}),(${NUMBER})z`)

/**
 * The spot `text` names: a latitude and longitude ("48.8566, 2.3522", also with degree signs
 * and N/S/E/W), or a pasted map link: Wplace's or this app's (`lat`, `lng`, `zoom`),
 * OpenStreetMap's (`#map=` or `mlat`/`mlon`) or Google Maps' (`@lat,lng,zoomz`).
 */
export function parseSpot(text: string): Spot | undefined {
  const trimmed = text.trim()
  const pair = PAIR.exec(trimmed)
  if (pair) {
    const [, lat, ns, lng, ew] = pair
    const sign = (hemisphere: string | undefined, negative: string) =>
      hemisphere?.toUpperCase() === negative ? -1 : 1
    return valid({ lat: sign(ns, 'S') * Number(lat), lng: sign(ew, 'W') * Number(lng) })
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const query = url.searchParams
  const number = (key: string) => (query.has(key) ? Number(query.get(key)) : undefined)
  const osm = OSM_HASH.exec(url.hash)
  const google = GOOGLE_AT.exec(url.pathname)
  const spot = osm
    ? { lat: Number(osm[2]), lng: Number(osm[3]), zoom: Number(osm[1]) }
    : google
      ? { lat: Number(google[1]), lng: Number(google[2]), zoom: Number(google[3]) }
      : query.has('mlat')
        ? { lat: number('mlat'), lng: number('mlon'), zoom: number('zoom') }
        : { lat: number('lat'), lng: number('lng'), zoom: number('zoom') }
  return valid(spot)
}

/** `spot` if its coordinates are on the globe, with its zoom only when that is a number. */
function valid({
  lat,
  lng,
  zoom,
}: {
  lat?: number
  lng?: number
  zoom?: number
}): Spot | undefined {
  if (lat === undefined || lng === undefined || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180))
    return undefined
  return Number.isFinite(zoom) ? { lat, lng, zoom } : { lat, lng }
}
