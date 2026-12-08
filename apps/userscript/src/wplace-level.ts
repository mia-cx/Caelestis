import { notifyListeners } from './listeners.js'
import { onAcceptedPaint } from './paint-requests.js'
import { chargeForecast } from './wplace-charges.js'

/**
 * The signed-in painter's level, and how far it is to a higher one.
 *
 * Wplace's server computes `level` from `pixelsPainted` and `/me` reports both. The formula,
 * `level = 1 + (pixelsPainted / 30) ^ 0.65`, is in no client code; it reproduces a live `/me`
 * reading to the last digit (1,080,239 pixels → level 916.5015599211556).
 *
 * Accepted paints add to the count at once, so the estimate keeps up between Wplace's reads. A
 * paint counts on top of a reading only when Wplace sent it after that reading arrived, since only
 * then can the server not have included it. A paint sent while a read was under way may or may not
 * be in it, so that reading leaves it out, and the reading before it, which can't include it,
 * still counts it. The count is the highest any recent reading gives: each counts every paint at
 * most once, and the newest reading still wins when painting elsewhere raised the count.
 */

const LEVEL_SCALE_PIXELS = 30
const LEVEL_EXPONENT = 0.65
/** Absorbs floating-point error in the inverse, so a whole threshold doesn't round up a pixel. */
const THRESHOLD_EPSILON = 1e-6
/**
 * Readings kept to count paints against. Each read overlapping a paint is one more reading that
 * may leave it out, so this many back-to-back overlaps pass before a paint can go uncounted until
 * the next read.
 */
const KEPT_READINGS = 8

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

/** One `/me` count, and when its response arrived, in `Date.now()` milliseconds. */
interface Reading {
  readonly pixels: number
  readonly at: number
}

/** One accepted paint, and when Wplace sent it, in `Date.now()` milliseconds. */
interface Paint {
  readonly pixels: number
  readonly sentAt: number
}

let readings: Reading[] = []
let paints: Paint[] = []
let signedOut = false
const listeners = new Set<() => void>()

const notify = (): void => notifyListeners(listeners, 'level listener failed')

/** Each reading plus the paints sent after it arrived; the highest of them. */
const pixelsPainted = (): number | null => {
  let best: number | null = null
  for (const reading of readings) {
    let pixels = reading.pixels
    for (const paint of paints) if (paint.sentAt >= reading.at) pixels += paint.pixels
    best = best === null ? pixels : Math.max(best, pixels)
  }
  return best
}

/**
 * Record `pixelsPainted` from a `/me` body whose response arrived `at`, stamped no earlier than
 * it arrived. Anything but a count forgets every reading.
 */
export const observePixelsPainted = (value: unknown, at = Date.now()): void => {
  signedOut = false
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    readings = []
    paints = []
  } else {
    readings = [...readings, { pixels: value, at }].slice(-KEPT_READINGS)
    // A paint sent before every kept reading arrived adds to none of them.
    const oldest = Math.min(...readings.map((reading) => reading.at))
    paints = paints.filter((paint) => paint.sentAt >= oldest)
  }
  notify()
}

/** Wplace refused the account. */
export const observeSignedOut = (): void => {
  if (signedOut) return
  signedOut = true
  readings = []
  paints = []
  notify()
}

/** Count an accepted paint of `pixels`, which Wplace sent at `sentAt`, stamped no later than sent. */
export const addPixelsPainted = (pixels: number, sentAt: number): void => {
  if (readings.length === 0 || !(pixels > 0)) return
  paints = [...paints, { pixels, sentAt }]
  notify()
}

/** Count every paint Wplace accepts. */
export const installLevelTracking = (): void => {
  onAcceptedPaint((paint) => addPixelsPainted(paint.painted, paint.sentAt))
}

/**
 * The estimate toward `target`, or toward the next level when `target` is null or already reached.
 * `'signed-out'` when Wplace refused the account; null until it has reported a count.
 */
export const levelEstimate = (
  target: number | null,
  now = Date.now(),
): LevelEstimate | 'signed-out' | null => {
  if (signedOut) return 'signed-out'
  const pixels = pixelsPainted()
  if (pixels === null) return null
  const level = levelAt(pixels)
  const goal = Math.max(Math.floor(level) + 1, target ?? 0)
  const pixelsLeft = pixelsForLevel(goal) - pixels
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
  readings = []
  paints = []
  signedOut = false
  listeners.clear()
}
