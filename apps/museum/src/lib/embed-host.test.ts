// @vitest-environment happy-dom
import { museumEnvelope } from '@caelestis/shared/museum-embed'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectHost } from './embed-host.ts'

const HOST = 'https://caelest.is'
const STATE = {
  time: 5,
  playing: true,
  scrubbing: false,
  speed: 1000,
  span: [0, 10] as [number, number],
  range: [0, 20] as [number, number],
  view: { lat: 1, lng: 2, zoom: 3 },
}

describe("the embed's connection to its host page", () => {
  /** What the page framing the embed was sent, and to which origin. */
  let sent: { type: string; code?: string; origin: string }[]
  let heard: unknown[]
  let host: ReturnType<typeof connectHost>
  const parent = {
    postMessage: ({ type, code }: { type: string; code?: string }, origin: string) =>
      sent.push({ type, origin, ...(code && { code }) }),
  } as unknown as Window

  const say = (message: object, { origin = HOST, source = parent, raw = false } = {}) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data: raw ? message : { ...museumEnvelope({ type: 'hello' }), ...message },
        origin,
        source,
      }),
    )

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent)
    sent = []
    heard = []
    host = connectHost(
      () => {},
      (message) => heard.push(message),
      () => STATE,
    )
  })
  afterEach(() => {
    host.disconnect()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('says nothing to a page that never greets it', () => {
    host.ready()
    host.report()
    host.fail('player', 'It stopped.')
    vi.runAllTimers()
    expect(sent).toEqual([])
  })

  it('answers the origin that greeted it, once the map shows', () => {
    say({ type: 'hello' })
    expect(sent).toEqual([])
    host.ready()
    vi.runAllTimers()
    expect(sent).toEqual([
      { type: 'ready', origin: HOST },
      { type: 'state', origin: HOST },
    ])
    say({ type: 'pause' })
    expect(heard).toEqual([{ type: 'pause' }])
  })

  it('tells a page that greets it late why the player stopped', () => {
    host.fail('player', 'No graphics.')
    expect(sent).toEqual([])
    say({ type: 'hello' })
    expect(sent).toEqual([{ type: 'error', code: 'player', origin: HOST }])
  })

  it.each([
    ['another window', { source: {} as Window }],
    ['another origin than the one that greeted it', { origin: 'https://example.com' }],
    ['a page without an origin', { origin: 'null' }],
  ])('ignores %s', (_, from) => {
    host.ready()
    say({ type: 'hello' })
    vi.runAllTimers()
    sent = []
    say({ type: 'hello' }, from)
    say({ type: 'pause' }, from)
    vi.runAllTimers()
    expect([heard, sent]).toEqual([[], []])
  })

  it('ignores commands from a page that never greeted it', () => {
    host.ready()
    say({ type: 'pause' })
    expect(heard).toEqual([])
  })

  it("ignores other libraries' messages and says why it refuses a wrong one", () => {
    host.ready()
    say({ type: 'hello' })
    vi.runAllTimers()
    sent = []
    say({ type: 'pause' }, { raw: true })
    expect(sent).toEqual([])
    say({ type: 'seek', time: 'soon' })
    say({ type: 'pause', version: 2 })
    expect(sent.map(({ code }) => code)).toEqual(['message', 'version'])
    expect(heard).toEqual([])
  })

  it('reports a burst of changes at most about 30 times a second', () => {
    host.ready()
    say({ type: 'hello' })
    for (let ms = 0; ms < 1000; ms += 5) {
      host.report()
      vi.advanceTimersByTime(5)
    }
    const states = sent.filter(({ type }) => type === 'state').length
    expect(states).toBeGreaterThan(20)
    expect(states).toBeLessThanOrEqual(31)
  })
})
