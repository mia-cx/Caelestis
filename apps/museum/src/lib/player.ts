import * as m from '@caelestis/i18n/messages'
/**
 * The wasm player's bindings (tools/wplace-archive/bins/player/src/web.rs), as the module
 * `pnpm player` writes to static/player exposes them. The player draws the canvas and the
 * playback bar; the page draws the rest from the view it reports.
 */

import type { ExportPlan, ExportSettings } from './export.ts'
import { markPromise, markWebgl, pace } from './pace.ts'
import type { Theme, UiStyle } from './theme.ts'

const PLAYER = `${__PLAYER__}/wpa_player.js`

/** Leave Tab and browser shortcuts to the browser once eframe has attached its input. */
export function enableBrowserShortcuts(canvas: HTMLCanvasElement) {
  // eframe cancels some browser shortcuts and treats others as plain player keys.
  // Skip its bubble listener without cancelling the browser's default action.
  canvas.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab' || event.metaKey || event.ctrlKey || event.altKey) {
        event.stopImmediatePropagation()
      }
    },
    { capture: true },
  )

  // The custom speed field needs editing shortcuts. Bypass only the four browser
  // commands eframe reserves even while typing (Save, Open, Print and Preferences).
  const ime = canvas.nextElementSibling
  if (!(ime instanceof HTMLInputElement)) return
  ime.tabIndex = -1
  ime.addEventListener(
    'keydown',
    (event) => {
      if (!event.metaKey && !event.ctrlKey) return
      if (['s', 'o', 'p', ','].includes(event.key.toLowerCase())) event.stopImmediatePropagation()
    },
    { capture: true },
  )
}

/** A heatmap the player can draw over the timelapse. */
export type Heat = 'activity' | 'contested'
/** The time a heatmap counts, ending at the playback time. */
export type HeatWindow = 'day' | 'week' | 'month' | 'all'

/** What the player draws over the timelapse. */
export type Layers = {
  heat: Heat | null
  window: HeatWindow
  /** How strongly the heatmap covers the timelapse, 0 to 1. */
  opacity: number
  grid: boolean
  /** How opaque the timelapse's art is, 0 to 1; below 1 the street map shows through it. */
  art: number
  /** Whether pixels flash white as playback changes them. */
  flash: boolean
}

/** How to read the heatmap on screen. */
export type Legend = {
  /** What the ramp measures, such as "Changes per tile, last 7 d". */
  title: string
  /** The values at the ramp's ends, as labelled. */
  low: string
  high: string
  top: number
  perPixel: boolean
  /** For contested, when counting began (Unix milliseconds). */
  since: number | null
}

/** The archive on screen, while it is someone else's. */
export type Credit = {
  name: string
  url: string
  maintainer: string
  maintainerUrl: string
  note: string
}

/** What the player shows. */
export type View = {
  /** Where the timelapses on the timeline are, oldest first: what an export reads. */
  sources: string[]
  lat: number
  lng: number
  zoom: number
  /** The playback time and the newest moment published, Unix milliseconds. */
  t: number
  newest: number
  /** The side that stays still while the timeline moves the other side. */
  comparison: { at: number; pinnedLeft: boolean } | null
  /** The playback clock, Unix milliseconds: `t`, except while snapshots play, when `t` is the
   * snapshot on screen and the clock runs on between them. */
  clock: number
  /** The stretch of time the timeline shows, Unix milliseconds. */
  window: [number, number]
  /** The span playback loops, Unix milliseconds, once `loopSpan` set one. */
  span: [number, number] | null
  playing: boolean
  /** A playback menu extends above the bar into the map. */
  popup: boolean
  /** Archive milliseconds per second of viewing. */
  speed: number
  loading: boolean
  layers: Layers
  legend: Legend | null
  credit: Credit | null
}

