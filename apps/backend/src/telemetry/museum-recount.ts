import type { Seconds } from '@caelestis/shared'
import { UnreadableTileError } from '../backfill/port.js'
import type { CanvasRecord } from '../museum/archive.js'
import type { BlobStore } from '../ports/index.js'
import { BoundedCache } from '../runtime/bounded-cache.js'
import { type ClassificationTarget, classifyChunk, readTargetChunk } from './classification.js'
import type { TileMeasurement } from './tiles/store.js'

/** A canvas image the server doesn't have, when it was seen, and the artwork to count it against. */
export interface MissingFrame {
  readonly target: ClassificationTarget
  readonly hash: string
  /** The image was seen at some moment from `from` through `by`. */
  readonly seen: readonly { readonly from: Seconds; readonly by: Seconds }[]
}

type Counts = Omit<TileMeasurement, 'hash'>

/**
 * What one progress read may spend on the archive, as a reader waits for it. Later reads carry on:
 * the counts found are kept, and the dashboard reads again every few minutes.
 */
const RECOUNT_MILLISECONDS = 4_000
/** A Worker's clock stands still between requests to the archive, so cached reads need a count. */
const MAX_TILES = 200

/** Frames no later read can settle: the archive's counts differ, or a tile or artwork can't be read. */
const unsettled = new WeakMap<CanvasRecord, BoundedCache<true>>()
/**
 * When the read using an archive will be over. One at a time keeps a dashboard's reads from each
 * decoding the same index at once; a time rather than a flag, as a cancelled request never ends.
 */
const busyUntil = new WeakMap<CanvasRecord, number>()

const countsAgree = (a: Counts, b: Counts): boolean =>
  a.correct === b.correct && a.wrong === b.wrong && a.blank === b.blank

/**
 * Count frames from the museum's archive, as many as fit in one read. A frame without an entry in
 * the result is still unknown: the archive doesn't cover its time, didn't see the tile, disagrees
 * with itself around that time, or couldn't be reached.
 */
export const recountFromMuseum = async (
  museum: CanvasRecord,
  blobs: BlobStore,
  frames: readonly MissingFrame[],
): Promise<ReadonlyMap<MissingFrame, Counts>> => {
  const counted = new Map<MissingFrame, Counts>()
  if (frames.length === 0 || (busyUntil.get(museum) ?? 0) > Date.now()) return counted
  busyUntil.set(museum, Date.now() + RECOUNT_MILLISECONDS)
  const known = unsettled.get(museum) ?? new BoundedCache<true>({ maxEntries: 10_000 })
  unsettled.set(museum, known)
  const signal = AbortSignal.timeout(RECOUNT_MILLISECONDS)
  // One tile's frames in a row, oldest first, share its download.
  const ordered = [...frames].sort(
    (a, b) =>
      a.target.tileX - b.target.tileX ||
      a.target.tileY - b.target.tileY ||
      (a.seen[0]?.from ?? 0) - (b.seen[0]?.from ?? 0),
  )
  let tiles = 0
  try {
    for (const frame of ordered) {
      const { target, hash, seen } = frame
      const key = `${target.versionId}:${target.tileX}:${target.tileY}:${hash}`
      if (known.get(key)) continue
      for (const { from, by } of seen) {
        if (signal.aborted || tiles >= MAX_TILES) return counted
        const views = await museum
          .around(from, by, { x: target.tileX, y: target.tileY }, signal)
          .catch((error: unknown) => {
            if (!(error instanceof UnreadableTileError)) throw error
            console.error('Wplace Museum tile is unreadable', error)
            known.set(key, true)
            return []
          })
        if (views.length === 0) continue
        tiles += views.length
        const chunk = await readTargetChunk({ blobs }, target)
        if (chunk === null) {
          known.set(key, true)
          break
        }
        const [first, ...others] = views.map((pixels): Counts => {
          const { correct, wrong, blank } = classifyChunk(chunk.indices, pixels, chunk.rect)
          return { correct, wrong, blank }
        })
        if (first !== undefined && others.every((other) => countsAgree(first, other))) {
          counted.set(frame, first)
          break
        }
        known.set(key, true)
      }
    }
  } catch (error) {
    // Progress still answers without the archive, and a later read tries again.
    if (!signal.aborted) console.error('Wplace Museum could not recount progress', error)
  } finally {
    busyUntil.delete(museum)
  }
  return counted
}
