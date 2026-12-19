import { type Seconds, seconds } from './time.js'

/**
 * How long the server keeps history at each precision. Clients read these to ask only for what can
 * still change and for the tiers that still exist; the backend implements them.
 */

/** Clock skew allowed when deciding whether to keep a paint for later rescoring. */
export const COUNTER_GRACE_SECONDS: Seconds = seconds(30)

/** One compaction step: `source`-wide buckets older than `retainSeconds` fold into `target`. */
export interface DecayEdge {
  readonly source: number
  readonly target: number
  readonly retainSeconds: number
}

/** How long tile observations stay raw, and how long their hourly folds stay. */
export const RAW_TILE_HISTORY_SECONDS = 86_400
export const HOURLY_TILE_HISTORY_SECONDS = 7 * 86_400

/** Tile observations: raw for a day, hourly for a week, six-hourly for a month, then daily. */
export const TILE_HISTORY_DECAY_EDGES: readonly DecayEdge[] = [
  { source: 0, target: 3_600, retainSeconds: RAW_TILE_HISTORY_SECONDS },
  { source: 3_600, target: 21_600, retainSeconds: HOURLY_TILE_HISTORY_SECONDS },
  { source: 21_600, target: 86_400, retainSeconds: 30 * 86_400 },
]
