/**
 * Exporting a selection of the map (decided in Caelestis #1292): the selection in canvas
 * pixels, where it sits on screen, and the settings and file name of an export. The player's
 * wasm does the export itself (`exportArea` in player.ts).
 */

import { CANVAS_PIXELS, cssPerPixel, fromCanvas, linkCentre, type Place, toCanvas } from './geo.ts'

/** A rectangle of canvas pixels: columns `x[0]` to `x[1]` and rows `y[0]` to `y[1]`, ends
 * excluded. */
export type Rect = { x: [number, number]; y: [number, number] }

/** `awebp` is an animated WebP. */
export type Format = 'png' | 'webp' | 'apng' | 'gif' | 'awebp' | 'mp4'

/** Each format's file name extension and media type. */
export const FILES: Record<Format, { extension: string; type: string }> = {
  png: { extension: 'png', type: 'image/png' },
  webp: { extension: 'webp', type: 'image/webp' },
  apng: { extension: 'png', type: 'image/apng' },
  gif: { extension: 'gif', type: 'image/gif' },
  awebp: { extension: 'webp', type: 'image/webp' },
  mp4: { extension: 'mp4', type: 'video/mp4' },
}

/** Stills show one moment; animations a range, `fps` frames a second, for a running time
 * or this many times faster than the archive's own time. */
export type Time =
  | { at: number }
  | { from: number; to: number; fps: number; timing: { seconds: number } | { speed: number } }

/** What `exportPlan` and `exportArea` take. */
export type ExportSettings = {
  area: Rect
  format: Format
  /** The pyramid level: each output pixel is 2^level canvas pixels a side. */
  level: number
  /** Each output pixel becomes `scale` × `scale`. */
  scale: number
  time: Time
  timestamp: boolean
  /** Flash what changes in an animation white, fading to its new colour. */
  flash: boolean
  /** Play an animated image over and over, rather than once. */
  loops: boolean
  /** Pack an animated WebP tighter, at about four times the work. */
  tight: boolean
}

/** What an export of some settings gives, as `exportPlan` works it out. */
export type ExportPlan = {
  /** The samples exported at the level, the selection's edges rounded outward. */
  samples: Rect
  levels: { level: number; width: number; height: number }[]
  scales: number[]
  /** The frame rates the format takes, slowest first. */
  fps: number[]
  width: number
  height: number
  /** Frame times, before identical frames merge. */
  frames: number
  /** About how long an animation plays, its pauses on the first and last frame included. */
  seconds: number
  /** A rough file size. */
  bytes: number
  /** Why these settings can't be exported. */
  error: string | null
}

/** The map's drawing area in CSS pixels: the window above the player's control bar. */
export type MapSize = { width: number; height: number }

/** Where `rect` lies on a map of `size` showing `place`, in CSS pixels from its top left; the
 * copy of the world nearest the centre. */
export function screenRect(place: Place, rect: Rect, size: MapSize) {
  const scale = cssPerPixel(place.zoom)
  const [cx, cy] = toCanvas(place.lat, place.lng)
  // The nearest copy, as the world repeats east and west.
  const dx = rect.x[0] - cx - CANVAS_PIXELS * Math.round((rect.x[0] - cx) / CANVAS_PIXELS)
  return {
    left: size.width / 2 + dx * scale,
    top: size.height / 2 + (rect.y[0] - cy) * scale,
    width: (rect.x[1] - rect.x[0]) * scale,
    height: (rect.y[1] - rect.y[0]) * scale,
  }
}

/** Fit the selection in the destination map. Measure to the farther edge from the centre
 * the URL retains, then round zoom down so writing the link never clips the selection. */
export function framingRect({ x, y }: Rect, size: MapSize): Place {
  const centre = linkCentre(fromCanvas((x[0] + x[1]) / 2, (y[0] + y[1]) / 2))
  const [cx, cy] = toCanvas(centre.lat, centre.lng)
  const scale = Math.min(
    size.width / 2 / Math.max(cx - x[0], x[1] - cx),
    size.height / 2 / Math.max(cy - y[0], y[1] - cy),
  )
  return { ...centre, zoom: Math.floor(Math.log2(scale / cssPerPixel(0)) * 100) / 100 }
}

/** The canvas position (not rounded) under CSS pixel `sx`, `sy` of a map of `size` showing
 * `place`, `x` within the first copy of the world. */
export function canvasAt(place: Place, sx: number, sy: number, size: MapSize): [number, number] {
  const scale = cssPerPixel(place.zoom)
  const [cx, cy] = toCanvas(place.lat, place.lng)
  const x = cx + (sx - size.width / 2) / scale
  return [
    ((x % CANVAS_PIXELS) + CANVAS_PIXELS) % CANVAS_PIXELS,
    cy + (sy - size.height / 2) / scale,
  ]
}

/** The rectangle of whole canvas pixels from the pixel at `a` to the pixel at `b`, both in. */
export function spanning(a: [number, number], b: [number, number]): Rect {
  const axis = (i: 0 | 1): [number, number] => {
    const [low, high] = [Math.min(a[i], b[i]), Math.max(a[i], b[i])].map(Math.floor)
    return [Math.max(0, low), Math.min(CANVAS_PIXELS, high + 1)]
  }
  return { x: axis(0), y: axis(1) }
}

/** The level the player draws at web-map zoom `zoom` on a screen of `dpr` device pixels per
 * CSS pixel: the coarsest whose samples are no larger than a screen pixel (`level_for` in
 * wpa-pyramid). */
export function shownLevel(zoom: number, dpr: number): number {
  const perPixel = 1 / (cssPerPixel(zoom) * dpr)
  return perPixel <= 1 ? 0 : Math.floor(Math.log2(perPixel))
}

/** The UTC second shown on the timeline, in a datetime-local field's normalised form. */
export function toUtcInput(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace(/:00$/, '')
}

/** A `datetime-local` input's value read as UTC; NaN when it isn't a time. */
export function fromUtcInput(value: string): number {
  return Date.parse(`${value}Z`)
}

/** A file name saying where and when: `wplace-48.8566N-2.3522E-2026-12-10T1430Z.png`, with the
 * range's end after its start for an animation. */
export function fileName(rect: Rect, time: Time, format: Format): string {
  const { lat, lng } = fromCanvas((rect.x[0] + rect.x[1]) / 2, (rect.y[0] + rect.y[1]) / 2)
  const place = `${Math.abs(lat).toFixed(4)}${lat < 0 ? 'S' : 'N'}-${Math.abs(lng).toFixed(4)}${lng < 0 ? 'W' : 'E'}`
  const minute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace(':', '')}Z`
  const when = 'at' in time ? minute(time.at) : `${minute(time.from)}-${minute(time.to)}`
  return `wplace-${place}-${when}.${FILES[format].extension}`
}

/** `seconds` for people: "8.5 s", "1 min 42 s", "2 h 5 min". */
export function formatDuration(seconds: number): string {
  if (seconds < 9.95) return `${Number(seconds.toFixed(1))} s`
  const total = Math.round(seconds)
  const [hours, minutes] = [Math.floor(total / 3600), Math.floor(total / 60) % 60]
  if (hours > 0) return `${hours} h ${minutes} min`
  return minutes > 0 ? `${minutes} min ${total % 60} s` : `${total} s`
}

/** `bytes` for people: "about 3.2 MB". */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit += 1
  }
  return `about ${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
