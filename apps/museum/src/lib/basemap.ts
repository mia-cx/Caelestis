/**
 * The street map under the timelapse: OpenStreetMap data as OpenFreeMap's vector tiles, drawn
 * by MapLibre GL JS in an element the player places under its canvas. The player owns the
 * camera; the map follows it in the same frame. Wplace's tile (x, y) is slippy tile 11/x/y,
 * so the two line up exactly. An export over the street map renders its own copy at the
 * export's resolution (`renderStreetMap`).
 */

import {
  GPUInitializationError,
  Map as MapLibre,
  type MapOptions,
  type StyleSpecification,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import type { Rect } from './export.ts'
import { CANVAS_PIXELS, fromCanvas, type Place } from './geo.ts'
import { darken } from './night.ts'
import { markWebgl, pace } from './pace.ts'
import { BASEMAP_CREDIT } from './startup.ts'
import type { Theme } from './theme.ts'

/**
 * OpenFreeMap's styles: free, no key, attribution required (`BASEMAP_CREDIT`). Never
 * tile.openstreetmap.org, whose usage policy rules out an app's heavy use. Every one shares
 * the same sources, sprite and glyphs, so switching re-styles the tiles already loaded
 * without fetching them again.
 *
 * In colour it's Liberty, which has no dark version, so at night the map darkens it as it
 * loads (`darken`). In greyscale it's Positron by day and the dark style derived from it at
 * night.
 */
const STYLES = {
  colour: {
    day: 'https://tiles.openfreemap.org/styles/liberty',
    night: 'https://tiles.openfreemap.org/styles/liberty',
  },
  greyscale: {
    day: 'https://tiles.openfreemap.org/styles/positron',
    night: 'https://tiles.openfreemap.org/styles/dark',
  },
} satisfies Record<string, Record<Theme, string>>
/** Behind the greyscale map and an exported video, as each theme's `background` in DESIGN.md,
 * so they sit in the app's own light or dark. The colour map keeps its own land colour. */
export const BACKGROUNDS: Record<Theme, string> = { day: '#e6e7ea', night: '#141518' }

/** What the street map is drawn in: the page's theme, in colour or greyscale. */
export type Look = { theme: Theme; greyscale: boolean }

const styleOf = ({ theme, greyscale }: Look) => STYLES[greyscale ? 'greyscale' : 'colour'][theme]

/** Where the viewer's greyscale setting is remembered in this browser. */
const GREYSCALE_STORE = 'timelapse-greyscale'

/** Whether the viewer turned greyscale on in an earlier visit; off when storage is unavailable. */
export function storedGreyscale(): boolean {
  try {
    return localStorage.getItem(GREYSCALE_STORE) === 'on'
  } catch {
    return false
  }
}

/** Remembers `greyscale` in this browser, if storage allows; off forgets it. */
export function storeGreyscale(greyscale: boolean) {
  try {
    if (greyscale) localStorage.setItem(GREYSCALE_STORE, 'on')
    else localStorage.removeItem(GREYSCALE_STORE)
  } catch {}
}
/** The shallowest zoom MapLibre allows; the player's own limit is the view's height. */
const MIN_ZOOM = -2
/** The largest street map an export draws, a side: WebGL's usual texture limit. */
export const MAX_STREET_MAP = 16_384

export type Basemap = {
  /** The map's element, for the player to place. */
  element: HTMLElement
  /** Shows `place` now, drawing in this frame. */
  follow: (place: Place) => void
  /** Draws in `look`'s style from now on, keeping the view and the tiles loaded; its colours
   * fade over `fadeMs` milliseconds. */
  setLook: (look: Look, fadeMs: number) => void
}

/** A street map in `container`, in the style of the look `look()` names whenever a style
 * loads, fading in from the one before over `fadeMs()` milliseconds. */
function streetMap(
  container: HTMLElement,
  look: () => Look,
  fadeMs: () => number,
  options: Partial<MapOptions> = {},
) {
  setWorkerUrl(workerUrl)
  return new MapLibre({
    container,
    style: styleOf(look()),
    // Every greyscale style, this one and each it switches to, gets the theme's background.
    transformStyle: (_, next) => {
      const shown = look()
      const style = shown.greyscale
        ? withBackground(next, BACKGROUNDS[shown.theme])
        : shown.theme === 'night'
          ? darken(next)
          : next
      return { ...style, transition: { duration: fadeMs(), delay: 0 } }
    },
    interactive: false,
    attributionControl: false,
    renderWorldCopies: true,
    minZoom: MIN_ZOOM,
    // The player keeps the camera within its limits; the map takes its view as it is.
    transformConstrain: (center, zoom) => ({ center, zoom }),
    ...options,
  })
}

/** A street map in `look`'s style, if MapLibre can get its own WebGL2 context. */
export function createBasemap(look: Look): Basemap | undefined {
  const element = document.createElement('div')
  let shown = look
  let fadeMs = 0
  let map: MapLibre
  try {
    map = streetMap(
      element,
      () => shown,
      () => fadeMs,
    )
  } catch (error) {
    // The player can still draw the timelapse with WebGPU.
    if (error instanceof GPUInitializationError) return undefined
    throw error
  }
  let drew = false
  map.on('render', () => (drew = true))
  pace({
    drew() {
      const since = drew
      drew = false
      return since
    },
    mark: () => markWebgl(map.getCanvas()),
  })
  // The camera last followed: a view that only moved in time leaves the street map as it is.
  let at = { lat: Number.NaN, lng: Number.NaN, zoom: Number.NaN }
  return {
    element,
    follow({ lat, lng, zoom }) {
      if (lat === at.lat && lng === at.lng && zoom === at.zoom) return
      at = { lat, lng, zoom }
      map.jumpTo({ center: [lng, lat], zoom })
      map.redraw()
    },
    setLook(next, fade) {
      if (next.theme === shown.theme && next.greyscale === shown.greyscale) return
      shown = next
      fadeMs = fade
      // Diffed against the style showing: the sources stay, so the tiles loaded are
      // re-styled rather than fetched again.
      map.setStyle(styleOf(next), { diff: true })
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
 * The street map in `look`'s style under `samples` (a rectangle of level-`level` samples), as
 * RGBA a pixel a sample: rendered at that resolution, fetching only what that area needs.
 */
export async function renderStreetMap(
  samples: Rect,
  level: number,
  look: Look,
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
  const map = streetMap(
    container,
    () => look,
    () => 0,
    {
      center: [center.lng, center.lat],
      zoom,
      pixelRatio: 1,
      maxCanvasSize: [MAX_STREET_MAP, MAX_STREET_MAP],
      canvasContextAttributes: { preserveDrawingBuffer: true },
      fadeDuration: 0,
    },
  )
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

/** Keep the file credits in sync with wpa-card's credit.rs. */
const CANVAS_CREDIT = 'Canvas from wplace.live'
const BASEMAP_CREDIT_TEXT = BASEMAP_CREDIT.map((credit) => credit.name).join(' ')

/** Lay out the credit at the final export size. Only draw it when the download starts. */
export function planCredit(width: number, street: boolean) {
  const image = document.createElement('canvas')
  const context = image.getContext('2d', { willReadFrequently: true })
  if (!context) return undefined
  const map = street ? ` · ${BASEMAP_CREDIT_TEXT}` : ''
  const full = CANVAS_CREDIT + map
  const [padX, padY, lineHeight] = [6, 2, 14]
  const available = width - 2 * padX
  const layout = (font: string, minScale = 1) => {
    context.font = font
    const fits = (line: string) => context.measureText(line).width * minScale <= available
    const text = context.measureText(full).width <= available ? full : `wplace.live${map}`
    const lines = wrap(text, fits)
    const bannerHeight = lines.length * lineHeight + 2 * padY
    if (!lines.every(fits)) return undefined
    return { font, lines, bannerHeight, text }
  }
  // On narrow selections, let fillText narrow the smaller type by at most 15%.
  const banner = layout('11px system-ui, sans-serif') ?? layout('10px sans-serif', 0.85)
  if (!banner) return undefined
  const { font, lines, bannerHeight, text } = banner
  // The exporter repeats the right padding across any remaining width.
  image.width = Math.min(width, Math.ceil(context.measureText(text).width) + 2 * padX)
  image.height = bannerHeight
  const draw = () => {
    context.font = font
    context.fillStyle = token('surface')
    context.fillRect(0, 0, image.width, image.height)
    context.fillStyle = token('muted')
    context.textBaseline = 'middle'
    for (const [i, line] of lines.entries())
      context.fillText(line, padX, padY + (i + 0.5) * lineHeight, available)
    return {
      rgba: new Uint8Array(context.getImageData(0, 0, image.width, image.height).data.buffer),
      width: image.width,
    }
  }
  return { height: bannerHeight, draw }
}

/** `text` in lines that each `fit`, broken at spaces; a word too long for any line gets its own. */
function wrap(text: string, fits: (line: string) => boolean): string[] {
  const lines: string[] = []
  for (const word of text.split(' ')) {
    const longer = lines.length ? `${lines[lines.length - 1]} ${word}` : ''
    if (longer && fits(longer)) lines[lines.length - 1] = longer
    else lines.push(word)
  }
  return lines
}