export type Player = {
  default: () => Promise<unknown>
  /** Uses WebGPU when it can open a device and canvas context, otherwise WebGL2.
   * Plays `sources`, oldest first, as one timeline; `later`, built from someone else's
   * archive, are fetched only once `setArchives` shows them. */
  start: (
    canvas: HTMLCanvasElement,
    sources: string[],
    later: string[],
    onError: (message: string) => void,
  ) => Promise<void>
  /** Hands over a request the page made ahead of the player, for `url` or its bytes `start`
   * to `end` (exclusive): its first request for the same takes `bytes` instead of fetching.
   * `null` means there are none (a 404). */
  prime: (
    url: string,
    start: number | undefined,
    end: number | undefined,
    bytes: Promise<Uint8Array | null>,
  ) => void
  /** Moves the view along MapLibre's flyTo curve, or at once without `animate`. */
  flyTo: (lat: number, lng: number, zoom: number, animate: boolean) => void
  seek: (t: number) => void
  /** Goes back to a `clock` the playhead had: exactly there, even between two snapshots, where
   * `seek` lands on the nearest. */
  returnTo: (t: number) => void
  /** Pause and choose another available moment to show beside the playhead. */
  startComparison: () => void
  /** Pin a moment to one side of the divider (0 to 1), or clear it to leave Compare. */
  compare: (at: number | undefined, split: number, pinnedLeft: boolean) => void
  setPlaying: (playing: boolean) => void
  setSpeed: (speed: number) => void
  /** Loops `from`..`to` (Unix milliseconds) from its start, holding a moment at the end;
   * seeks stay inside. Without `to` it ends at the newest moment, without `from` a day
   * before `to`; both are kept within the timeline. */
  loopSpan: (from: number | undefined, to: number | undefined) => void
  setLayers: (
    heat: Heat | undefined,
    window: HeatWindow,
    opacity: number,
    grid: boolean,
    art: number,
    flash: boolean,
  ) => void
  /** Plays the timelapses built from someone else's archive before the archive's own, or
   * leaves them out of the timeline. */
  setArchives: (shown: boolean) => void
  /** Called synchronously in each frame the view changes. */
  onView: (callback: (view: View) => void) => void
  view: () => View | undefined
  /** How many frames it has drawn. */
  frames: () => number
  /** Tells it whether frames take this machine longer than a screen shows them: it then takes
   * in what it loaded a piece a frame. */
  setSlow: (slow: boolean) => void
  /** Resolves once WebGPU has finished every frame drawn; nothing when it draws with WebGL2. */
  finished: () => Promise<void> | undefined
  /** Shows `element` under the canvas, placed over the map by the player; none hides it. */
  setBasemap: (element: HTMLElement | undefined) => void
  /** `theme`'s heat ramp stops, low to high, as sRGB hex; blend them in linear light. */
  ramp: (theme: Theme) => string[]
  /** Draws the map, its background and the control bar in `theme`'s colours, fading to them
   * over `fadeMs` milliseconds (0 switches at once). */
  setTheme: (theme: Theme, fadeMs: number) => void
  /** Draws the control bar in Wplace's pixel style or the classic one; the map is the same. */
  setStyle: (style: UiStyle) => void
  /** Shows the control bar below the map, or hides it and gives the map the whole canvas. */
  setBar: (shown: boolean) => void
  /** What exporting with `settings` gives: the levels and upscales offered, the output size,
   * its frame times, about how long it plays, and why it can't be exported. */
  exportPlan: (settings: ExportSettings, creditHeight?: number) => ExportPlan
  /**
   * Exports the selection: resolves to the file, or rejects with why not (also when
   * cancelled). `basemap` is the street map under the selection as RGBA, a pixel an output
   * sample before upscaling. The RGBA credit banner is `creditWidth` pixels wide and sits
   * below the selection and optional timestamp. `onProgress` reports the frames written and total.
   *
   * An MP4 resolves to no bytes, as the page encodes it: `onFrame` gets each distinct frame as
   * RGBA, its start and its length in milliseconds, whenever `isReady` returns true (mp4.ts).
   */
  exportArea: (
    settings: ExportSettings,
    basemap: Uint8Array | undefined,
    credit: Uint8Array | undefined,
    creditWidth: number,
    onProgress: (frame: number, of: number) => void,
    onFrame?: (rgba: Uint8Array, starts: number, lasts: number) => void,
    isReady?: () => boolean,
  ) => Promise<Uint8Array>
  /** Stops the export under way; its promise rejects. */
  cancelExport: () => void
  /**
   * Measures the file `exportArea` would make of the same settings, street map and credit from
   * the timelapses at `sources` (`View.sources`): resolves to about its size in bytes. It takes
   * its thread whole, so it runs in a worker (measure.ts).
   *
   * An MP4 resolves to 0, as the page encodes and counts it (`measureMp4` in mp4.ts): `onFrame`
   * gets frames as RGBA, whether to encode each whole rather than from the one before, and how
   * many frames its bytes count for, whenever `isReady` returns true.
   */
  measureFile: (
    settings: ExportSettings,
    sources: string[],
    basemap: Uint8Array | undefined,
    credit: Uint8Array | undefined,
    creditWidth: number,
    onFrame?: (rgba: Uint8Array, whole: boolean, counts: number) => void,
    isReady?: () => boolean,
  ) => Promise<number>
}

/** Loads the player from static/, as wasm-bindgen wrote it, so type checks don't need the
 * Rust build. Once started, the page's frames are paced by how fast it draws. */
export async function loadPlayer(): Promise<Player> {
  const module: Player = await import(/* @vite-ignore */ PLAYER)
  await module.default()
  return {
    ...module,
    async start(canvas, ...options) {
      await module.start(canvas, ...options)
      let seen = 0
      pace({
        drew() {
          const before = seen
          seen = module.frames()
          return seen !== before
        },
        slow: module.setSlow,
        mark() {
          const finished = module.finished()
          return finished ? markPromise(finished) : markWebgl(canvas)
        },
      })
    },
  }
}

/** The player's `start` rejects with `no graphics:` when neither WebGPU nor WebGL2 can draw
 * on the canvas. */
export function startError(reason: unknown): string {
  if (typeof reason === 'string' && reason.startsWith('no graphics:')) {
    return m.player_needs_graphics()
  }
  return m.player_start_failed({ reason: String(reason) })
}
