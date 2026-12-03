import { ALLIANCE_CENTRE } from './world.js'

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
}

/**
 * How far out the markers chapter zooms: far enough that the art is small and the crosshairs
 * dominate, close enough that the stars still read as art.
 */
export const MARKERS_CELL = 6

/** A box in cells: what the studio camera frames. */
export interface Frame {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * Where the camera rests in a chapter other than the hero: right of the text, or above it. The
 * studio frames the planet between the text and the studio's panels.
 */
export function stop(chapter: number, { width, height, wide }: Stage, studio: Frame): Camera {
  const fx = wide ? 0.66 : 0.5
  const fy = wide ? 0.5 : 0.3
  const free = wide ? width * 0.6 : width
  const tall = wide ? height : height * 0.5
  if (chapter === FRIENDS) {
    return { ...ALLIANCE_CENTRE, cellSize: Math.min(free / 50, tall / 36), fx, fy }
  }
  const between = wide ? width * 0.3 : width * 0.8
  return {
    x: studio.x + studio.w / 2,
    y: studio.y + studio.h / 2,
    cellSize: Math.min(between / studio.w, (tall * 0.6) / studio.h),
    fx: wide ? 0.52 : 0.5,
    fy: wide ? 0.5 : 0.22,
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
