/**
 * The street map under the timelapse: OpenStreetMap data as OpenFreeMap's vector tiles, drawn
 * by MapLibre GL JS in an element the player places under its canvas. The player owns the
 * camera; the map follows it in the same frame. Wplace's tile (x, y) is slippy tile 11/x/y,
 * so the two line up exactly. An export over the street map renders its own copy at the
 * export's resolution (`renderStreetMap`).
 */

import {
  Map as MapLibre,
  type MapOptions,
  type StyleSpecification,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import type { Rect } from './export.ts'
import { CANVAS_PIXELS, fromCanvas, type Place } from './geo.ts'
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
/** The largest street map an export draws, a side: WebGL's usual texture limit. */
export const MAX_STREET_MAP = 16_384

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
  /** Draws in `theme`'s style from now on, keeping the view and the tiles loaded; its
   * colours fade over `fadeMs` milliseconds. */
  setTheme: (theme: Theme, fadeMs: number) => void
}

/** A street map in `container`, in the style of the theme `theme()` names whenever a style
 * loads, fading in from the one before over `fadeMs()` milliseconds. */
function streetMap(
  container: HTMLElement,
  theme: () => Theme,
  fadeMs: () => number,
  options: Partial<MapOptions> = {},
) {
  setWorkerUrl(workerUrl)
  return new MapLibre({
    container,
    style: STYLES[theme()],
    // Every style, this one and each it switches to, gets the theme's background.
    transformStyle: (_, next) => ({
      ...withBackground(next, BACKGROUNDS[theme()]),
      transition: { duration: fadeMs(), delay: 0 },
    }),
    interactive: false,
    attributionControl: false,
    renderWorldCopies: true,
    minZoom: MIN_ZOOM,
    // The player keeps the camera within its limits; the map takes its view as it is.
    transformConstrain: (center, zoom) => ({ center, zoom }),
    ...options,
  })
}

/** A street map in `theme`'s style. */
export function createBasemap(theme: Theme): Basemap {
  const element = document.createElement('div')
  let shown = theme
  let fadeMs = 0
  const map = streetMap(element, () => shown, () => fadeMs)
  return {
    element,
    follow({ lat, lng, zoom }) {
      map.jumpTo({ center: [lng, lat], zoom })
      map.redraw()
    },
    setTheme(next, fade) {
      if (next === shown) return
      shown = next
      fadeMs = fade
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

/**
 * The street map in `theme`'s style under `samples` (a rectangle of level-`level` samples), as
 * RGBA a pixel a sample: rendered at that resolution, fetching only what that area needs.
 */
export async function renderStreetMap(
  samples: Rect,
  level: number,
  theme: Theme,
): Promise<Uint8Array> {
  const [width, height] = [samples.x[1] - samples.x[0], samples.y[1] - samples.y[0]]
  const container = document.createElement('div')
  // Laid out but off screen: MapLibre sizes its canvas from the element.
  container.style.cssText = `position: fixed; left: -${width + 100}px; top: 0; width: ${width}px; height: ${height}px; pointer-events: none`
  document.body.append(container)
  const scale = 2 ** level
  const center = fromCanvas(
    ((samples.x[0] + samples.x[1]) / 2) * scale,
    ((samples.y[0] + samples.y[1]) / 2) * scale,
  )
  // One CSS pixel a sample: a 512-pixel web-map tile spans 2048 canvas pixels at zoom 0.
  const zoom = Math.log2(CANVAS_PIXELS / 512) - level
  const map = streetMap(container, () => theme, () => 0, {
    center: [center.lng, center.lat],
    zoom,
    pixelRatio: 1,
    maxCanvasSize: [MAX_STREET_MAP, MAX_STREET_MAP],
    canvasContextAttributes: { preserveDrawingBuffer: true },
    fadeDuration: 0,
  })
  try {
    await new Promise<void>((resolve, reject) => {
      map.once('idle', () => resolve())
      map.once('error', (event) => reject(event.error))
    })
    const image = document.createElement('canvas')
    image.width = width
    image.height = height
    const context = image.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error("The street map couldn't be read.")
    context.drawImage(map.getCanvas(), 0, 0, width, height)
    return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)
  } finally {
    map.remove()
    container.remove()
  }
}

/** A colour role from the page's tokens (DESIGN.md), for drawing outside CSS. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim()
}

/** The street map's credit as a small image to burn into an export: its RGBA and width. */
export function creditImage(): { rgba: Uint8Array; width: number } {
  const text = BASEMAP_CREDIT.map((credit) => credit.name).join(' ')
  const font = '11px system-ui, sans-serif'
  const [padX, height] = [6, 18]
  const image = document.createElement('canvas')
  const context = image.getContext('2d', { willReadFrequently: true })
  if (!context) return { rgba: new Uint8Array(), width: 0 }
  context.font = font
  image.width = Math.ceil(context.measureText(text).width) + 2 * padX
  image.height = height
  context.font = font
  context.fillStyle = token('surface-glass')
  context.fillRect(0, 0, image.width, height)
  context.fillStyle = token('muted')
  context.textBaseline = 'middle'
  context.fillText(text, padX, height / 2)
  return {
    rgba: new Uint8Array(context.getImageData(0, 0, image.width, height).data.buffer),
    width: image.width,
  }
}
