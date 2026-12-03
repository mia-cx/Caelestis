import { DITHER_HEIGHT, DITHER_ORIGIN, DITHER_WIDTH } from './dither.js'
import { ALLIANCE_CENTRE, MOON_CENTRE } from './world.js'

/**
 * The homepage camera. Each chapter has a stop; crossing into a chapter starts a timed glide to its
 * stop, so the reveal plays the same however fast the reader scrolls. Chapters: 0 the hero, where
 * the visitor steers the camera, 1 markers zoomed out, 2 friends, 3 the template studio.
 */

export interface Camera {
  /** The world cell at the focus point. */
  readonly x: number
  readonly y: number
  /** CSS pixels per cell; fractional while moving, whole when drawn. */
  readonly cellSize: number
  /** Where on screen the camera's cell sits, as fractions of the canvas: beside the text. */
  readonly fx: number
  readonly fy: number
}

/** A glide from one camera to another, started at `start` ms. */
export interface Glide {
  readonly from: Camera
  readonly to: Camera
  readonly start: number
  readonly duration: number
}

export const HERO = 0
export const MARKERS = 1
export const FRIENDS = 2
export const STUDIO = 3

/** The zoom-out is the big reveal, so it takes longer than the pans. */
const GLIDE_MS = [1200, 1800, 1400, 1200]

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** The canvas size and whether text sits beside the art (wide) or above it. */
export interface Stage {
  readonly width: number
  readonly height: number
  readonly wide: boolean
  /** CSS pixels the hero's settings panel covers on the right, on wide screens. */
  readonly panel: number
}

/** The hero's starting view: the moon below the headline, clear of the settings panel. */
export function heroFit({ width, height, wide, panel }: Stage): Camera {
  const free = wide ? width - panel : width
  // On phones the headline and badges take the top of the screen, so the moon sits low and small.
  const tall = wide ? height * 0.36 : height * 0.2
  return {
    ...MOON_CENTRE,
    cellSize: Math.max(4, Math.floor(Math.min((free * 0.6) / 13, tall / 16))),
    fx: wide ? free / 2 / width : 0.5,
    fy: wide ? 0.72 : 0.8,
  }
}

/** Where the camera rests in a chapter other than the hero: right of the text, or above it. */
export function stop(chapter: number, { width, height, wide }: Stage): Camera {
  const fx = wide ? 0.66 : 0.5
  const fy = wide ? 0.5 : 0.3
  const free = wide ? width * 0.6 : width
  const tall = wide ? height : height * 0.5
  if (chapter === MARKERS) return { ...MOON_CENTRE, cellSize: 2, fx, fy }
  if (chapter === FRIENDS) {
    return { ...ALLIANCE_CENTRE, cellSize: Math.min(free / 50, tall / 36), fx, fy }
  }
  return {
    x: DITHER_ORIGIN.x + DITHER_WIDTH / 2,
    y: DITHER_ORIGIN.y + DITHER_HEIGHT / 2,
    cellSize: Math.min((free * 0.9) / DITHER_WIDTH, (tall * 0.8) / DITHER_HEIGHT),
    fx,
    fy,
  }
}

export const glideDuration = (chapter: number): number => GLIDE_MS[chapter] ?? 1200

/** The camera `now` ms into a glide. Zoom eases in log space so a far zoom-out feels even. */
export function cameraAt(glide: Glide, now: number): Camera {
  const t = easeInOut(Math.min(1, Math.max(0, (now - glide.start) / glide.duration)))
  const { from, to } = glide
  return {
    x: lerp(from.x, to.x, t),
    y: lerp(from.y, to.y, t),
    cellSize: Math.exp(lerp(Math.log(from.cellSize), Math.log(to.cellSize), t)),
    fx: lerp(from.fx, to.fx, t),
    fy: lerp(from.fy, to.fy, t),
  }
}

export const glideEnd = (glide: Glide): number => glide.start + glide.duration

/** How much of the studio picture has turned into palette pixels, `elapsed` ms after arriving. */
export const ditherAt = (elapsed: number): number =>
  Math.min(1, Math.max(0, (elapsed - 300) / 1600))
