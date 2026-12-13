/**
 * The street map under the timelapse: OpenStreetMap data as OpenFreeMap's vector tiles, drawn
 * by MapLibre GL JS in an element the player places under its canvas. The player owns the
 * camera; the map follows it in the same frame. Wplace's tile (x, y) is slippy tile 11/x/y,
 * so the two line up exactly.
 */

import { Map as MapLibre, setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import type { Place } from './geo.ts'

/** OpenFreeMap's dark style: free, no key, attribution required (`BASEMAP_CREDIT`). Never
 * tile.openstreetmap.org, whose usage policy forbids this use. */
const STYLE = 'https://tiles.openfreemap.org/styles/dark'
/** Behind the map, as `background` in DESIGN.md, so the street map sits in the app's dark. */
const BACKGROUND = '#141518'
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
}

export function createBasemap(): Basemap {
  setWorkerUrl(workerUrl)
  const element = document.createElement('div')
  const map = new MapLibre({
    container: element,
    style: STYLE,
    interactive: false,
    attributionControl: false,
    renderWorldCopies: true,
    minZoom: MIN_ZOOM,
    // The player keeps the camera within its limits; the map takes its view as it is.
    transformConstrain: (center, zoom) => ({ center, zoom }),
  })
  map.once('style.load', () => map.setPaintProperty('background', 'background-color', BACKGROUND))
  return {
    element,
    follow({ lat, lng, zoom }) {
      map.jumpTo({ center: [lng, lat], zoom })
      map.redraw()
    },
  }
}
