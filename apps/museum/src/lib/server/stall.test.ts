import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { timelapse } from './archive.ts'
import { oneAtATime } from './card.ts'

vi.mock('./card/card.wasm', () => ({ default: undefined }))

/** A fetch whose request was cancelled when its client hung up: it never settles. */
const never = () => new Promise<never>(() => {})

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a request cancelled mid-render', () => {
  it("doesn't hold up the next card past the wait", async () => {
    oneAtATime(never)
    const next = oneAtATime(async () => 'drawn')
    let drawn: string | undefined
    next.then((card) => (drawn = card))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(drawn).toBeUndefined()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(drawn).toBe('drawn')
    expect(await oneAtATime(async () => 'after')).toBe('after')
  })

  it('still draws one card at a time when slow cards queue together', async () => {
    let [running, most, finished] = [0, 0, 0]
    const slowCard = async () => {
      most = Math.max(most, ++running)
      await new Promise((done) => setTimeout(done, 15_000))
      running--
      finished++
    }
    const cards = Promise.all([oneAtATime(slowCard), oneAtATime(slowCard), oneAtATime(slowCard)])
    await vi.advanceTimersByTimeAsync(45_000)
    await cards
    expect(finished).toBe(3)
    expect(most).toBe(1)
  })

  it('leaves a card that keeps renewing the slot to finish', async () => {
    const order: string[] = []
    const long = oneAtATime(async (renew) => {
      for (let round = 0; round < 3; round++) {
        await new Promise((done) => setTimeout(done, 20_000))
        renew()
      }
      order.push('long')
    })
    const next = oneAtATime(async () => order.push('next'))
    await vi.advanceTimersByTimeAsync(60_000)
    await Promise.all([long, next])
    expect(order).toEqual(['long', 'next'])
  })

  it("doesn't keep a manifest fetch that never settles for the next request", async () => {
    const manifest = { start_ms: 1, end_ms: 2 }
    const fetch = vi
      .fn()
      .mockImplementationOnce(never)
      .mockResolvedValue(new Response(JSON.stringify(manifest)))
    vi.stubGlobal('fetch', fetch)
    const first = timelapse('https://cdn.test/stall')
    const failed = expect(first).rejects.toThrow('took over')
    await vi.advanceTimersByTimeAsync(10_000)
    await failed
    await expect(timelapse('https://cdn.test/stall')).resolves.toMatchObject({ start: 1, end: 2 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
