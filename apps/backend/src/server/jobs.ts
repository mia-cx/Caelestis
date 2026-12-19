import { millis, seconds } from '@caelestis/shared'
import { ACCOUNT_DEVICE_RETENTION_MS } from '../moderation/store.js'
import { bestEffort } from '../status-read-model/port.js'
import { ALARM_SCAN_INTERVAL_SECONDS } from '../telemetry/alarms/policy.js'
import { type FetcherStores, fetchCanvasTiles } from '../telemetry/fetcher.js'
import {
  PAINT_MISS_RETENTION_SECONDS,
  RESCORE_STATEMENTS,
  rescorePaintMisses,
} from '../telemetry/rescore.js'
import { runTileBlobGc } from '../telemetry/tile-blobs.js'
import type { ServerConfig } from './config.js'

const SCAN_INTERVAL_MS = ALARM_SCAN_INTERVAL_SECONDS * 1_000
const DAY = 24 * 60 * 60 * 1_000

/**
 * Every periodic job. The Worker runs a job when Cloudflare fires its cron, which wrangler.toml
 * `[triggers]` must list; Node runs it `every` milliseconds after the previous run.
 */
export const JOBS = {
  /** Refetch template tiles and their surroundings, so timelapses keep moving. */
  mirror: { cron: '0 */6 * * *', every: SCAN_INTERVAL_MS },
  /**
   * Expire region claims, drop month-old moderation sightings, reclaim unreferenced tile blobs, and
   * finish owed paint rescores.
   */
  gc: { cron: '0 */6 * * *', every: SCAN_INTERVAL_MS },
  /** Render each published template's share GIF. */
  social: { cron: '37 7 * * *', every: DAY },
} as const satisfies Record<string, { readonly cron: string; readonly every: number }>

export type JobName = keyof typeof JOBS

export const JOB_NAMES = Object.keys(JOBS) as readonly JobName[]

/** The jobs a Worker cron trigger starts. */
export const jobsAt = (cron: string): readonly JobName[] =>
  JOB_NAMES.filter((name) => JOBS[name].cron === cron)

/**
 * Forget misses too old to credit, then finish every rescore a version still owes: one that
 * failed, or that a paint's own retry could not complete.
 */
const creditStalePaintMisses = async (stores: FetcherStores): Promise<void> => {
  await stores.sql.prunePaintMisses(
    seconds(Math.floor(Date.now() / 1_000) - PAINT_MISS_RETENTION_SECONDS),
  )
  // One budget for the whole run, within D1's per-invocation query limit; what it cannot reach
  // waits for the next run. One template's failure, logged, leaves the rest to finish.
  const budget = { left: RESCORE_STATEMENTS }
  for (const templateId of await stores.sql.listStaleMissTemplates()) {
    if (budget.left <= 0) return
    await bestEffort(() => rescorePaintMisses(stores, templateId, budget))
  }
}

/** The jobs both hosts run the same way. Social refresh renders per host. */
export const portableJobs = (
  stores: FetcherStores,
  config: Pick<ServerConfig, 'season' | 'tileGc'>,
  scheduleAlarms: () => Promise<void>,
) => ({
  mirror: async (): Promise<void> => {
    try {
      await fetchCanvasTiles(stores, { season: config.season })
    } finally {
      // A template may already have persisted a probe when later scan work fails. Always
      // reconcile the alarm so that durable work cannot be stranded until the next run.
      await scheduleAlarms()
    }
  },
  gc: async (): Promise<void> => {
    await Promise.all([
      stores.sql.regions.expireRegions(Date.now()),
      stores.sql.pruneAccountDevices(millis(Date.now() - ACCOUNT_DEVICE_RETENTION_MS)),
      runTileBlobGc(stores, { mode: config.tileGc }),
      creditStalePaintMisses(stores),
    ])
  },
})
