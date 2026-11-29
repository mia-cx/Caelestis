import { LATENCY_REPORT_GAP_MS, MAX_PRESENCE_MESSAGES_PER_SECOND } from '@caelestis/shared'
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

const reports = (socket: FakeWebSocket) =>
  socket.sent.map((data) => JSON.parse(data)).filter((event) => event.type === 'latency-report')

/**
 * Time this tab's Wplace requests, with Wplace's backend answering each when the test says;
 * everything else is the server's. `roundTrip` sends one request and answers it `ms` later.
 */
const observeWplace = async () => {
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
  const answer = async (status = 200) => {
    answers.shift()?.(new Response(null, { status }))
    await vi.advanceTimersByTimeAsync(0)
  }
  const roundTrip = async (ms: number) => {
    void window.fetch(`${BACKEND}/me`)
    await vi.advanceTimersByTimeAsync(ms)
    await answer()
  }
  return { timing, answer, roundTrip }
}

it("reports this tab's latency to Wplace to an event server, with each Paint click timed", async () => {
  const { socket, dispose } = await connectPresence({
    capture: 1,
    scope: 'report',
    canWrite: true,
  })
  teardown.push(dispose)
  const { timing, answer, roundTrip } = await observeWplace()

  await roundTrip(100)
  // The territory event's Paint panel is open; Wplace sends a paint 30 ms after a Paint click.
  document.body.insertAdjacentHTML(
    'beforeend',
    '<div><button>Cancel</button><button class="btn btn-primary">Paint (0:04)</button></div>',
  )
  let sends = false
  document.querySelector('.btn-primary')?.addEventListener('click', () => {
    if (sends) setTimeout(() => void window.fetch(`${BACKEND}/paint`, { method: 'POST' }), 30)
  })
  // A click Wplace sent nothing for in the ten seconds it waits doesn't take the next click's
  // request.
  document.querySelector<HTMLButtonElement>('.btn-primary')?.click()
  await vi.advanceTimersByTimeAsync(10_500)
  sends = true
  // A capture slot presses Paint the same way, and shares the click's timing.
  const { submitWorldPaintDraft } = await import('../src/wplace-paint.js')
  const slot = timing.timedPress(submitWorldPaintDraft)
  await vi.advanceTimersByTimeAsync(30 + 150)
  await answer(200)
  const painted = { clickToSendMs: 30, sendToResponseMs: 150, status: 200 }
  await expect(slot).resolves.toEqual(painted)
  // The first paint is reported at once; the median is over both round trips.
  await vi.advanceTimersByTimeAsync(0)
  expect(reports(socket)).toEqual([
    { type: 'latency-report', wplaceRttMs: 125, rttSamples: 2, paints: [painted] },
  ])

  // Five minutes with nothing new to say send nothing.
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(reports(socket)).toHaveLength(1)
  // A new round trip goes out at the next report, without those older than five minutes.
  await vi.advanceTimersByTimeAsync(60_000)
  await roundTrip(120)
  await vi.advanceTimersByTimeAsync(4 * 60_000)
  expect(reports(socket).slice(1)).toEqual([
    { type: 'latency-report', wplaceRttMs: 120, rttSamples: 1, paints: [] },
  ])
})

