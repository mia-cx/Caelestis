import { isRecord } from '@caelestis/shared'
import { notifyListeners } from './listeners.js'
import { type AcceptedPaint, onAcceptedPaint } from './paint-requests.js'
import { nextPixelObservation } from './pixel-observation.js'

/**
 * The signed-in painter's pixel charges, and when they will be full.
 *
 * Wplace reports `charges: { count, max, cooldownMs }` on `/me`. `count` is fractional and grows by
 * one charge every `cooldownMs`, so one reading is enough to project the count forward until the
 * next reading replaces it. Accepted paints spend charges at once, so the forecast does not lag
 * behind the painter until Wplace re-reads the account.
 *
 * Invariant: charges never read higher than they really are, and a paint is never spent twice
 * within one account. The client can't see when the server handled a request, only the order in
 * which the page sent requests and received replies (`nextPixelObservation`), so every rule here
 * compares event numbers, never clock values:
 *
 * - A paint belongs to the account whose `/me` was last requested before Wplace sent it. A reading
 *   for another account starts over, and a paint sent before that account's first read is never
 *   spent from its charges.
 * - A reading replaces the snapshot only when its read was requested after the snapshot's. A slow
 *   reply to an older read can't include anything the newer one missed, so it's ignored.
 * - A paint whose reply arrived before a read was requested is surely in that reading, so it isn't
 *   spent against it. Any other accepted paint may not be, so it's spent: against the snapshot when
 *   it's accepted, and again against each newer reading requested before its reply. If the reading
 *   already had it, the count reads that paint low until the next read; it never reads high.
 */

export interface ChargeSnapshot {
  readonly count: number
  readonly max: number
  readonly cooldownMs: number
  /** When `count` was true, in `Date.now()` milliseconds. */
  readonly at: number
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

/** What spending needs from an accepted paint: its size and its place in the page's event order. */
export type ChargeSpend = Pick<AcceptedPaint, 'painted' | 'sent' | 'answered'>

type ChargeListener = () => void

let snapshot: ChargeSnapshot | null = null
/** Wplace's user id for the readings; undefined before the first. */
let account: number | null | undefined
/** When the account's first read was requested: paints sent earlier belong to another account. */
let since = 0
/** When the newest reading taken in was requested. */
let latest = 0
/** The account's paints answered after `latest` was requested, which that reading may not include. */
let unsure: ChargeSpend[] = []
const listeners = new Set<ChargeListener>()

const notify = (): void => notifyListeners(listeners, 'charge listener failed')

const projectedCount = (state: ChargeSnapshot, now: number): number =>
  Math.min(state.max, state.count + Math.max(0, now - state.at) / state.cooldownMs)

/**
 * Record the `charges` object from a `/me` body for user `id`, whose read was requested at event
 * `requested`. Returns whether it was usable; an older read answered late is usable but ignored.
 */
export const observeCharges = (
  value: unknown,
  at = Date.now(),
  requested = nextPixelObservation(),
  id: number | null = null,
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
  if (id !== account) {
    account = id
    since = requested
    unsure = []
  } else if (requested < latest) return true
  latest = requested
  unsure = unsure.filter((paint) => paint.answered > requested)
  const pending = unsure.reduce((sum, paint) => sum + paint.painted, 0)
  snapshot = { count: Math.max(0, Math.min(count, max) - pending), max, cooldownMs, at }
  notify()
  return true
}

/**
 * Drop the reading when Wplace no longer vouches for it: signed out, or an unreadable account. The
 * account's unsure paints stay, for the next reading to spend.
 */
export const forgetCharges = (): void => {
  if (snapshot === null) return
  snapshot = null
  notify()
}

/**
 * Spend charges on an accepted paint, projecting first so regeneration since the reading counts.
 * The clock never rewinds.
 */
export const spendCharges = (paint: ChargeSpend, at = Date.now()): void => {
  if (account === undefined || !(paint.painted > 0)) return
  if (paint.sent < since || paint.answered < latest) return
  unsure = [...unsure, paint]
  if (snapshot === null) return
  const spentAt = Math.max(at, snapshot.at)
  snapshot = {
    ...snapshot,
    count: Math.max(0, projectedCount(snapshot, spentAt) - paint.painted),
    at: spentAt,
  }
  notify()
}

/** Spend charges on every paint Wplace accepts. */
export const installChargeSpending = (): void => {
  onAcceptedPaint((paint) => spendCharges(paint))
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
  account = undefined
  since = 0
  latest = 0
  unsure = []
  listeners.clear()
}
