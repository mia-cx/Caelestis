import { isRecord } from '@caelestis/shared'
import { notifyListeners } from './listeners.js'
import { onPaintCharge, type PaintCharge } from './paint-requests.js'
import { nextPixelObservation } from './pixel-observation.js'

/**
 * The signed-in painter's pixel charges, and when they will be full.
 *
 * Wplace reports `charges: { count, max, cooldownMs }` on `/me`. `count` is fractional and grows by
 * one charge every `cooldownMs`, so one reading is enough to project the count forward. Paints
 * spend charges as Wplace sends them, so the forecast keeps up with the painter between reads.
 *
 * Invariant: the forecast never reads higher than the server's balance for the account of the
 * reading it shows, and a paint is spent at most once against that reading. The client can't see
 * when the server handles a request, only the order in which the page sent requests and received
 * replies (`nextPixelObservation`), so every rule compares those event numbers, never the clock:
 *
 * - The reading shown is the one whose read was requested last. A slow reply to an older read
 *   can't include anything the newer read missed, so it never replaces it.
 * - A paint is spent the moment Wplace sends it, before the server can, and given back if Wplace
 *   refuses it. Once its reply says how many pixels the server accepted, only those stay spent.
 * - A paint is left out of a reading only when its reply arrived before that read was requested:
 *   then the server had surely spent it. Any other paint may not be in the reading, so it's spent
 *   against it. If the reading had it after all, the count reads that paint low until a read
 *   requested after its reply.
 * - A paint sent before a read for another account was requested belongs to that account, and is
 *   never spent from this one's. A paint sent after the last read the previous account is known by
 *   may be either account's, so it's spent.
 *
 * The forecast follows the account of the newest reading. After Wplace switches accounts it shows
 * the previous account's charges until the first read of the new one arrives, since nothing before
 * that tells the client the account changed. Wplace signs in on a fresh page load, which starts
 * over anyway.
 */

export interface ChargeForecast {
  readonly count: number
  readonly max: number
  readonly full: boolean
  /** Zero once full. */
  readonly fullInMs: number
  /** How long one charge takes to regenerate. */
  readonly cooldownMs: number
}

/** One `/me` charge reading. */
export interface ChargeReading {
  readonly count: number
  readonly max: number
  readonly cooldownMs: number
  /** When `count` was true, in `Date.now()` milliseconds. */
  readonly at: number
  /** Where the read's request falls in the page's event order. */
  readonly requested: number
  /** Wplace's user id, or null when `/me` gave none. */
  readonly account: number | null
}

interface LedgerPaint {
  readonly identity: object
  readonly painted: number
  readonly sent: number
  /** When it was sent, in `Date.now()` milliseconds. */
  readonly at: number
  /** Where its reply's arrival falls in the page's event order; null until it arrives. */
  readonly answered: number | null
}

/** What the client knows about the charges: the reading shown, and the paints spent against it. */
export interface ChargeLedger {
  readonly reading: ChargeReading | null
  /** The request of the newest read taken in, which a slower older read never replaces. */
  readonly latest: number
  /** The newest read's account; undefined before the first. */
  readonly account: number | null | undefined
  /** Paints sent before this event belong to an earlier account. */
  readonly cutoff: number
  /** Every paint spent against the reading, in the order they were sent. */
  readonly paints: readonly LedgerPaint[]
}

export type ChargeEvent =
  | { readonly kind: 'read'; readonly reading: ChargeReading }
  | { readonly kind: 'forget' }
  | PaintCharge

export const EMPTY_LEDGER: ChargeLedger = {
  reading: null,
  latest: 0,
  account: undefined,
  cutoff: 0,
  paints: [],
}

/** `paints` without those surely in a read requested at `requested`, or another account's. */
const spendable = (
  paints: readonly LedgerPaint[],
  requested: number,
  cutoff: number,
): LedgerPaint[] =>
  paints.filter(
    (paint) => paint.sent > cutoff && !(paint.answered !== null && paint.answered < requested),
  )

