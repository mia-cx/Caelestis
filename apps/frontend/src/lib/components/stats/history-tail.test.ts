import { bucketInProgressWindow, type HistoryBucket, seconds } from '@caelestis/shared'
import { brushSeries, cumulativePlacements } from '@caelestis/ui/progress-history'
import { expect, it, vi } from 'vitest'
import { refreshHistory } from './history-tail'

const bucket = (
  templateId: string,
  resolution: number,
  bucketStart: number,
  placed: number,
): HistoryBucket => ({
  templateId,
  resolution,
  bucketStart: seconds(bucketStart),
  placed,
  correct: placed,
  repairs: 0,
})

it('counts refreshed detail on the chart grid only after filtering the progress window', async () => {
  const full = vi.fn().mockResolvedValue({
    buckets: [
      bucket('a', 900, 0, 5),
      bucket('a', 900, 5_400, 2),
      bucket('a', 900, 6_300, 1),
      bucket('b', 900, 6_300, 1),
    ],
  })
  const held = await refreshHistory(null, 'scope', 0, 7_200, full)

  // Read again at 300 s from an hour and a half back: a late flush landed in the 5400 bucket, the
  // open 6300 bucket grew, and a new bucket began.
  const tail = vi.fn().mockResolvedValue({
    resolution: 300,
    buckets: [
      bucket('a', 300, 5_400, 2),
      bucket('a', 300, 5_700, 3),
      bucket('a', 300, 6_300, 1),
      bucket('a', 300, 6_900, 4),
      bucket('b', 300, 6_300, 1),
      bucket('a', 300, 7_200, 7),
    ],
  })
  const next = await refreshHistory(held, 'scope', 0, 9_000, tail)

  expect(tail).toHaveBeenCalledWith(2_700, 900)
  const window = { start: seconds(5_700), end: seconds(7_200) }
  const visible = next.read.buckets.filter((row: HistoryBucket) =>
    bucketInProgressWindow(row, window),
  )
  expect(cumulativePlacements(visible, 900, 5_400, 7_200)).toEqual([
    { t: 5_400, cumPlaced: 3 },
    { t: 6_300, cumPlaced: 9 },
  ])
  expect(cumulativePlacements(next.read.buckets, 900, 0, 9_000).at(-1)?.cumPlaced).toBe(23)
  // The brush counts a bucket starting in the range even when the last capture cuts through it.
  const [brush] = brushSeries([], [], visible, { from: 5_700, to: 5_850, resolution: 900 })
  expect(brush?.at(-1)?.v).toBe(3)
})

it('reads the whole range again when the server no longer covers the tail at a fine enough tier', async () => {
  const held = await refreshHistory(null, 'scope', 0, 7_200, async () => ({
    buckets: [bucket('a', 300, 0, 5), bucket('a', 300, 6_900, 3)],
  }))
  // The 6900 bucket has folded into a coarser tier than the held 300 s grid.
  const read = vi
    .fn()
    .mockResolvedValueOnce({ resolution: 300, coverageStart: seconds(7_200), buckets: [] })
    .mockResolvedValueOnce({ buckets: [bucket('a', 900, 0, 5), bucket('a', 900, 6_300, 3)] })

  const next = await refreshHistory(held, 'scope', 0, 7_200, read)

  expect(read).toHaveBeenLastCalledWith(0, undefined)
  expect(next.read.buckets).toEqual([bucket('a', 900, 0, 5), bucket('a', 900, 6_300, 3)])
})

it('reads the whole range again for a new key', async () => {
  const held = await refreshHistory(null, 'scope', 0, 1_200, async () => ({
    buckets: [bucket('a', 900, 0, 5)],
  }))
  const read = vi.fn().mockResolvedValue({ buckets: [] })

  await refreshHistory(held, 'other scope', 0, 2_000, read)

  expect(read).toHaveBeenCalledWith(0, undefined)
})

it('counts a cell that begins before the first capture in the brush, as the picker does', () => {
  // A 12:04 placement in the 12:00 five-minute cell, with the first capture at 12:03:30.
  const noon = 43_200
  const [brush] = brushSeries([], [], [bucket('a', 300, noon, 1)], {
    from: noon + 210,
    to: noon + 3_600,
    resolution: 300,
  })
  expect(brush?.at(-1)?.v).toBe(1)
})
