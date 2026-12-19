import type { Seconds } from '@caelestis/shared'
import { type DecayEdge, foldCutoff, targetWindowStart } from '../decay.js'

/** One folded bucket of the decay ladder. */
export interface TelemetryBucket {
  readonly templateId: string
  /** A `LADDER_RESOLUTIONS` width in seconds. */
  readonly resolution: number
  /** Unix seconds, floored to `resolution`. */
  readonly bucketStart: Seconds
  readonly placed: number
  readonly correct: number
  readonly repairs: number
}

/** An additive share of the template's credit in this window. */
export interface PainterTelemetryBucket extends TelemetryBucket {
  readonly wplaceUserId: number
}

/** Bucket widths the telemetry ladder folds to. */
export const LADDER_RESOLUTIONS: readonly number[] = [60, 300, 900, 3_600, 21_600]

/** Delta buckets compact only after the complete target window has aged past this boundary. */
export const TELEMETRY_DECAY_EDGES: readonly DecayEdge[] = [
  { source: 60, target: 300, retainSeconds: 6 * 3_600 },
  { source: 300, target: 900, retainSeconds: 24 * 3_600 },
  { source: 900, target: 3_600, retainSeconds: 7 * 86_400 },
  { source: 3_600, target: 21_600, retainSeconds: 30 * 86_400 },
]

/**
 * The order every bucket read returns.
 *
 * Compared with `<`/`>` rather than `localeCompare`, which matches SQLite's BINARY collation and is
 * total. `localeCompare` treats default-ignorable codepoints as equal — `'a­b'` ties with `'ab'` —
 * and a tie would fall back to whatever order the rows arrived in.
 */
export const compareBuckets = (left: TelemetryBucket, right: TelemetryBucket): number => {
  if (left.templateId < right.templateId) return -1
  if (left.templateId > right.templateId) return 1
  return left.bucketStart - right.bucketStart
}

/** `compareBuckets` with the painter id between template and time, matching the primary key. */
export const comparePainterBuckets = (
  left: PainterTelemetryBucket,
  right: PainterTelemetryBucket,
): number => {
  if (left.templateId < right.templateId) return -1
  if (left.templateId > right.templateId) return 1
  return left.wplaceUserId - right.wplaceUserId || left.bucketStart - right.bucketStart
}

/** Assign late reports directly to the tier their window has reached. */
export const painterBucketResolution = (occurredAt: Seconds, now: Seconds): number => {
  let resolution = LADDER_RESOLUTIONS[0] ?? 60
  for (const edge of TELEMETRY_DECAY_EDGES) {
    if (edge.source !== resolution) break
    if (targetWindowStart(occurredAt, edge) + edge.target > foldCutoff(edge, now)) break
    resolution = edge.target
  }
  return resolution
}
