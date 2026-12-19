import { type HistoryBucket, HOUR_SECONDS, type Seconds } from '@caelestis/shared'

/** Keep the same overlap with older servers that flush a minute after a 30-second grace period. */
const REFRESH_SECONDS = HOUR_SECONDS + 90

/** The selected grid can include finer buckets at progress window boundaries. */
interface HistoryRead<Bucket extends HistoryBucket = HistoryBucket> {
  readonly resolution?: number
  readonly coverageStart?: Seconds
  readonly buckets: readonly Bucket[]
}

/** One history read kept current as its end advances. */
export interface HeldHistory<Read extends HistoryRead> {
  /** What was read: a new key needs a full read. */
  readonly key: string
  readonly to: number
  readonly read: Read
}

/**
 * Bring a held history up to `to`, reading only what changed.
 *
 * A new key, or nothing held yet, reads `[from, to)` in full. Otherwise only the buckets that can
 * normally still change are read again. Keep the finer buckets until the chart has filtered
 * each template's progress window. A tail the server no longer covers
 * from its start, such as a finished scope held open past a tier's retention, reads in full instead.
 *
 * `read(start, maxResolution)` reads `[start, to)`; `maxResolution` is unset for a full read.
 */
export const refreshHistory = async <Read extends HistoryRead>(
  held: HeldHistory<Read> | null,
  key: string,
  from: number,
  to: number,
  read: (start: number, maxResolution: number | undefined) => Promise<Read>,
): Promise<HeldHistory<Read>> => {
  const resolution =
    held?.key === key ? (held.read.resolution ?? held.read.buckets[0]?.resolution) : undefined
  if (held === null || resolution === undefined)
    return { key, to, read: await read(from, undefined) }

  // Refresh recent reports on each tick. The hourly full read and each version change
  // also pick up older late reports and rescored pixels.
  const tailStart = Math.max(
    from,
    Math.floor((held.to - REFRESH_SECONDS) / resolution) * resolution,
  )
  const tail = await read(tailStart, resolution)
  // The finer tiers have aged past the tail, so the tail would drop buckets the held read has.
  if ((tail.coverageStart ?? tailStart) > tailStart)
    return { key, to, read: await read(from, undefined) }
  const kept = held.read.buckets.filter((bucket) => bucket.bucketStart < tailStart)
  return { key, to, read: { ...held.read, buckets: [...kept, ...tail.buckets] } }
}
