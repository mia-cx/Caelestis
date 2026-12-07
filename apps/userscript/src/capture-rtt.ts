import { CAPTURE_RTT_GAP_MS, CAPTURE_RTT_REFRESH_MS } from '@caelestis/shared'
import { reportMs, wplaceRtt } from './capture-timing.js'
import { type CaptureView, localClock, sendCapture } from './presence-client.js'

/**
 * A lobby's server keeps each member's round trip to Wplace, from `capture-rtt`, for ordering the
 * lobby by latency. It is its own message, apart from the latency reports for the server's log,
 * so neither waits on the other's allowance.
 */

/**
 * The shortest gap this tab leaves between two `capture-rtt` to one session: twice the server's
 * allowance, so one held up in the socket's outbox never lands inside it.
 */
const SEND_GAP_MS = 2 * CAPTURE_RTT_GAP_MS
/** A round trip worth sending again before its refresh: this much slower or faster, at least. */
const CHANGE_RATIO = 0.1
const CHANGE_MIN_MS = 20

/** Per session, by server and session id: the round trip last sent, and when. */
const sent = new Map<string, { readonly ms: number; readonly at: number }>()

/**
 * Keep the lobby's server holding this tab's round trip while it is in the lobby: send it once
 * there is one, again when it changes meaningfully, and before the server's copy ages out, never
 * sooner than `SEND_GAP_MS` after the last.
 */
export const shareRtt = ({ server, sessionId }: CaptureView): void => {
  const rtt = wplaceRtt()
  if (rtt === null) return
  const ms = reportMs(rtt)
  const key = `${server.url}:${sessionId}`
  const last = sent.get(key)
  const now = localClock()
  if (last !== undefined) {
    if (now - last.at < SEND_GAP_MS) return
    const changed = Math.abs(ms - last.ms) >= Math.max(CHANGE_MIN_MS, last.ms * CHANGE_RATIO)
    if (!changed && now - last.at < CAPTURE_RTT_REFRESH_MS) return
  }
  if (sendCapture(server, { type: 'capture-rtt', wplaceRttMs: ms })) sent.set(key, { ms, at: now })
}
