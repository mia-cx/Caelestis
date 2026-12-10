import { isRecord } from '@caelestis/shared'
import { count } from './debug.js'
import { flushDraftWrites } from './draft-pixels.js'
import { notifyListeners } from './listeners.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { isPageInstance } from './page-world.js'
import { nextPixelObservation } from './pixel-observation.js'
import {
  beginSubmission,
  finishSubmission,
  type PaintedTile,
  retainAcceptedPaint,
} from './tile-pixels.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/** Opaque identity shared only between the synchronous submit tap and its accepted response. */
export interface PaintSubmission {
  readonly identity: object
}

/** A `/paint` submission Wplace's server accepted in full. */
export interface AcceptedPaint {
  readonly submission: PaintSubmission
  readonly season: number
  readonly tiles: readonly PaintedTile[]
  readonly painted: number
  /** When the reply was read, in Unix seconds. */
  readonly observedAt: number
  /** Where Wplace sending the paint falls in the page's event order (`nextPixelObservation`). */
  readonly sent: number
}

/**
 * A paint as its charges see it: sent with its size, then answered or refused. Each event's `order`
 * is its place in the page's event order (`nextPixelObservation`), taken as it happened; `at` is
 * when it was sent, in `Date.now()` milliseconds. `sent` always comes first.
 */
export type PaintCharge =
  | {
      readonly kind: 'sent'
      readonly identity: object
      readonly painted: number
      readonly order: number
      readonly at: number
    }
  | {
      readonly kind: 'answered'
      readonly identity: object
      readonly order: number
      /** How many pixels the reply says the server accepted; null when it doesn't say. */
      readonly painted: number | null
    }
  | { readonly kind: 'refused'; readonly identity: object }

type AcceptedPaintListener = (paint: AcceptedPaint) => void
type PaintSubmissionListener = (submission: PaintSubmission) => void
type PaintChargeListener = (event: PaintCharge) => void
const acceptedPaintListeners = new Set<AcceptedPaintListener>()
const paintSubmissionListeners = new Set<PaintSubmissionListener>()
const paintChargeListeners = new Set<PaintChargeListener>()

/** Follow every paint's charges from the moment Wplace sends it. */
export const onPaintCharge = (listener: PaintChargeListener): (() => void) => {
  paintChargeListeners.add(listener)
  return () => paintChargeListeners.delete(listener)
}

const notifyCharge = (event: PaintCharge): void =>
  notifyListeners(paintChargeListeners, 'paint charge listener failed', event)

/** How many pixels a `/paint` body asks for; zero when it can't be read. */
const pixelsAskedFor = (body: unknown): number => {
  if (!isRecord(body) || !Array.isArray(body.tiles)) return 0
  let pixels = 0
  for (const tile of body.tiles)
    if (isRecord(tile) && isRecord(tile.pixels) && Array.isArray(tile.pixels.colors))
      pixels += tile.pixels.colors.length
  return pixels
}

/** Observe the public paint payload only after Wplace reports how many pixels it accepted. */
export const onAcceptedPaint = (listener: AcceptedPaintListener): (() => void) => {
  acceptedPaintListeners.add(listener)
  return () => acceptedPaintListeners.delete(listener)
}

/** Snapshot browser-owned state before Wplace can clear its submitted draft. */
export const onPaintSubmission = (listener: PaintSubmissionListener): (() => void) => {
  paintSubmissionListeners.add(listener)
  return () => paintSubmissionListeners.delete(listener)
}

/** How many pixels a `/paint` reply says the server accepted; null when it doesn't say. */
const acceptedCount = (reply: unknown): number | null =>
  isRecord(reply) && Number.isSafeInteger(reply.painted) && Number(reply.painted) >= 0
    ? Number(reply.painted)
    : null

const observedPaintFrom = (
  body: unknown,
  response: unknown,
  submission: PaintSubmission,
  sendOrder: number,
): AcceptedPaint | null => {
  if (!isRecord(body) || !isRecord(response)) return null
  if (!Number.isSafeInteger(body.season) || !Array.isArray(body.tiles)) return null
  if (!Number.isSafeInteger(response.painted) || Number(response.painted) < 0) return null
  const tiles: PaintedTile[] = []
  for (const raw of body.tiles) {
    if (!isRecord(raw) || !isRecord(raw.pixels)) return null
    const pixels = raw.pixels
    if (
      !Number.isSafeInteger(raw.x) ||
      !Number.isSafeInteger(raw.y) ||
      !Array.isArray(pixels.x) ||
      !Array.isArray(pixels.y) ||
      !Array.isArray(pixels.colors) ||
      !pixels.x.every(Number.isSafeInteger) ||
      !pixels.y.every(Number.isSafeInteger) ||
      !pixels.colors.every(Number.isSafeInteger)
    )
      return null
    tiles.push({
      x: Number(raw.x),
      y: Number(raw.y),
      pixels: {
        x: pixels.x as number[],
        y: pixels.y as number[],
        colors: pixels.colors as number[],
      },
    })
  }
  return {
    submission,
    season: Number(body.season),
    tiles,
    painted: Number(response.painted),
    observedAt: Math.floor(Date.now() / 1_000),
    sent: sendOrder,
  }
}

const paintRoute: RequestRoute = (request) => {
  if (request.url.origin !== BACKEND_ORIGIN || request.url.pathname !== '/paint') return undefined
  const { input, init, realm } = request
  const submitted = isPageInstance(input, 'Request', realm as unknown as Record<string, unknown>)
    ? (input as Request).clone()
    : new realm.Request(input as RequestInfo, init)
  if (submitted.method.toUpperCase() !== 'POST') return undefined
  // Routes run before the request is sent.
  const sendOrder = nextPixelObservation()
  const sentAt = Date.now()
  const submission: PaintSubmission = { identity: {} }
  const { identity } = submission
  beginSubmission(identity)
  flushDraftWrites()
  notifyListeners(paintSubmissionListeners, 'paint submission listener failed', submission)
  const body = submitted.json().catch(() => null)
  // Charges hear of the paint once its size is read; its outcome waits on the same read, so the
  // send always comes first.
  void body.then((sent) => {
    const painted = pixelsAskedFor(sent)
    if (painted > 0) notifyCharge({ kind: 'sent', identity, painted, order: sendOrder, at: sentAt })
  })
  const refused = (): void => void body.then(() => notifyCharge({ kind: 'refused', identity }))
  const finish = (): void => finishSubmission(identity)
  return {
    response: (response) => {
      if (!response.ok) {
        refused()
        finish()
        return response
      }
      const accepted = nextPixelObservation()
      const answered = (painted: number | null): void =>
        notifyCharge({ kind: 'answered', identity, order: accepted, painted })
      try {
        const answer = response
          .clone()
          .json()
          .catch(() => null)
        void Promise.all([body, answer]).then(([sent, reply]) => {
          try {
            answered(acceptedCount(reply))
            const paint = observedPaintFrom(sent, reply, submission, sendOrder)
            if (paint === null) return
            retainAcceptedPaint(submission.identity, paint.tiles, paint.painted, accepted)
            notifyListeners(acceptedPaintListeners, 'accepted paint listener failed', paint)
          } finally {
            finish()
          }
        })
      } catch {
        void body.then(() => answered(null))
        finish()
        count('telemetry:paint-response-unreadable')
      }
      return response
    },
    failed: () => {
      refused()
      finish()
    },
  }
}

/** Watch Wplace's paint submissions, and keep what its server accepted. */
export const observePaintRequests = (): void => {
  observePageRequests(paintRoute)
}
