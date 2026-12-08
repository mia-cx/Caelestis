import { notifyListeners } from './listeners.js'
import { onAcceptedPaint } from './paint-requests.js'
import { chargeForecast } from './wplace-charges.js'

/**
 * The signed-in painter's level, and how far it is to a higher one.
 *
 * Wplace's server computes `level` from `pixelsPainted` and `/me` reports both. The formula,
 * `level = 1 + (pixelsPainted / 30) ^ 0.65`, is in no client code; it reproduces a live `/me`
 * reading to the last digit (1,080,239 pixels → level 916.5015599211556). Accepted paints add to
 * the count at once, as they spend charges, so the estimate keeps up between Wplace's reads.
 */

const LEVEL_SCALE_PIXELS = 30
const LEVEL_EXPONENT = 0.65
/** Absorbs floating-point error in the inverse, so a whole threshold doesn't round up a pixel. */
const THRESHOLD_EPSILON = 1e-6
/** Accepted paints are stamped in whole seconds, so a paint can look up to this much older than it is. */
const PAINT_STAMP_GRANULARITY_MS = 1_000

/** The fractional level `pixels` painted reach. */
export const levelAt = (pixels: number): number =>
  1 + (Math.max(0, pixels) / LEVEL_SCALE_PIXELS) ** LEVEL_EXPONENT

/** The fewest pixels painted that reach `level`. */
export const pixelsForLevel = (level: number): number =>
  Math.max(
    0,
    Math.ceil(
      LEVEL_SCALE_PIXELS * Math.max(0, level - 1) ** (1 / LEVEL_EXPONENT) - THRESHOLD_EPSILON,
    ),
  )

export interface LevelEstimate {
  /** Fractional, as Wplace reports it. */
  readonly level: number
  /** The level estimated for: the one asked for, or the next level when that one is reached. */
  readonly target: number
  readonly pixelsLeft: number
  /**
   * How long painting `pixelsLeft` takes: the charges on hand go at once, the rest as they
   * regenerate. Null until Wplace has reported charges.
   */
  readonly inMs: number | null
}

interface Painted {
  readonly pixels: number
  /** When `pixels` was true, in `Date.now()` milliseconds. */
  readonly at: number
}

let painted: Painted | 'signed-out' | null = null
const listeners = new Set<() => void>()

const notify = (): void => notifyListeners(listeners, 'level listener failed')

/** Record `pixelsPainted` from a `/me` body. Anything but a count forgets the reading. */
export const observePixelsPainted = (value: unknown, at = Date.now()): void => {
  painted =
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? { pixels: value, at }
      : null
  notify()
}

/** Wplace refused the account. */
export const observeSignedOut = (): void => {
  if (painted === 'signed-out') return
  painted = 'signed-out'
  notify()
}

/** Count an accepted paint, unless a reading newer than the paint already includes it. */
export const addPixelsPainted = (count: number, at = Date.now()): void => {
  if (painted === null || painted === 'signed-out' || !(count > 0)) return
  if (at + PAINT_STAMP_GRANULARITY_MS < painted.at) return
  painted = { pixels: painted.pixels + count, at: Math.max(at, painted.at) }
  notify()
}

/** Count every paint Wplace accepts. */
export const installLevelTracking = (): void => {
  // Accepted paints stamp Unix seconds; readings run on `Date.now()` milliseconds.
  onAcceptedPaint((paint) => addPixelsPainted(paint.painted, paint.observedAt * 1_000))
}

/**
 * The estimate toward `target`, or toward the next level when `target` is null or already reached.
 * `'signed-out'` when Wplace refused the account; null until it has reported a count.
 */
export const levelEstimate = (
  target: number | null,
  now = Date.now(),
): LevelEstimate | 'signed-out' | null => {
  if (painted === null || painted === 'signed-out') return painted
  const level = levelAt(painted.pixels)
  const goal = Math.max(Math.floor(level) + 1, target ?? 0)
  const pixelsLeft = pixelsForLevel(goal) - painted.pixels
  const charges = chargeForecast(now)
  const inMs =
    charges === null ? null : Math.max(0, (pixelsLeft - charges.count) * charges.cooldownMs)
  return { level, target: goal, pixelsLeft, inMs }
}

export const onLevelChange = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const resetLevel = (): void => {
  painted = null
  listeners.clear()
}
