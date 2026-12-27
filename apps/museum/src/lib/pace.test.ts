import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pacedFrames } from './pace.ts'

/** A 60 Hz screen's refresh, in milliseconds. */
const REFRESH = 1000 / 60

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Draws without pause for `ms` on a screen refreshed every `refresh` milliseconds, each frame
 * taking the graphics chip as long as `takes` says, and reported finished `late` milliseconds
 * after it was. When each started and finished. */
async function drawFor(
  ms: number,
  takes: (frame: number) => number,
  refresh = REFRESH,
  late: (frame: number) => number = () => 0,
) {
  const frames: { start: number; end: number }[] = []
  const began = performance.now()
  let told = 0
  const native = {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const into = performance.now() - began
      // Timers run on whole milliseconds, so up to one early: that is still this refresh.
      const next = (Math.floor((into + 1) / refresh) + 1) * refresh
      return Number(setTimeout(() => callback(performance.now()), next - into))
    },
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const drawing = {
    drew: () => true,
    mark: () => {
      // Reports come in the order of the work.
      told = Math.max(told, (frames.at(-1)?.end ?? 0) + late(frames.length - 1))
      const at = told
      return () => performance.now() >= at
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

/** The longest from one frame's start to the next's, in milliseconds. */
const longestGap = (frames: { start: number }[]) =>
  Math.max(...frames.slice(1).map(({ start }, i) => start - (frames[i]?.start ?? 0)))

it('draws at every refresh while frames are quick', async () => {
  expect((await drawFor(1000, () => 5)).length).toBeGreaterThanOrEqual(58)
})

it('takes a frame that finishes just after the next refresh for quick', async () => {
  // On a 144 Hz screen, frames that overlap the next one's script.
  const frames = await drawFor(1000, () => 12, 1000 / 144)
  expect(frames.length).toBeGreaterThanOrEqual(75)
})

/** A 144 Hz screen's refresh, in milliseconds. */
const FAST = 1000 / 144

it.each([
  ['one', () => FAST],
  ['two', () => 2 * FAST],
  ['three', () => 3 * FAST],
  ['one to three', (frame: number) => (1 + ((frame * 7919) % 3)) * FAST],
])('skips no refresh at 144 Hz when told %s refreshes late', async (_, late) => {
  const frames = await drawFor(5000, (frame) => 1 + (frame % 2), FAST, late)
  expect(longestGap(frames)).toBeLessThan(1.5 * FAST)
})

it('takes late reports for no slow frames after a slow spell either', async () => {
  // Opening the map: ten long frames, then quick ones again.
  const takes = (frame: number) => (frame < 10 ? 60 : 2)
  const frames = await drawFor(5000, takes, FAST, () => 3 * FAST)
  const recovered = (frames[10]?.start ?? 0) + 500
  expect(longestGap(frames.filter(({ start }) => start > recovered))).toBeLessThan(1.5 * FAST)
})

it.each([
  ['144 Hz', FAST, 25],
  ['144 Hz', FAST, 100],
  ['60 Hz', REFRESH, 25],
  ['29 Hz', 34, 32],
])('still rests at %s when told late of an overloaded chip', async (_, refresh, work) => {
  // Quick at first, so as many frames as may be are under way when it turns slow.
  const frames = await drawFor(
    10_000,
    (frame) => (frame < 50 ? 2 : work),
    refresh,
    () => 15,
  )
  const slow = frames.slice(50)
  const queued = slow.map(
    ({ start }) => slow.filter((f) => f.start < start && f.end > start).length,
  )
  expect(Math.max(...queued)).toBeLessThanOrEqual(4)
  const span = 10_000 - (slow[0]?.start ?? 0)
  expect(slow.length * work).toBeLessThanOrEqual(span * 0.65)
})

it('skips no refresh at 30 Hz for a frame the chip has rested from by then', async () => {
  const frames = await drawFor(2000, () => 20, 1000 / 30)
  expect(longestGap(frames)).toBeLessThan(1.5 * (1000 / 30))
})

it('skips no refresh at 60 Hz when told a refresh late', async () => {
  const frames = await drawFor(
    2000,
    () => 2,
    REFRESH,
    () => 17,
  )
  expect(longestGap(frames)).toBeLessThan(1.5 * REFRESH)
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

it('waits no longer than a frame takes and 150 ms, and recovers at once', async () => {
  // Seconds of a machine busy with other programs: frames of 20 to 1,500 ms, in no order.
  const spell = Array.from({ length: 30 }, (_, i) => 20 + ((i * 7919) % 1480))
  const frames = await drawFor(60_000, (frame) => spell[frame] ?? 5)
  const REST_MS = 150
  for (const [i, { start, end }] of frames.entries()) {
    const next = frames[i + 1]
    // The refresh it lands on, and the timers' own steps.
    if (next) expect(next.start - Math.max(start, end)).toBeLessThanOrEqual(REST_MS + 3 * REFRESH)
  }
  // The first quick frame is already known to be quick at the next refresh.
  const after = frames.slice(spell.length + 1, spell.length + 60)
  const gaps = after.slice(1).map(({ start }, i) => start - (after[i]?.start ?? 0))
  expect(Math.max(...gaps)).toBeLessThanOrEqual(REFRESH + 1)
})

it('draws on when a frame is never told finished, or a drawing breaks', async () => {
  const native = {
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      Number(setTimeout(() => callback(performance.now()), REFRESH)),
    cancelAnimationFrame: () => {},
  }
  vi.stubGlobal('reportError', vi.fn())
  const broken = () => {
    throw new Error('crashed')
  }
  const drawn = async (mark: () => () => boolean) => {
    const { requestAnimationFrame } = pacedFrames(native, [{ drew: () => true, mark }])
    let frames = 0
    requestAnimationFrame(function draw() {
      frames++
      requestAnimationFrame(draw)
    })
    await vi.advanceTimersByTimeAsync(30_000)
    return frames
  }
  // It gives up on each after two seconds.
  expect(await drawn(() => () => false)).toBeGreaterThanOrEqual(12)
  expect(await drawn(broken)).toBeGreaterThan(1000)
  expect(await drawn(() => broken)).toBeGreaterThan(1000)
  vi.unstubAllGlobals()
})

it('rests on a screen too slow to tell by its refreshes', async () => {
  // Each refresh finds 32 ms of work just finished.
  const frames = await drawFor(4000, () => 32, 34)
  const busy = frames.length * 32
  expect(busy).toBeLessThanOrEqual(4000 * 0.55)
})

it.each([FAST, REFRESH, 34])(
  'rests though frames look quick now and then, every %d ms',
  async (refresh) => {
    // As much of the last five of ten seconds as the chip worked.
    const busy = async (...load: [(frame: number) => number, ((frame: number) => number)?]) => {
      const from = performance.now() + 5000
      const frames = (await drawFor(10_000, load[0], refresh, load[1])).filter(
        ({ end }) => end > from,
      )
      const work = frames.map(
        ({ start, end }, i) => end - Math.max(start, frames[i - 1]?.end ?? from),
      )
      return work.reduce((sum, ms) => sum + ms) / 5000
    }
    const longEveryOther = (frame: number) => (frame % 2 ? 10 : 60)
    expect(await busy(longEveryOther)).toBeLessThanOrEqual(0.7)
    const lateEveryOther = (frame: number) => (frame % 2 ? 0 : 17)
    expect(await busy(() => 32, lateEveryOther)).toBeLessThanOrEqual(0.7)
  },
)

it('rests though short frames finish unseen behind long ones', async () => {
  const takes = (frame: number) => [40, 25, 1][frame % 3] ?? 0
  const frames = await drawFor(10_000, takes)
  const busy = frames.reduce((sum, _, i) => sum + takes(i + 1), 0)
  expect(busy).toBeLessThanOrEqual(10_000 * 0.75)
})

it('never rests for its own script, as while the map is dragged', async () => {
  // The clock runs on while a script keeps the page busy, but none of its timers do.
  const SCRIPT = 20
  let scripts = 0
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + scripts)
  const takes = () => {
    scripts += SCRIPT
    return SCRIPT + 1
  }
  const frames = await drawFor(2000, takes, FAST, () => 8)
  vi.restoreAllMocks()
  // The script, and the wait for the next refresh.
  expect(longestGap(frames)).toBeLessThanOrEqual(SCRIPT + 1.5 * FAST)
})

it('draws at every refresh again after a slow spell, though told late at 60 Hz', async () => {
  const takes = (frame: number) => (frame < 12 ? 50 : 2)
  const frames = await drawFor(5000, takes, REFRESH, () => 29)
  const recovered = (frames[12]?.start ?? 0) + 1000
  expect(longestGap(frames.filter(({ start }) => start > recovered))).toBeLessThan(1.5 * REFRESH)
})

it('skips a callback that another in the same refresh cancels', async () => {
  const native = {
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      Number(setTimeout(() => callback(performance.now()), REFRESH)),
    cancelAnimationFrame: () => {},
  }
  const { requestAnimationFrame, cancelAnimationFrame } = pacedFrames(native, [])
  // As MapLibre does when the player moves its camera: it draws at once, and cancels the
  // redraw it had asked for.
  const redraw = vi.fn()
  let pending = 0
  requestAnimationFrame(() => cancelAnimationFrame(pending))
  pending = requestAnimationFrame(redraw)
  const later = vi.fn()
  requestAnimationFrame(() => requestAnimationFrame(later))
  await vi.advanceTimersByTimeAsync(REFRESH + 1)
  expect(redraw).not.toHaveBeenCalled()
  expect(later).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(REFRESH + 1)
  expect(later).toHaveBeenCalledOnce()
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
