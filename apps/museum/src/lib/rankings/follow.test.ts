import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFollower, type Shown } from './follow.ts'

/** A board recorded every 100 ms: at `t` it is the one from the last multiple of 100. */
type Board = { at: number; of: string }

/** A follower whose questions are answered by hand. */
function setup() {
  const asked: {
    of: string
    t: number
    signal: AbortSignal
    answer: () => void
    none: () => void
    fail: () => void
  }[] = []
  const log: Shown<Board>[] = []
  const follower = createFollower<Board>(
    (shown) => log.push(shown),
    ({ at }) => at,
  )
  const want = (of: string, t: number) =>
    follower.want({
      subject: of,
      t,
      ask: (t, signal) =>
        new Promise((resolve, reject) =>
          asked.push({
            of,
            t,
            signal,
            answer: () => resolve({ at: Math.floor(t / 100) * 100, of }),
            none: () => resolve(undefined),
            fail: () => reject(new Error('503')),
          }),
        ),
    })
  /** What is on screen: a board's subject and time, or the state. */
  const screen = () => {
    const shown = log.at(-1)
    if (shown?.state !== 'ready') return shown?.state
    return shown.answer ? `${shown.answer.of} ${shown.answer.at}` : 'nothing'
  }
  return { asked, follower, want, screen }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('following the moment on screen', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('asks far less than every frame while the timeline moves, and ends on the last moment', async () => {
    const { asked, want, screen } = setup()
    for (let frame = 0; frame < 120; frame++) {
      want('players', 1_000 + frame * 16)
      asked.at(-1)?.answer()
      await vi.advanceTimersByTimeAsync(16)
    }
    expect(asked.length).toBeLessThan(16)
    await vi.advanceTimersByTimeAsync(200)
    asked.at(-1)?.answer()
    await settle()
    expect(asked.at(-1)?.t).toBe(1_000 + 119 * 16)
    expect(screen()).toBe('players 2900')
  })

  it('never shows an answer to another board, however late it comes', async () => {
    const { asked, want, screen } = setup()
    want('players', 1_000)
    want('alliances', 1_000)
    expect(asked[0].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    asked[1].answer()
    await settle()
    asked[0].answer()
    await settle()
    expect(screen()).toBe('alliances 1000')
  })

  it('never shows what was recorded after the moment on screen', async () => {
    const { asked, want, screen } = setup()
    want('players', 5_000)
    await settle()
    want('players', 1_000)
    asked[0].answer()
    await settle()
    expect(screen()).toBe('loading')
    await vi.advanceTimersByTimeAsync(200)
    asked[1].answer()
    await settle()
    expect(screen()).toBe('players 1000')
  })

  it('drops an answer at once when the moment moves back before it, and asks again at once', async () => {
    const { asked, want, screen } = setup()
    want('players', 5_050)
    asked[0].answer()
    await settle()
    want('players', 5_010)
    expect(screen()).toBe('players 5000')
    want('players', 4_990)
    expect(screen()).toBe('loading')
    asked.at(-1)?.answer()
    await settle()
    expect(screen()).toBe('players 4900')
  })

  it('swaps a quick answer without a blank, and lets go of the old one when the next is slow', async () => {
    const { asked, want, screen } = setup()
    want('players', 1_000)
    asked[0].answer()
    await vi.advanceTimersByTimeAsync(300)
    want('players', 9_000)
    await vi.advanceTimersByTimeAsync(400)
    expect(screen()).toBe('players 1000')
    await vi.advanceTimersByTimeAsync(200)
    expect(screen()).toBe('loading')
    asked[1].answer()
    await settle()
    expect(screen()).toBe('players 9000')
  })

  it('tells nothing recorded from a failure, and asks again on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { asked, follower, want, screen } = setup()
    want('players', 1_000)
    asked[0].fail()
    await settle()
    expect(screen()).toBe('failed')
    follower.retry()
    asked[1].none()
    await settle()
    expect(screen()).toBe('nothing')
  })
})
