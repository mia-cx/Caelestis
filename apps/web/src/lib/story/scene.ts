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
  /** CSS pixels per cell, at any zoom; cells snap their own edges to device pixels. */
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
  /** The canvas width in CSS pixels: how much map a view holds sets how far a flight pulls out. */
  readonly width: number
}

export const HERO = 0
export const MARKERS = 1
export const FRIENDS = 2
export const STUDIO = 3

/** The zoom-out is the big reveal, so it takes longer than the pans. */
const GLIDE_MS = [1200, 3000, 1400, 1200]

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** The canvas size and whether text sits beside the art (wide) or below it. */
export interface Stage {
  readonly width: number
  readonly height: number
  readonly wide: boolean
}

/**
 * How far out the markers chapter zooms: half a pixel a cell, where the moon and the stars are
 * specks and only the crosshairs on their wrong pixels stand out.
 */
export const MARKERS_CELL = 0.5

/** A box in cells: what the studio camera frames. */
export interface Frame {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * Where the camera rests in a chapter other than the hero: right of the text, or on narrow screens
 * centred in the `room` CSS pixels free above it. The studio frames the planet between the text and
 * the studio's panels.
 */
export function stop(
  chapter: number,
  { width, height, wide }: Stage,
  studio: Frame,
  room = height,
): Camera {
  const fx = wide ? 0.66 : 0.5
  const fy = wide ? 0.5 : room / 2 / height
  const free = wide ? width * 0.6 : width
  const tall = wide ? height : room
  if (chapter === FRIENDS) {
    // The alliance with room around it, so the painters' screens show among the stars.
    return { ...ALLIANCE_CENTRE, cellSize: Math.min(free / 125, tall / 90), fx, fy }
  }
  const between = wide ? width * 0.3 : width * 0.8
  return {
    x: studio.x + studio.w / 2,
    y: studio.y + studio.h / 2,
    cellSize: Math.min(between / studio.w, (tall * 0.6) / studio.h),
    fx: wide ? 0.52 : 0.5,
    fy,
  }
}

export const glideDuration = (chapter: number): number => GLIDE_MS[chapter] ?? 1200

/** How far a flight pulls out to cross a distance: van Wijk and Nuij's ρ, as Mapbox's flyTo uses. */
const CURVE = 1.42

/**
 * The view `t` of the way along the optimal flight between two cameras (van Wijk and Nuij, "Smooth
 * and efficient zooming and panning", 2003): it pulls out, crosses, and comes back in, so the map
 * never streaks past. `width` is the canvas width in CSS pixels.
 */
function fly(from: Camera, to: Camera, width: number, t: number) {
  const w0 = width / from.cellSize
  const w1 = width / to.cellSize
  const dx = to.x - from.x
  const dy = to.y - from.y
  const u1 = Math.hypot(dx, dy)
  const rho2 = CURVE * CURVE
  const b = (w: number, sign: number) =>
    (w1 * w1 - w0 * w0 + sign * rho2 * rho2 * u1 * u1) / (2 * w * rho2 * u1)
  // r(b) = ln(√(b² + 1) − b), written to stay exact for large b.
  const r0 = -Math.asinh(b(w0, 1))
  const r1 = -Math.asinh(b(w1, -1))
  const length = (r1 - r0) / CURVE
  // Staying put, the flight is a zoom alone, even in log space.
  if (!(u1 > 0) || !Number.isFinite(length)) {
    return {
      x: lerp(from.x, to.x, t),
      y: lerp(from.y, to.y, t),
      cellSize: Math.exp(lerp(Math.log(from.cellSize), Math.log(to.cellSize), t)),
    }
  }
  const s = CURVE * t * length + r0
  const along = ((w0 / rho2) * (Math.cosh(r0) * Math.tanh(s) - Math.sinh(r0))) / u1
  const w = (w0 * Math.cosh(r0)) / Math.cosh(s)
  return { x: from.x + dx * along, y: from.y + dy * along, cellSize: width / w }
}

/** The camera `now` ms into a glide, flown rather than slid, and landing exactly on its stop. */
export function cameraAt(glide: Glide, now: number): Camera {
  const { from, to } = glide
  const progress = Math.min(1, Math.max(0, (now - glide.start) / glide.duration))
  if (progress === 1) return to
  const t = easeInOut(progress)
  return {
    ...fly(from, to, glide.width, t),
    fx: lerp(from.fx, to.fx, t),
    fy: lerp(from.fy, to.fy, t),
  }
}

export const glideEnd = (glide: Glide): number => glide.start + glide.duration
