import {
  millis,
  planTimelapseTiles,
  type Seconds,
  seconds,
  sha256Hex,
  type TileCoord,
  type TileKey,
  tileKey,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import type { BlobStore, SqlStore } from '../ports/index.js'
import { DirectStatusReadModel, type StatusReadModelPort } from '../status-read-model/port.js'
import { completeAlarmStatus, evaluateAlarms } from './alarms/evaluate.js'
import {
  ALARM_FOLLOW_UP_RETRY_MILLISECONDS,
  ALARM_SCAN_INTERVAL_SECONDS,
  ALARM_SCAN_JITTER_SECONDS,
} from './alarms/policy.js'
import type { AlarmProbe } from './alarms/store.js'
import {
  createProjectionSink,
  type MirrorOutcome,
  mirrorTile,
  type ProjectionSink,
} from './ingest.js'
import { blankTile, downloadWplaceTile } from './wplace-tile.js'

export const FETCHER_DISPLAY_NAME = 'Caelestis tile fetcher'

/** The fetcher's synthetic reporter account. No paint event ever carries it, so no leaderboard row. */
export const FETCHER_USER_ID = 0

/**
 * Subrequest budget per run: each tile is one upstream fetch plus a handful of storage calls, and
 * Workers cap subrequests per invocation. Template tiles stay first for alarm freshness. Within
 * template and context work, the oldest observation goes first so deferred tiles rotate.
 */
const MAX_FETCH_TILES_PER_RUN = 100
const MAX_ALARM_PROBES_PER_RUN = 25

/** New artwork is read a few tiles at a time, as a map opening on it would. */
const NEW_ARTWORK_TILES_AT_ONCE = 4
/** A Worker lets work after a reply run for 30 seconds. The hourly job picks up the rest. */
const NEW_ARTWORK_MILLISECONDS = 20_000

export interface FetcherStores {
  readonly blobs: BlobStore
  readonly sql: SqlStore
  readonly statusReadModel?: StatusReadModelPort
}

export interface FetchReport {
  readonly fetched: number
  readonly unchanged: number
  readonly failed: number
  /** Tiles left for the next run after the per-run budget was spent. */
  readonly deferred: number
  /** Whether at least one regression asked the watcher for a ten-minute probe. */
  readonly followUpScheduled: boolean
}

export interface AlarmFollowUpReport {
  readonly evaluated: number
  readonly failed: number
  /** Due probes that still need another bounded batch. */
  readonly pending: number
}

const compareAlarmTileFreshness = (
  left: { readonly tile: TileCoord; readonly observedAt: number | null },
  right: { readonly tile: TileCoord; readonly observedAt: number | null },
): number =>
  (left.observedAt ?? -1) - (right.observedAt ?? -1) ||
  left.tile.y - right.tile.y ||
  left.tile.x - right.tile.x

/** One fetcher job: its stores, clock, and the projection its tiles share until the job ends. */
interface FetchRun {
  readonly stores: {
    readonly blobs: BlobStore
    readonly sql: SqlStore
    readonly statusReadModel: StatusReadModelPort
  }
  readonly sink: ProjectionSink
  readonly fetchImpl: typeof fetch
  readonly now: Seconds
  readonly tokenHash: string
}

const startRun = async (
  ports: FetcherStores,
  options: { readonly now?: Seconds; readonly fetchImpl?: typeof fetch },
): Promise<FetchRun> => {
  const statusReadModel = ports.statusReadModel ?? new DirectStatusReadModel(ports.sql)
  return {
    stores: { blobs: ports.blobs, sql: ports.sql, statusReadModel },
    sink: createProjectionSink(statusReadModel),
    // Bound because Workers reject fetch called as a method of `run`.
    fetchImpl: options.fetchImpl ?? globalThis.fetch.bind(globalThis),
    now: options.now ?? seconds(Math.floor(Date.now() / 1_000)),
    tokenHash: await sha256Hex(new TextEncoder().encode('caelestis-tile-fetcher')),
  }
}

const mirror = async (
  run: FetchRun,
  season: number,
  tile: TileCoord,
  bytes: Uint8Array,
  latestHash: string | null,
  recordHistory?: boolean,
): Promise<MirrorOutcome> =>
  mirrorTile(
    run.stores,
    {
      wplaceUserId: FETCHER_USER_ID,
      displayName: FETCHER_DISPLAY_NAME,
      tokenHash: run.tokenHash,
      season,
      tile,
      hash: await sha256Hex(bytes),
      observedAt: run.now,
      includeUnpublished: true,
      ...(recordHistory === undefined ? {} : { recordHistory }),
    },
    bytes,
    latestHash,
    run.sink,
  )

/**
 * The server's own tile mirror, run every `ALARM_SCAN_INTERVAL_SECONDS`.
 *
 * Userscript reports keep template tiles fresh while anyone is painting; this keeps them from
 * going dark when nobody is, and collects enough surroundings to centre each template in a 16:9
 * timelapse. Context tiles are server-owned and never gate on template coverage.
 *
 * Deduplication happens at three layers, which is why overlapping templates cost nothing extra:
 * the complete plan is a set keyed by tile (two templates sharing a tile fetch it once), the blob
 * store is content-addressed (identical bytes from anywhere store once), and a tile whose hash
 * matches the latest accepted observation is skipped without writing history at all.
 */
export const fetchCanvasTiles = async (
  ports: FetcherStores,
  options: {
    readonly season: number
    readonly now?: Seconds
    readonly fetchImpl?: typeof fetch
  },
): Promise<FetchReport> => {
  const run = await startRun(ports, options)
  const { now } = run
  const { season } = options

  // Plan the whole run before making an upstream request. Unpublished templates are included too:
  // an admin's draft deserves the same timelapse the published version will show.
  const templates = await ports.sql.listManifestTemplates(
    { season, surface: WORLD_TEMPLATE_SURFACE },
    true,
  )
  const alarmTiles = await ports.sql.listAlarmTiles(season)
  const templateTiles = new Map<TileKey, { tile: TileCoord; observedAt: number | null }>()
  for (const row of alarmTiles) {
    const tile = { x: row.tileX, y: row.tileY }
    const key = tileKey(tile)
    const held = templateTiles.get(key)
    if (held === undefined || (row.observedAt ?? -1) < (held.observedAt ?? -1)) {
      templateTiles.set(key, { tile, observedAt: row.observedAt })
    }
  }
  const plannedTiles = new Map(
    planTimelapseTiles(templates.map(({ bbox }) => bbox)).map(
      (tile) => [tileKey(tile), tile] as const,
    ),
  )
  for (const [key, { tile }] of templateTiles) plannedTiles.set(key, tile)
  const historyTiles = new Set(
    planTimelapseTiles(templates.filter(({ finished }) => !finished).map(({ bbox }) => bbox)).map(
      tileKey,
    ),
  )
  const latestTiles = new Map(
    (await ports.sql.listLatestTiles(season)).map(
      (latest) => [tileKey(latest.tile), latest] as const,
    ),
  )

  const work = [...plannedTiles].map(([key, tile]) => {
    const template = templateTiles.get(key)
    const latest = latestTiles.get(key) ?? null
    return {
      tile,
      template: template !== undefined,
      recordHistory: historyTiles.has(key),
      latest,
      observedAt: template?.observedAt ?? latest?.observedAt ?? null,
    }
  })
  work.sort(
    (left, right) =>
      Number(right.template) - Number(left.template) || compareAlarmTileFreshness(left, right),
  )

  let fetched = 0
  let unchanged = 0
  let failed = 0
  const budgeted = work.slice(0, MAX_FETCH_TILES_PER_RUN)
  const attemptedTemplateTiles = new Set<string>(
    budgeted.filter(({ template }) => template).map(({ tile }) => tileKey(tile)),
  )
  const serverRefreshedTemplateTiles = new Set<string>()
  try {
    for (const { tile, template, recordHistory, latest } of budgeted) {
      try {
        const { bytes } = await downloadWplaceTile(season, tile, run)
        if (bytes === null) {
          failed++
          continue
        }
        const outcome = await mirror(run, season, tile, bytes, latest?.hash ?? null, recordHistory)
        if (outcome === 'unchanged') unchanged++
        else fetched++
        if (template) serverRefreshedTemplateTiles.add(tileKey(tile))
      } catch (error) {
        // One unreachable tile must not starve the rest of the run.
        console.error(`tile mirror failed for ${season}:${tileKey(tile)}`, error)
        failed++
      }
    }
  } finally {
    await run.sink.flush()
  }

  const refreshedAlarmTiles = await ports.sql.listAlarmTiles(season)
  const requiredTiles = new Map<
    string,
    Array<{ readonly key: string; readonly observedAt: number | null }>
  >()
  for (const row of refreshedAlarmTiles) {
    const requirement = {
      key: tileKey({ x: row.tileX, y: row.tileY }),
      observedAt: row.observedAt,
    }
    const held = requiredTiles.get(row.templateId)
    if (held === undefined) requiredTiles.set(row.templateId, [requirement])
    else held.push(requirement)
  }
  const alarmSnapshot = await ports.sql.readAlarmStatusSnapshot(season)
  const scanCycleBatches = Math.max(1, Math.ceil(templateTiles.size / MAX_FETCH_TILES_PER_RUN))
  const freshnessCutoff =
    (now - scanCycleBatches * ALARM_SCAN_INTERVAL_SECONDS - ALARM_SCAN_JITTER_SECONDS) * 1_000
  const followUpScheduled = await evaluateAlarms(run.stores, async (evaluate) => {
    let scheduled = false
    for (const template of templates) {
      const required = requiredTiles.get(template.id) ?? []
      const fresh =
        required.length > 0 &&
        required.every(
          ({ key, observedAt }) =>
            observedAt !== null &&
            observedAt >= freshnessCutoff &&
            (!attemptedTemplateTiles.has(key) || serverRefreshedTemplateTiles.has(key)),
        )
      const status = fresh ? completeAlarmStatus(template, alarmSnapshot) : null
      if (status === null) continue
      const result = await evaluate(
        season,
        {
          templateId: template.id,
          versionId: template.versionId,
          total: status.total,
          correct: status.correct,
          observedAt: millis(now * 1_000),
          observationRevision: alarmSnapshot.revision,
        },
        { kind: 'scan' },
      )
      scheduled ||= result.scheduleFollowUp
    }
    return scheduled
  })

  return {
    fetched,
    unchanged,
    failed,
    deferred: work.length - budgeted.length,
    followUpScheduled,
  }
}

/**
 * Record the canvas under artwork nobody has reported on yet, so new, changed and just published
 * templates show their progress without waiting for a painter: one template's as it is published,
 * or whatever is left of the season's, which the hourly job asks for. A tile nobody has painted counts
 * as blank, unless the server has seen something else on it. At most
 * `MAX_FETCH_TILES_PER_RUN` tiles each time. Resolves to how many were recorded.
 */
export const fetchNewArtwork = async (
  ports: FetcherStores,
  options: {
    readonly season: number
    readonly templateId?: string
    readonly fetchImpl?: typeof fetch
  },
): Promise<number> => {
  const { season, templateId } = options
  const tiles = await ports.sql.listUnobservedArtworkTiles(
    season,
    MAX_FETCH_TILES_PER_RUN,
    templateId,
  )
  if (tiles.length === 0) return 0
  const run = await startRun(ports, options)
  const signal = AbortSignal.timeout(NEW_ARTWORK_MILLISECONDS)
  const waiting = tiles.values()
  let blank: Promise<{ readonly bytes: Uint8Array; readonly hash: string }> | undefined
  let recorded = 0
  try {
    await Promise.all(
      Array.from({ length: NEW_ARTWORK_TILES_AT_ONCE }, async () => {
        for (const tile of waiting) {
          if (signal.aborted) return
          try {
            const { status, bytes } = await downloadWplaceTile(season, tile, {
              fetchImpl: run.fetchImpl,
              signal,
            })
            const latest = (await ports.sql.readLatestTile(season, tile))?.hash ?? null
            if (bytes !== null) await mirror(run, season, tile, bytes, latest)
            else if (status === 404) {
              blank ??= blankTile().then(async (bytes) => ({ bytes, hash: await sha256Hex(bytes) }))
              const unpainted = await blank
              if (latest !== null && latest !== unpainted.hash) continue
              await mirror(run, season, tile, unpainted.bytes, latest)
            } else continue
            recorded++
          } catch (error) {
            console.error(`new artwork's tile ${season}:${tileKey(tile)} was not recorded`, error)
          }
        }
      }),
    )
  } finally {
    await run.sink.flush()
  }
  return recorded
}

/** Refetch only the templates whose six-hour scan opened a regression episode. */
export const fetchAlarmFollowUps = async (
  ports: FetcherStores,
  probes: readonly AlarmProbe[],
  options: {
    readonly now?: Seconds
    readonly fetchImpl?: typeof fetch
  } = {},
): Promise<AlarmFollowUpReport> => {
  const run = await startRun(ports, options)
  const { now } = run
  let evaluated = 0
  let failed = 0
  const selectedProbes = probes.slice(0, MAX_ALARM_PROBES_PER_RUN)
  let pending = probes.length - selectedProbes.length
  let remaining = MAX_FETCH_TILES_PER_RUN
  const retryAt = millis(now * 1_000 + ALARM_FOLLOW_UP_RETRY_MILLISECONDS)
  const defer = async (probe: AlarmProbe) => {
    await ports.sql.deferAlarmProbe(probe.templateId, probe.alarmId, probe.dueAt, retryAt)
    failed++
  }
  const probeTiles = async (probe: AlarmProbe) =>
    (await ports.sql.listAlarmTiles(probe.season, probe.templateId)).filter(
      (row) => row.versionId === probe.versionId,
    )

  await evaluateAlarms(run.stores, async (evaluate) => {
    try {
      for (const probe of selectedProbes) {
        const template = (
          await ports.sql.listManifestTemplates(
            { season: probe.season, surface: WORLD_TEMPLATE_SURFACE },
            true,
          )
        ).find(
          (candidate) =>
            candidate.id === probe.templateId && candidate.versionId === probe.versionId,
        )
        const tiles = await probeTiles(probe)
        if (template === undefined || tiles.length === 0) {
          await ports.sql.clearAlarmProbe(probe.templateId, probe.alarmId, probe.dueAt)
          failed++
          continue
        }
        const staleTiles = tiles
          .filter((row) => row.observedAt === null || row.observedAt < probe.dueAt)
          .map((row) => ({ ...row, tile: { x: row.tileX, y: row.tileY } }))
          .sort(compareAlarmTileFreshness)
        if (staleTiles.length > 0 && remaining === 0) {
          pending++
          continue
        }
        const batch = staleTiles.slice(0, remaining)

        let complete = true
        for (const { tile } of batch) {
          remaining--
          try {
            const { bytes } = await downloadWplaceTile(probe.season, tile, run)
            if (bytes === null) {
              complete = false
              break
            }
            const latest = await ports.sql.readLatestTile(probe.season, tile)
            await mirror(run, probe.season, tile, bytes, latest?.hash ?? null)
          } catch (error) {
            console.error(
              `alarm probe tile fetch failed for ${probe.season}:${tileKey(tile)}`,
              error,
            )
            complete = false
            break
          }
        }

        if (!complete) {
          await defer(probe)
          pending++
          continue
        }
        const refreshed = await probeTiles(probe)
        const alarmSnapshot = await ports.sql.readAlarmStatusSnapshot(
          probe.season,
          probe.templateId,
        )
        const status = completeAlarmStatus(template, alarmSnapshot)
        if (
          status === null ||
          !refreshed.every((row) => row.observedAt !== null && row.observedAt >= probe.dueAt)
        ) {
          if (batch.length === 0) await defer(probe)
          pending++
          continue
        }
        await evaluate(
          probe.season,
          {
            templateId: probe.templateId,
            versionId: probe.versionId,
            total: status.total,
            correct: status.correct,
            observedAt: millis(now * 1_000),
            observationRevision: alarmSnapshot.revision,
          },
          {
            kind: 'follow-up',
            alarmId: probe.alarmId,
            pixelsLost: probe.pixelsLost,
            dueAt: probe.dueAt,
          },
        )
        evaluated++
      }
    } finally {
      await run.sink.flush()
    }
  })

  return { evaluated, failed, pending }
}
