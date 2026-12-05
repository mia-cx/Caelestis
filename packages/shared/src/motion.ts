import { PRESENCE_VIEWPORT_MIN_MS } from './presence.js'

/**
 * Caelestis's two motion curves, shared by the userscript's overlay and the product site's demo
 * of it so both move the same way.
 *
 * Nothing in the overlay appears or disappears: it arrives and it leaves. That is not decoration —
 * a template, a marker layer and a colour all occupy the same pixels, so a switch that acts
 * instantly gives no clue which of the three moved, and toggling one to find out is exactly what
 * the transition saves you from. Three hundred milliseconds is long enough to see *what* changed
 * and short enough that it never becomes a wait.
 */

/** How long anything takes to arrive or leave. */
export const FADE_MS = 300

/**
 * Cubic ease-in-out: slow to leave, quick through the middle, slow to land. CSS's own
 * `ease-in-out` is a gentler curve than this one.
 */
const CONTROL = [0.65, 0, 0.35, 1] as const

/**
 * That bezier, evaluated. A CSS cubic bezier is a curve in two dimensions with its ends pinned to
 * (0,0) and (1,1), so getting `y` for a given time means first solving `x(t) = time` for the
 * parameter.
 */
const bezier = (a: number, b: number, at: number): number => {
  const curve = (t: number, p1: number, p2: number): number => {
    const u = 1 - t
    return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
  }
  let low = 0
  let high = 1
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2
    if (curve(mid, a, b) < at) low = mid
    else high = mid
  }
  return curve((low + high) / 2, CONTROL[1], CONTROL[3])
}

const ease = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : bezier(CONTROL[0], CONTROL[2], t))

/** The shared fade curve at an elapsed duration, for non-opacity motion that must stay in step. */
export const fadeProgress = (elapsedMs: number): number => ease(elapsedMs / FADE_MS)

/** A peer's viewport glide lasts exactly one publish interval, so a steadily panning peer never quite stops. */
export const PRESENCE_MOTION_MS = PRESENCE_VIEWPORT_MIN_MS

/** How far through a viewport glide: cubic ease-out, quick to leave and gentle to arrive, so successive updates chain smoothly. */
export const presenceMotionProgress = (elapsedMs: number): number => {
  const t = Math.min(1, Math.max(0, elapsedMs / PRESENCE_MOTION_MS))
  return 1 - (1 - t) * (1 - t) * (1 - t)
}
