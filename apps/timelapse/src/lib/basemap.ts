/**
 * The street map under the timelapse: OpenStreetMap data as OpenFreeMap's vector tiles, drawn
 * by MapLibre GL JS in an element the player places under its canvas. The player owns the
 * camera; the map follows it in the same frame. Wplace's tile (x, y) is slippy tile 11/x/y,
 * so the two line up exactly.
 */

import { Map as MapLibre, type StyleSpecification, setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import type { Place } from './geo.ts'
import type { Theme } from './theme.ts'

/**
 * OpenFreeMap's styles per theme: free, no key, attribution required (`BASEMAP_CREDIT`).
 * Never tile.openstreetmap.org, whose usage policy forbids this use. Positron is the light
 * style the dark one derives from: the same sources, sprite and glyphs, so switching
 * re-styles the tiles already loaded without fetching them again.
 */
const STYLES: Record<Theme, string> = {
  day: 'https://tiles.openfreemap.org/styles/positron',
  night: 'https://tiles.openfreemap.org/styles/dark',
}
/** Behind the map, as each theme's `background` in DESIGN.md, so the street map sits in the
 * app's own light or dark. */
const BACKGROUNDS: Record<Theme, string> = { day: '#e6e7ea', night: '#141518' }
/** The shallowest zoom MapLibre allows; the player's own limit is the view's height. */
const MIN_ZOOM = -2

/** The credit OpenFreeMap asks for, as links. */
export const BASEMAP_CREDIT = [
  { name: 'OpenFreeMap', url: 'https://openfreemap.org' },
  { name: '© OpenMapTiles', url: 'https://www.openmaptiles.org/' },
  { name: 'Data from OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
]

export type Basemap = {
  /** The map's element, for the player to place. */
  element: HTMLElement
  /** Shows `place` now, drawing in this frame. */
  follow: (place: Place) => void
  /** Draws in `theme`'s style from now on, keeping the view and the tiles loaded. */
  setTheme: (theme: Theme) => void
}

/** A street map in `theme`'s style. */
export function createBasemap(theme: Theme): Basemap {
  setWorkerUrl(workerUrl)
  const element = document.createElement('div')
  let shown = theme
  const map = new MapLibre({
    container: element,
    style: STYLES[theme],
    // Every style, this one and each it switches to, gets the theme's background.
    transformStyle: (_, next) => withBackground(next, BACKGROUNDS[shown]),
    interactive: false,
    attributionControl: false,
    renderWorldCopies: true,
    minZoom: MIN_ZOOM,
    // The player keeps the camera within its limits; the map takes its view as it is.
    transformConstrain: (center, zoom) => ({ center, zoom }),
  })
  return {
    element,
    follow({ lat, lng, zoom }) {
      map.jumpTo({ center: [lng, lat], zoom })
      map.redraw()
    },
    setTheme(next) {
      if (next === shown) return
      shown = next
      // Diffed against the style showing: the sources stay, so the tiles loaded are
      // re-styled rather than fetched again.
      map.setStyle(STYLES[next], { diff: true })
    },
  }
}

/** `style` with its background layer painted `colour`. */
function withBackground(style: StyleSpecification, colour: string): StyleSpecification {
  const layers = style.layers.map((layer) =>
    layer.type === 'background'
      ? { ...layer, paint: { ...layer.paint, 'background-color': colour } }
      : layer,
  )
  return { ...style, layers }
}
