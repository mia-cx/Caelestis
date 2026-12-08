import { isRecord } from '@caelestis/shared'
import { notifyListeners } from './listeners.js'
import { onAcceptedPaint } from './paint-requests.js'
import { nextPixelObservation } from './pixel-observation.js'

/**
 * The signed-in painter's pixel charges, and when they will be full.
 *
 * Wplace reports `charges: { count, max, cooldownMs }` on `/me`. `count` is fractional and grows by
 * one charge every `cooldownMs`, so one reading is enough to project the count forward until the
 * next reading replaces it. Accepted paints spend charges at once, so the forecast does not lag
 * behind the painter until Wplace re-reads the account.
 *
 * Whether a reading already spent a paint is certain only when the paint's reply arrived before
 * the read was requested; then the server had spent it. Every other paint is spent against the
 * reading, whichever order the server handled them in, so the count may read one paint low until
 * the next read but never reads high, and the forecast never says charges are there early.
 */

export interface ChargeSnapshot {
  readonly count: number
  readonly max: number
  readonly cooldownMs: number
  /** When `count` was true, in `Date.now()` milliseconds. */
  readonly at: number
  /** Where the read's request falls in the page's event order (`nextPixelObservation`). */
  readonly requested: number
}

/** An accepted paint, and where its reply's arrival falls in the page's event order. */
interface Spend {
  readonly painted: number
  readonly answered: number
}

export interface ChargeForecast {
  readonly count: number
  readonly max: number
  readonly full: boolean
  /** Zero once full. */
  readonly fullInMs: number
  /** How long one charge takes to regenerate. */
  readonly cooldownMs: number
}

type ChargeListener = () => void

let snapshot: ChargeSnapshot | null = null
/** Paints answered after the reading was requested, which it may not include. */
let unsure: Spend[] = []
const listeners = new Set<ChargeListener>()

const notify = (): void => notifyListeners(listeners, 'charge listener failed')

const projectedCount = (state: ChargeSnapshot, now: number): number =>
  Math.min(state.max, state.count + Math.max(0, now - state.at) / state.cooldownMs)

/**
 * Record the `charges` object from a `/me` body whose read was requested at event `requested`,
 * spending against it every paint answered since. Returns whether it was usable.
 */
export const observeCharges = (
  value: unknown,
  at = Date.now(),
  requested = nextPixelObservation(),
): boolean => {
  if (!isRecord(value)) return false
  const { count, max, cooldownMs } = value
  if (
    typeof count !== 'number' ||
    typeof max !== 'number' ||
    typeof cooldownMs !== 'number' ||
    !Number.isFinite(count) ||
    !Number.isFinite(max) ||
    !Number.isFinite(cooldownMs) ||
    count < 0 ||
    max <= 0 ||
    cooldownMs <= 0
  )
    return false
  unsure = unsure.filter((paint) => paint.answered > requested)
  const pending = unsure.reduce((sum, paint) => sum + paint.painted, 0)
  snapshot = {
    count: Math.max(0, Math.min(count, max) - pending),
    max,
    cooldownMs,
    at,
    requested,
  }
  notify()
  return true
}

/** Drop the reading when Wplace no longer vouches for it: signed out, or an unreadable account. */
export const forgetCharges = (): void => {
  unsure = []
  if (snapshot === null) return
  snapshot = null
  notify()
}

/**
 * Spend charges on an accepted paint whose reply arrived at event `answered`, projecting first so
 * regeneration since the reading counts. A paint answered before the read was requested is already
 * in it, so it isn't spent twice. The clock never rewinds.
 */
export const spendCharges = (painted: number, answered: number, at = Date.now()): void => {
  if (snapshot === null || !(painted > 0)) return
  if (answered < snapshot.requested) return
  unsure = [...unsure, { painted, answered }]
  const spentAt = Math.max(at, snapshot.at)
  snapshot = {
    ...snapshot,
    count: Math.max(0, projectedCount(snapshot, spentAt) - painted),
    at: spentAt,
  }
  notify()
}

/** Spend charges on every paint Wplace accepts. */
export const installChargeSpending = (): void => {
  onAcceptedPaint((paint) => spendCharges(paint.painted, paint.answered))
}

/** Null until Wplace has reported charges. */
export const chargeForecast = (now = Date.now()): ChargeForecast | null => {
  if (snapshot === null) return null
  const count = projectedCount(snapshot, now)
  const fullInMs = Math.max(0, (snapshot.max - count) * snapshot.cooldownMs)
  return {
    count,
    max: snapshot.max,
    full: fullInMs === 0,
    fullInMs,
    cooldownMs: snapshot.cooldownMs,
  }
}

export const onChargesChange = (listener: ChargeListener): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** `m:ss` under an hour, `h:mm:ss` above it, rounded up to the second so it never reads 0:00 early. */
export const formatCountdown = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

export const resetCharges = (): void => {
  snapshot = null
  unsure = []
  listeners.clear()
}