it("times an arena Paint click by its paint on Wplace's territory socket and the server's reply", async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const page = window as unknown as { WebSocket: typeof WebSocket }
  const nativeSocket = page.WebSocket
  teardown.push(() => {
    page.WebSocket = nativeSocket
  })
  const timing = await import('../src/capture-timing.js')
  timing.observeWplaceTiming()
  // Wplace's territory store opens its socket, and sends a paint frame 30 ms after Paint.
  const territory = new page.WebSocket(
    'wss://backend.wplace.live/territory/ws?since=0',
  ) as unknown as FakeWebSocket
  territory.readyState = FakeWebSocket.OPEN
  let id = 0
  document.body.insertAdjacentHTML(
    'beforeend',
    '<div><button>Cancel</button><button class="btn btn-primary">Paint (0:04)</button></div>',
  )
  document.querySelector('.btn-primary')?.addEventListener('click', () => {
    setTimeout(() => territory.send(JSON.stringify({ t: 'paint', pixels: [[1, 2]], id: ++id })), 30)
  })
  const ack = (result: unknown) =>
    territory.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify({ t: 'ack', id, result }) }),
    )
  const { submitWorldPaintDraft } = await import('../src/wplace-paint.js')

  const slot = timing.timedPress(submitWorldPaintDraft)
  await vi.advanceTimersByTimeAsync(30 + 150)
  ack({ painted: 1, refused: 0, seq: 9 })
  const painted = { clickToSendMs: 30, sendToResponseMs: 150, status: 200 }
  await expect(slot).resolves.toEqual(painted)
  // Wplace's frame went out as it sent it.
  expect(territory.sent).toEqual([JSON.stringify({ t: 'paint', pixels: [[1, 2]], id: 1 })])

  // A refusal arrives as a successful reply; it is still a refusal.
  const refusedSlot = timing.timedPress(submitWorldPaintDraft)
  await vi.advanceTimersByTimeAsync(30 + 90)
  ack({ painted: 0, refused: 1, reason: 'not-adjacent', seq: 9 })
  const refused = { clickToSendMs: 30, sendToResponseMs: 90, status: 403 }
  await expect(refusedSlot).resolves.toEqual(refused)

  await vi.advanceTimersByTimeAsync(0)
  expect(reports(socket)).toEqual([
    { type: 'latency-report', wplaceRttMs: 150, rttSamples: 1, paints: [painted] },
  ])
})

it("settles a paint on its own socket's reply when the socket it replaced closes late", async () => {
  const { dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const page = window as unknown as { WebSocket: typeof WebSocket }
  const nativeSocket = page.WebSocket
  teardown.push(() => {
    page.WebSocket = nativeSocket
  })
  const timing = await import('../src/capture-timing.js')
  timing.observeWplaceTiming()
  const open = () =>
    new page.WebSocket('wss://backend.wplace.live/territory/ws') as unknown as FakeWebSocket
  const old = open()
  const territory = open()
  territory.readyState = FakeWebSocket.OPEN
  document.body.insertAdjacentHTML(
    'beforeend',
    '<div><button>Cancel</button><button class="btn btn-primary">Paint (0:04)</button></div>',
  )
  document.querySelector('.btn-primary')?.addEventListener('click', () => {
    territory.send(JSON.stringify({ t: 'paint', pixels: [[1, 2]], id: 1 }))
  })
  const { submitWorldPaintDraft } = await import('../src/wplace-paint.js')

  const slot = timing.timedPress(submitWorldPaintDraft)
  old.dispatchEvent(new Event('close'))
  await vi.advanceTimersByTimeAsync(120)
  territory.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({ t: 'ack', id: 1, result: { painted: 1, refused: 0 } }),
    }),
  )
  await expect(slot).resolves.toMatchObject({ sendToResponseMs: 120, status: 200 })
})

it('sends nothing once the round trips it held went stale while no session could hear them', async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const { roundTrip } = await observeWplace()
  await roundTrip(100)
  // The session drops before the first report, and is back only once that round trip is stale.
  socket.close()
  await vi.advanceTimersByTimeAsync(11 * 60_000)
  const back = FakeWebSocket.instances.at(-1)
  if (back === undefined || back === socket) throw new Error('Expected a reconnect')
  back.open(true)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect([...reports(socket), ...reports(back)]).toEqual([])
})

it("tells a lobby's server its round trip once per session, before the next report is due", async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const { timing, roundTrip } = await observeWplace()
  const { captureViews } = await import('../src/presence-client.js')
  const tell = async () => {
    for (const view of captureViews()) timing.tellLatency(view)
    await vi.advanceTimersByTimeAsync(0)
  }
  // Nothing measured yet, so nothing to tell.
  await tell()
  expect(reports(socket)).toEqual([])
  await roundTrip(100)
  await tell()
  await tell()
  const told = { type: 'latency-report', wplaceRttMs: 100, rttSamples: 1, paints: [] }
  expect(reports(socket)).toEqual([told])
  // A new session after a reconnect has its own allowance on the server, and is told at once.
  socket.close()
  await vi.advanceTimersByTimeAsync(30_000)
  const back = FakeWebSocket.instances.at(-1)
  if (back === undefined || back === socket) throw new Error('Expected a reconnect')
  back.open(true, 'c'.repeat(16))
  await tell()
  expect(reports(back)).toEqual([told])
})

