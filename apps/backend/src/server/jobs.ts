import { millis, seconds } from '@caelestis/shared'
import { ACCOUNT_DEVICE_RETENTION_MS } from '../moderation/store.js'
import { bestEffort } from '../status-read-model/port.js'
import { ALARM_SCAN_INTERVAL_SECONDS } from '../telemetry/alarms/policy.js'
import { type FetcherStores, fetchCanvasTiles, fetchNewArtwork } from '../telemetry/fetcher.js'
import { PAINT_MISS_RETENTION_SECONDS, rescoreOwedPaintMisses } from '../telemetry/rescore.js'
import type { ServerConfig } from './config.js'

const SCAN_INTERVAL_MS = ALARM_SCAN_INTERVAL_SECONDS * 1_000
const HOUR = 60 * 60 * 1_000
const DAY = 24 * HOUR

/**
 * Every periodic job. The Worker runs a job when Cloudflare fires its cron, which wrangler.toml
 * `[triggers]` must list; Node runs it `every` milliseconds after the previous run.
 */
export const JOBS = {
  /** Refetch template tiles and their surroundings, so timelapses keep moving. */
  mirror: { cron: '0 */6 * * *', every: SCAN_INTERVAL_MS },
  /**
   * Expire region claims and drop month-old moderation sightings and paint misses. Stored canvas
   * images are never deleted: they are the only detailed record from before 10 December 2026.
   */
  gc: { cron: '0 */6 * * *', every: SCAN_INTERVAL_MS },
  /**
   * Finish outstanding rescores and fold the painter history in the same hourly invocation.
   */
  rescore: { cron: '30 */1 * * *', every: HOUR },
  /** Read the canvas under artwork that has no progress yet, where publishing it couldn't. */
  newArtwork: { cron: '30 */1 * * *', every: HOUR },
  /** Render each published template's share GIF. */
  social: { cron: '37 7 * * *', every: DAY },
} as const satisfies Record<string, { readonly cron: string; readonly every: number }>

export type JobName = keyof typeof JOBS

export const JOB_NAMES = Object.keys(JOBS) as readonly JobName[]

/** The jobs a Worker cron trigger starts. */
export const jobsAt = (cron: string): readonly JobName[] =>
  JOB_NAMES.filter((name) => JOBS[name].cron === cron)

/** The jobs both hosts run the same way. Social refresh renders per host. */
export const portableJobs = (
  stores: FetcherStores,
  config: Pick<ServerConfig, 'season'>,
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
  newArtwork: async (): Promise<void> => {
    await fetchNewArtwork(stores, { season: config.season })
  },
  rescore: async (): Promise<void> => {
    const credited = await rescoreOwedPaintMisses(stores)
    const { statusReadModel } = stores
    if (statusReadModel)
      for (const season of credited)
        await bestEffort(() => statusReadModel.notifyDashboardChange(season))
    await stores.sql.foldPaintHistory(seconds(Math.floor(Date.now() / 1_000)))
  },
  gc: async (): Promise<void> => {
    await Promise.all([
      stores.sql.regions.expireRegions(Date.now()),
      stores.sql.pruneAccountDevices(millis(Date.now() - ACCOUNT_DEVICE_RETENTION_MS)),
      stores.sql.prunePaintMisses(
        seconds(Math.floor(Date.now() / 1_000) - PAINT_MISS_RETENTION_SECONDS),
      ),
    ])
  },
})
