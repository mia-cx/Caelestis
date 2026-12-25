import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pacedFrames } from './pace.ts'

/** A 60 Hz screen's refresh, in milliseconds. */
const REFRESH = 1000 / 60

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Draws without pause for `ms` on a screen refreshed every `refresh` milliseconds, each frame taking the graphics chip as long as `takes` says.
 * When each started and finished. */
async function drawFor(ms: number, takes: (frame: number) => number, refresh = REFRESH) {
  const frames: { start: number; end: number }[] = []
  const began = performance.now()
  const native = {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const into = (performance.now() - began) % refresh
      return Number(setTimeout(() => callback(performance.now()), refresh - into))
    },
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const drawing = {
    drew: () => true,
    mark: () => {
      const end = frames.at(-1)?.end ?? 0
      return () => performance.now() >= end
    },
  }
  const { requestAnimationFrame } = pacedFrames(native, [drawing])
  requestAnimationFrame(function draw() {
    const start = performance.now()
    // One piece of work after another.
    frames.push({ start, end: Math.max(start, frames.at(-1)?.end ?? 0) + takes(frames.length) })
    requestAnimationFrame(draw)
  })
  await vi.advanceTimersByTimeAsync(ms)
  return frames
}

it('draws at every refresh while frames are quick', async () => {
  expect((await drawFor(1000, () => 5)).length).toBeGreaterThanOrEqual(58)
})

it('takes a frame that finishes just after the next refresh for quick', async () => {
  // On a 144 Hz screen, frames that overlap the next one's script.
  const frames = await drawFor(1000, () => 12, 1000 / 144)
  expect(frames.length).toBeGreaterThanOrEqual(75)
})

it('keeps drawing at every refresh after a lone slow frame', async () => {
  const frames = await drawFor(1000, (frame) => (frame === 10 ? 60 : 5))
  expect(frames.length).toBeGreaterThanOrEqual(54)
})

it('starts no frame before the last has finished once they are slow, and rests half the time', async () => {
  const frames = await drawFor(4000, () => 100)
  // The first few tell it that frames are slow.
  const paced = frames.slice(3)
  for (const [i, { start }] of paced.entries()) {
    if (i) expect(start).toBeGreaterThanOrEqual(paced[i - 1]?.end ?? 0)
  }
  const span = 4000 - (paced[0]?.start ?? 0)
  expect(paced.length * 100).toBeLessThanOrEqual(span / 2 + 100)
  expect(paced.length * 100).toBeGreaterThan(span / 3)
})

it('drops a callback cancelled before its frame', async () => {
  const drawn = vi.fn()
  const native = {
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      Number(setTimeout(() => callback(0), REFRESH)),
    cancelAnimationFrame: () => {},
  }
  const frames = pacedFrames(native, [])
  frames.cancelAnimationFrame(frames.requestAnimationFrame(drawn))
  await vi.advanceTimersByTimeAsync(100)
  expect(drawn).not.toHaveBeenCalled()
})