it('tells a lobby again once the round trip its server holds has expired', async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const { timing, roundTrip } = await observeWplace()
  const { captureViews } = await import('../src/presence-client.js')
  const tell = async () => {
    for (const view of captureViews()) timing.tellLatency(view)
    await vi.advanceTimersByTimeAsync(0)
  }
  const told = (ms: number) => ({
    type: 'latency-report',
    wplaceRttMs: ms,
    rttSamples: 1,
    paints: [],
  })
  await roundTrip(100)
  await tell()
  // Seven minutes with nothing measured: nothing new goes, and the server lets the value expire.
  await vi.advanceTimersByTimeAsync(7 * 60_000)
  expect(reports(socket)).toEqual([told(100)])
  // Joining a lobby now brings the new round trip, rather than leaving the painter unmeasured.
  await roundTrip(800)
  await tell()
  expect(reports(socket)).toEqual([told(100), told(800)])
})

/**
 * Press Paint on the world draft, whose request Wplace sends 30 ms later and answers 150 ms after
 * that; resolves to the click's timing.
 */
const paintOnce = async (
  timing: Awaited<ReturnType<typeof observeWplace>>['timing'],
  answer: Awaited<ReturnType<typeof observeWplace>>['answer'],
) => {
  if (document.querySelector('.btn-primary') === null) {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div><button>Cancel</button><button class="btn btn-primary">Paint (0:04)</button></div>',
    )
    document.querySelector('.btn-primary')?.addEventListener('click', () => {
      setTimeout(() => void window.fetch(`${BACKEND}/paint`, { method: 'POST' }), 30)
    })
  }
  const { submitWorldPaintDraft } = await import('../src/wplace-paint.js')
  const slot = timing.timedPress(submitWorldPaintDraft)
  await vi.advanceTimersByTimeAsync(30 + 150)
  await answer(200)
  return slot
}

it('holds a first paint told just after joining until the server takes another report', async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const { timing, answer, roundTrip } = await observeWplace()
  const { captureViews } = await import('../src/presence-client.js')
  await roundTrip(100)
  for (const view of captureViews()) timing.tellLatency(view)
  await vi.advanceTimersByTimeAsync(0)
  expect(reports(socket)).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(10_000)
  const painted = await paintOnce(timing, answer)
  // The server ignores a second report within the minute, so the paint waits it out.
  expect(reports(socket)).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(2 * LATENCY_REPORT_GAP_MS)
  expect(reports(socket)).toHaveLength(2)
  expect(reports(socket)[1]?.paints).toEqual([painted])
})

it('paces reports from when each leaves the socket, so one held in the outbox costs no paint', async () => {
  const { socket, dispose } = await connectPresence({ capture: 1, scope: 'report', canWrite: true })
  teardown.push(dispose)
  const { timing, answer, roundTrip } = await observeWplace()
  const { captureViews, sendCapture } = await import('../src/presence-client.js')
  // When each report actually leaves the socket, as the server counts the minute between them.
  const leftAt: number[] = []
  const send = socket.send.bind(socket)
  socket.send = (data: string) => {
    send(data)
    if (JSON.parse(data).type === 'latency-report') leftAt.push(Date.now())
  }
  await roundTrip(100)
  // A burst of lobby messages spends the socket's budget for this second, so the report waits.
  for (const view of captureViews())
    for (let message = 0; message < MAX_PRESENCE_MESSAGES_PER_SECOND; message++)
      sendCapture(view.server, { type: 'capture-leave' })
  for (const view of captureViews()) timing.tellLatency(view)
  await vi.advanceTimersByTimeAsync(0)
  expect(leftAt).toEqual([])
  await vi.advanceTimersByTimeAsync(2_000)
  expect(leftAt).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(10_000)
  const painted = await paintOnce(timing, answer)
  await vi.advanceTimersByTimeAsync(2 * LATENCY_REPORT_GAP_MS)
  expect(reports(socket)[1]?.paints).toEqual([painted])
  const [first = 0, second = 0] = leftAt
  expect(second - first).toBeGreaterThanOrEqual(LATENCY_REPORT_GAP_MS)
})
