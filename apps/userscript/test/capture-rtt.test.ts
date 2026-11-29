import { CAPTURE_RTT_GAP_MS, CAPTURE_RTT_REFRESH_MS } from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { connectPresence, FakeWebSocket } from './presence-socket.js'

const BACKEND = 'https://backend.wplace.live'

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => ({ wplaceUserId: 42, displayName: 'Mia' }),
  loadAccount: async () => undefined,
}))

const teardown: (() => void)[] = []
afterEach(() => {
  for (const undo of teardown.splice(0).reverse()) undo()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

const sent = (socket: FakeWebSocket, type: string) =>
  socket.sent.map((data) => JSON.parse(data)).filter((event) => event.type === type)

/**
 * A tab on an event server timing Wplace's requests, with Wplace's backend answering each when the
 * test says. `roundTrip` sends one request and answers it `ms` later; `share` is the lobby's tick.
 */
const inLobby = async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const answers: ((response: Response) => void)[] = []
  const serverFetch = window.fetch
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    URL.parse(input instanceof Request ? input.url : String(input), window.location.href)
      ?.origin === BACKEND
      ? new Promise<Response>((resolve) => answers.push(resolve))
      : serverFetch(input, init)) as typeof fetch
  teardown.push(() => {
    window.fetch = serverFetch
  })
  const { installPageRequestObserver } = await import('../src/page-requests.js')
  const requests = installPageRequestObserver(window)
  teardown.push(() => requests?.restore())
  const timing = await import('../src/capture-timing.js')
  timing.observeWplaceTiming()
  const { shareRtt } = await import('../src/capture-rtt.js')
  const { captureViews } = await import('../src/presence-client.js')
  const answer = async () => {
    answers.shift()?.(new Response(null, { status: 200 }))
    await vi.advanceTimersByTimeAsync(0)
  }
  return {
    socket,
    timing,
    answer,
    roundTrip: async (ms: number) => {
      void window.fetch(`${BACKEND}/me`)
      await vi.advanceTimersByTimeAsync(ms)
      await answer()
    },
    share: async () => {
      for (const view of captureViews()) shareRtt(view)
      await vi.advanceTimersByTimeAsync(0)
    },
  }
}

const rtts = (socket: FakeWebSocket) =>
  sent(socket, 'capture-rtt').map(({ wplaceRttMs }) => wplaceRttMs)

it("keeps the lobby's server holding this tab's round trip, within the server's allowance", async () => {
  const { socket, roundTrip, share } = await inLobby()
  // Nothing measured yet, so nothing to send.
  await share()
  expect(rtts(socket)).toEqual([])
  await roundTrip(100)
  await share()
  expect(rtts(socket)).toEqual([100])
  // A changed round trip waits out twice the server's allowance after the last.
  await roundTrip(300)
  await share()
  expect(rtts(socket)).toEqual([100])
  await vi.advanceTimersByTimeAsync(2 * CAPTURE_RTT_GAP_MS)
  await share()
  expect(rtts(socket)).toEqual([100, 200])
  // A small change isn't worth a message; the same value goes again before the server's expires.
  await roundTrip(210)
  await vi.advanceTimersByTimeAsync(2 * CAPTURE_RTT_GAP_MS)
  await share()
  expect(rtts(socket)).toEqual([100, 200])
  await roundTrip(200)
  await vi.advanceTimersByTimeAsync(CAPTURE_RTT_REFRESH_MS - 2 * CAPTURE_RTT_GAP_MS)
  await roundTrip(200)
  await share()
  expect(rtts(socket)).toEqual([100, 200, 200])
})

it("leaves this tab's paint reports as they were, whatever round trips it shares", async () => {
  const { socket, timing, answer, roundTrip, share } = await inLobby()
  await roundTrip(100)
  await share()
  expect(rtts(socket)).toEqual([100])
  document.body.insertAdjacentHTML(
    'beforeend',
    '<div><button>Cancel</button><button class="btn btn-primary">Paint (0:04)</button></div>',
  )
  document.querySelector('.btn-primary')?.addEventListener('click', () => {
    setTimeout(() => void window.fetch(`${BACKEND}/paint`, { method: 'POST' }), 30)
  })
  const { submitWorldPaintDraft } = await import('../src/wplace-paint.js')
  const slot = timing.timedPress(submitWorldPaintDraft)
  await vi.advanceTimersByTimeAsync(30 + 150)
  await answer()
  const painted = await slot
  // The first paint is reported at once, as with no lobby at all.
  await vi.advanceTimersByTimeAsync(0)
  expect(sent(socket, 'latency-report')).toEqual([
    { type: 'latency-report', wplaceRttMs: 125, rttSamples: 2, paints: [painted] },
  ])
})