const takeReading = (ledger: ChargeLedger, reading: ChargeReading): ChargeLedger => {
  if (reading.requested < ledger.latest) {
    // An older read answering late. Another account's still says this one began after it.
    if (ledger.account === undefined || reading.account === ledger.account) return ledger
    const cutoff = Math.max(ledger.cutoff, reading.requested)
    return { ...ledger, cutoff, paints: spendable(ledger.paints, ledger.latest, cutoff) }
  }
  const switched = ledger.account !== undefined && reading.account !== ledger.account
  const cutoff = switched ? ledger.latest : ledger.cutoff
  return {
    reading,
    latest: reading.requested,
    account: reading.account,
    cutoff,
    paints: spendable(ledger.paints, reading.requested, cutoff),
  }
}

/** The ledger after one event. Pure: the same events in the same order give the same ledger. */
export const reconcileCharges = (ledger: ChargeLedger, event: ChargeEvent): ChargeLedger => {
  switch (event.kind) {
    case 'read':
      return takeReading(ledger, event.reading)
    case 'forget':
      // The paints stay: the next reading may not include them either.
      return ledger.reading === null ? ledger : { ...ledger, reading: null }
    case 'sent': {
      const { identity, painted, order, at } = event
      const paint = { identity, painted, sent: order, at, answered: null }
      return { ...ledger, paints: [...ledger.paints, paint] }
    }
    case 'answered':
      return {
        ...ledger,
        paints: spendable(
          ledger.paints.map((paint) =>
            paint.identity === event.identity
              ? {
                  ...paint,
                  answered: event.order,
                  // The server spent only what it accepted.
                  painted: Math.min(paint.painted, event.painted ?? paint.painted),
                }
              : paint,
          ),
          ledger.latest,
          ledger.cutoff,
        ),
      }
    case 'refused':
      return {
        ...ledger,
        paints: ledger.paints.filter((paint) => paint.identity !== event.identity),
      }
  }
}

/** The charges `ledger` gives at `now`: its reading, regenerating, less each paint as it was sent. */
export const chargesOf = (ledger: ChargeLedger, now: number): ChargeForecast | null => {
  const { reading } = ledger
  if (reading === null) return null
  let count = Math.min(reading.count, reading.max)
  let at = reading.at
  const regenerate = (until: number): void => {
    if (until <= at) return
    count = Math.min(reading.max, count + (until - at) / reading.cooldownMs)
    at = until
  }
  for (const paint of ledger.paints) {
    regenerate(paint.at)
    count = Math.max(0, count - paint.painted)
  }
  regenerate(now)
  const fullInMs = Math.max(0, (reading.max - count) * reading.cooldownMs)
  return {
    count,
    max: reading.max,
    full: fullInMs === 0,
    fullInMs,
    cooldownMs: reading.cooldownMs,
  }
}

type ChargeListener = () => void

let ledger = EMPTY_LEDGER
const listeners = new Set<ChargeListener>()

const notify = (): void => notifyListeners(listeners, 'charge listener failed')

const apply = (event: ChargeEvent): void => {
  const next = reconcileCharges(ledger, event)
  if (next === ledger) return
  ledger = next
  notify()
}

/**
 * Record the `charges` object from a `/me` body for user `id`, whose read was requested at event
 * `requested`. Returns whether it was usable; an older read answering late is usable but not shown.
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
  apply({ kind: 'read', reading: { count, max, cooldownMs, at, requested, account: id } })
  return true
}

/** Drop the reading when Wplace no longer vouches for it: signed out, or an unreadable account. */
export const forgetCharges = (): void => apply({ kind: 'forget' })

const signOutListeners = new Set<() => void>()

/**
 * Wplace refused the account. Drops the reading, and tells sign-out listeners even when this page
 * never had one, since what a previous page left for the account (a reminder) is now stale too.
 */
export const observeChargesSignedOut = (): void => {
  forgetCharges()
  notifyListeners(signOutListeners, 'sign-out listener failed')
}

export const onChargesSignedOut = (listener: () => void): (() => void) => {
  signOutListeners.add(listener)
  return () => signOutListeners.delete(listener)
}

/** Spend charges on every paint Wplace sends, and give them back when it's refused. */
export const installChargeSpending = (): void => {
  onPaintCharge(apply)
}

/** Null until Wplace has reported charges. */
export const chargeForecast = (now = Date.now()): ChargeForecast | null => chargesOf(ledger, now)

/**
 * The reading the forecast stands on, null without one. Each `/me` read is its own object, so a
 * caller can tell a fresh reading from a paint that changed nothing.
 */
export const chargeReading = (): object | null => ledger.reading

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
  ledger = EMPTY_LEDGER
  listeners.clear()
  signOutListeners.clear()
}
