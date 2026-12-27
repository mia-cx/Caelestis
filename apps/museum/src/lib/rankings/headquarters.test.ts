import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followHeadquarters } from './headquarters.ts'
import type { Headquarters, Rankings } from './types.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('keeps the headquarters standing while time plays backward, and drops each before it was there', async () => {
  const hq = (alliance: number, since: number): Headquarters => ({
    alliance,
    name: `Alliance ${alliance}`,
    at: [alliance * 100_000, 900_000],
    since,
  })
  const all = [hq(1, 0), hq(2, 50_000)]
  const REPLY_MS = 80
  const unasked = () => Promise.reject(new Error('Not asked for here'))
  const rankings: Rankings = {
    start: { boards: 0, alliances: 0 },
    world: unasked,
    region: unasked,
    alliance: unasked,
    headquarters: async (t) => {
      await new Promise((done) => setTimeout(done, REPLY_MS))
      return all.filter(({ since }) => since <= t)
    },
  }
  let shown: number[] = []
  const follower = followHeadquarters(rankings, (badges) => {
    shown = badges.map((badge) => badge.hq.alliance).sort()
  })
  // Every reply finds the moment moved on.
  for (let frame = 0; frame < 120; frame++) {
    const t = 100_000 - frame * 800
    follower.at(t)
    if (frame * 16 > REPLY_MS + 16) expect(shown).toEqual(t >= 50_000 ? [1, 2] : [1])
    await vi.advanceTimersByTimeAsync(16)
  }
  follower.stop()
})
