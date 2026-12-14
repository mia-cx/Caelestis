import {
  isRecord,
  isUuidV7,
  type ProgressWindow,
  parseProgressWindow,
  parseTileKey,
  parseWholeNumber,
  type ScopeHistoryRequest,
  type ScopeTemplate,
  type Seconds,
  type ServerInfo,
  seconds,
} from '@caelestis/shared'
import { MAX_EPOCH_SECONDS, MAX_PAINTER_TOTALS } from '@caelestis/wire-schema'
import { type Context, Hono } from 'hono'
import { type AuthOptions, requireScopeEffect } from '../auth/middleware.js'
import { MAX_IDS_PER_READ } from '../db/d1-limits.js'
import { matchesIfNoneMatch, parseIfNoneMatch } from '../manifest/read-model.js'
import type { BackendRuntime } from '../runtime/backend-runtime.js'
import { runBackendHttp } from '../runtime/hono.js'
import { LADDER_RESOLUTIONS } from '../telemetry/history/ladder.js'
import { MAX_PAINTER_HISTORY_IDS } from '../telemetry/history/store.js'
import { readVisibleProgressHistory } from '../telemetry/progress-history.js'
import {
  readAlarms,
  readCanvas,
  readContributions,
  readHistory,
  readLeaderboard,
  readMismatchMask,
  readPainterHistory,
  readPainterTotals,
  readStatus,
  readTileHistory,
} from '../telemetry/queries.js'
import { isPartialScope, readVisibleScopeHistory } from '../telemetry/scope-history.js'
import { TILE_HISTORY_RESOLUTIONS } from '../telemetry/tiles/ladder.js'
import { jsonObject, wholeNumber } from './params.js'

export interface TelemetryRouteOptions {
  readonly currentSeason: number
  /** Names the current season's cached manifest, which tile-history visibility reuses. */
  readonly server?: ServerInfo
  /** The header a trusted proxy sets to the client's IP; unset records no IP. */
  readonly clientIpHeader?: string | undefined
}

/** Larger leaderboards stop being leaderboards; page by narrowing the window instead. */
const MAX_LEADERBOARD_LIMIT = 200
const DEFAULT_LEADERBOARD_LIMIT = 50

const SEASON_ERROR = 'season must be a non-negative integer'
const TEMPLATE_IDS_ERROR = `templateIds must be 1..${MAX_IDS_PER_READ} comma-separated ids`
const RANGE_ERROR = 'from and to must be Unix seconds with from < to'
const MAX_RESOLUTION_ERROR = `maxResolution must be at least ${LADDER_RESOLUTIONS[0]}`

const parseTemplateIds = (value: string | undefined): string[] | null => {
  if (value === undefined || value.length === 0) return null
  const ids = value.split(',')
  if (ids.length > MAX_IDS_PER_READ) return null
  return ids.every(isUuidV7) ? ids : null
}

const parsePainterIds = (value: string | undefined): number[] | null => {
  if (value === undefined || value.length === 0) return null
  const ids: number[] = []
  for (const text of value.split(',')) {
    const id = parseWholeNumber(text)
    if (id === null) return null
    ids.push(id)
  }
  return ids.length > MAX_PAINTER_HISTORY_IDS ? null : [...new Set(ids)]
}

/**
 * `start:end:positions` per window, comma-separated. Positions index `templateIds` as `.`-separated
 * runs, each one position or an inclusive `first-last` range, so a folder sharing one window stays
 * short. A bound left empty is open.
 */
const parsePainterWindows = (
  value: string | undefined,
  ids: readonly string[],
): ReadonlyMap<string, ProgressWindow> | null => {
  const windows = new Map<string, ProgressWindow>()
  if (value === undefined) return windows
  const entries = value.split(',')
  if (entries.length > ids.length) return null
  for (const entry of entries) {
    const [start, end, positions, ...extra] = entry.split(':')
    if (start === undefined || end === undefined || positions === undefined || extra.length > 0)
      return null
    const window = parseProgressWindow({
      start: start === '' ? null : (parseWholeNumber(start) ?? undefined),
      end: end === '' ? null : (parseWholeNumber(end) ?? undefined),
    })
    if (window === null) return null
    for (const run of positions.split('.')) {
      const [first, last = first, ...rest] = run.split('-')
      const from = first === undefined ? null : parseWholeNumber(first)
      const to = parseWholeNumber(last)
      if (from === null || to === null || to < from || to >= ids.length || rest.length > 0)
        return null
      for (let index = from; index <= to; index += 1) {
        const id = ids[index]
        if (id === undefined || windows.has(id)) return null
        windows.set(id, window)
      }
    }
  }
  return windows
}

/**
 * A half-open `[from, to)` range in Unix seconds. `to <= from` is refused rather than answered with
 * an empty array, because it is always a caller bug — a swapped pair, or a window computed from a
 * clock that went backwards — and an empty chart hides it where a 400 names it.
 */
const parseRange = (
  c: Context,
): { readonly fromSeconds: Seconds; readonly toSeconds: Seconds } | null => {
  const from = parseWholeNumber(c.req.query('from'))
  const to = parseWholeNumber(c.req.query('to'))
  if (from === null || to === null) return null
  if (to <= from || to > MAX_EPOCH_SECONDS) return null
  return { fromSeconds: seconds(from), toSeconds: seconds(to) }
}

const SCOPE_ERROR = `Send from and to as Unix seconds with from < to, and 1..${MAX_IDS_PER_READ} distinct templates, each an id with an optional progressWindow.`

/** A `POST /telemetry/progress` body, or null when any part is invalid. */
const parseScopeHistoryRequest = (
  body: Partial<Record<string, unknown>>,
): ScopeHistoryRequest | null => {
  const { from, to, templates } = body
  if (
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    wholeNumber(from) === null ||
    wholeNumber(to) === null ||
    to <= from ||
    to > MAX_EPOCH_SECONDS ||
    !Array.isArray(templates) ||
    templates.length === 0 ||
    templates.length > MAX_IDS_PER_READ
  )
    return null
  const parsed: ScopeTemplate[] = []
  const ids = new Set<string>()
  for (const entry of templates) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !isUuidV7(entry.id) ||
      ids.has(entry.id)
    )
      return null
    ids.add(entry.id)
    if (entry.progressWindow === undefined) {
      parsed.push({ id: entry.id })
      continue
    }
    const progressWindow = parseProgressWindow(entry.progressWindow)
    if (progressWindow === null) return null
    parsed.push({ id: entry.id, progressWindow })
  }
  return { from, to, templates: parsed }
}

const optionalWholeNumber = (value: string | undefined): number | undefined | null =>
  value === undefined ? undefined : parseWholeNumber(value)

/** The `limit` query value: `fallback` when absent, null when it is not a whole number. */
const parseLimit = (c: Context, fallback: number): number | null => {
  const limit = optionalWholeNumber(c.req.query('limit'))
  return limit === undefined ? fallback : limit
}

const parseMaxResolution = (c: Context): number | undefined | null => {
  const maxResolution = optionalWholeNumber(c.req.query('maxResolution'))
  return maxResolution !== null &&
    maxResolution !== undefined &&
    maxResolution < (LADDER_RESOLUTIONS[0] ?? 0)
    ? null
    : maxResolution
}

const etagMatches = (c: Context, version: string): boolean =>
  matchesIfNoneMatch(parseIfNoneMatch(c.req.header('if-none-match')), version)

const includeUnpublished = (c: Context): boolean => c.get('caller').scope === 'admin'

export const createTelemetryReadRoutes = (
  runtime: BackendRuntime,
  auth: AuthOptions,
  options: TelemetryRouteOptions,
) => {
  const routes = new Hono()
  const read = requireScopeEffect(runtime, auth, 'read')
  const seasonOf = (c: Context): number | null =>
    c.req.query('season') === undefined
      ? options.currentSeason
      : parseWholeNumber(c.req.query('season'))

  routes.get('/status', read, async (c) => {
    const season = seasonOf(c)
    if (season === null) return c.json({ error: SEASON_ERROR }, 400)
    return runBackendHttp(
      c,
      runtime,
      readStatus(season, includeUnpublished(c), season === options.currentSeason),
      ({ response, version }) => {
        if (version === null) return c.json(response)
        const headers = { ETag: `"${version}"`, Vary: 'Authorization' }
        return etagMatches(c, version) ? c.body(null, 304, headers) : c.json(response, 200, headers)
      },
    )
  })

  routes.get('/alarms', read, async (c) => {
    const season = seasonOf(c)
    if (season === null) return c.json({ error: SEASON_ERROR }, 400)
    return runBackendHttp(c, runtime, readAlarms(season, includeUnpublished(c)), (response) =>
      c.json(response),
    )
  })

  routes.get(
    '/templates/:templateId/versions/:versionId/tiles/:x/:y/mismatches',
    read,
    async (c) => {
      const templateId = c.req.param('templateId')
      const versionId = c.req.param('versionId')
      const tile = parseTileKey(`${c.req.param('x')}/${c.req.param('y')}`)
      const season = seasonOf(c)
      if (!isUuidV7(templateId) || !isUuidV7(versionId) || tile === null || season === null) {
        return c.json({ error: 'template, version, tile and season must be valid' }, 400)
      }
      return runBackendHttp(
        c,
        runtime,
        readMismatchMask({
          season,
          templateId,
          versionId,
          tile,
          includeUnpublished: includeUnpublished(c),
        }),
        (result) => {
          if (result.kind === 'not-found') return c.json({ error: 'template tile not found' }, 404)
          if (result.kind === 'unobserved') return c.body(null, 204)
          // A content hash, so a client revalidating the mask it holds downloads nothing when every
          // paint since landed elsewhere. Weak and strong tags over the same bytes mean the same.
          const headers = { etag: `"${result.hash}"`, 'cache-control': 'no-store' }
          if (etagMatches(c, result.hash)) return c.body(null, 304, headers)
          return c.body(new Uint8Array(result.bytes), 200, {
            ...headers,
            'content-type': 'application/vnd.caelestis.mismatch-mask',
          })
        },
      )
    },
  )

  routes.get('/progress/:templateId', read, async (c) => {
    const id = c.req.param('templateId')
    const versionId = c.req.query('version')
    const range = parseRange(c)
    const notBefore = optionalWholeNumber(c.req.query('notBefore'))
    if (!isUuidV7(id) || (versionId !== undefined && !isUuidV7(versionId)) || range === null)
      return c.json({ error: 'Choose a template, optional version, and valid time range.' }, 400)
    if (
      notBefore === null ||
      (notBefore !== undefined && (notBefore > range.fromSeconds || versionId !== undefined))
    )
      return c.json(
        { error: 'notBefore must be Unix seconds on or before from, without version.' },
        400,
      )
    return runBackendHttp(
      c,
      runtime,
      readVisibleProgressHistory(
        id,
        versionId,
        range,
        includeUnpublished(c),
        notBefore === undefined ? undefined : seconds(notBefore),
      ),
      (response) =>
        c.json(response, 200, {
          'cache-control': 'private, max-age=300',
          vary: 'Authorization',
        }),
    )
  })

  routes.post('/progress', read, async (c) => {
    const body = await jsonObject(c)
    const scope = body === null ? null : parseScopeHistoryRequest(body)
    if (scope === null) return c.json({ error: SCOPE_ERROR }, 400)
    return runBackendHttp(
      c,
      runtime,
      readVisibleScopeHistory(scope, includeUnpublished(c)),
      (history) => {
        // A partial sum is still worth showing, but not worth keeping: the next read may be whole.
        if (isPartialScope(history)) c.header('Cache-Control', 'no-store')
        return c.json(history)
      },
    )
  })

  routes.get('/history', read, async (c) => {
    const templateIds = parseTemplateIds(c.req.query('templateIds'))
    if (templateIds === null) return c.json({ error: TEMPLATE_IDS_ERROR }, 400)
    const requestedResolution = c.req.query('resolution')
    const legacyResolution = optionalWholeNumber(requestedResolution)
    if (
      legacyResolution === null ||
      (legacyResolution !== undefined && !LADDER_RESOLUTIONS.includes(legacyResolution))
    ) {
      return c.json({ error: `resolution must be one of ${LADDER_RESOLUTIONS.join(', ')}` }, 400)
    }
    const maxResolution = parseMaxResolution(c)
    if (maxResolution === null) return c.json({ error: MAX_RESOLUTION_ERROR }, 400)
    if (legacyResolution !== undefined && maxResolution !== undefined) {
      return c.json({ error: 'resolution and maxResolution cannot be combined' }, 400)
    }
    const range = parseRange(c)
    if (range === null) return c.json({ error: RANGE_ERROR }, 400)
    return runBackendHttp(
      c,
      runtime,
      readHistory({
        templateIds,
        range,
        legacyResolution,
        maxResolution,
        includeUnpublished: includeUnpublished(c),
      }),
      (response) => c.json(response),
    )
  })

  routes.get('/painter-history', read, async (c) => {
    const templateIds = parseTemplateIds(c.req.query('templateIds'))
    if (templateIds === null) return c.json({ error: TEMPLATE_IDS_ERROR }, 400)
    const maxResolution = parseMaxResolution(c)
    if (maxResolution === null) return c.json({ error: MAX_RESOLUTION_ERROR }, 400)
    const range = parseRange(c)
    if (range === null) return c.json({ error: RANGE_ERROR }, 400)
    // Named painters only: the response is bounded by who is drawn, whatever the scope's age.
    const wplaceUserIds = parsePainterIds(c.req.query('painters'))
    if (wplaceUserIds === null) {
      return c.json(
        { error: `painters must be 1..${MAX_PAINTER_HISTORY_IDS} comma-separated wplace user ids` },
        400,
      )
    }
    return runBackendHttp(
      c,
      runtime,
      readPainterHistory({
        templateIds,
        wplaceUserIds,
        range,
        maxResolution,
        includeUnpublished: includeUnpublished(c),
      }),
      (response) => c.json(response),
    )
  })

  routes.get('/painters', read, async (c) => {
    const templateIds = parseTemplateIds(c.req.query('templateIds'))
    if (templateIds === null) return c.json({ error: TEMPLATE_IDS_ERROR }, 400)
    const range = parseRange(c)
    if (range === null) return c.json({ error: RANGE_ERROR }, 400)
    const windows = parsePainterWindows(c.req.query('windows'), templateIds)
    if (windows === null)
      return c.json({ error: 'windows must contain valid date bounds and template positions' }, 400)
    const limit = parseLimit(c, MAX_PAINTER_TOTALS)
    if (limit === null || limit < 1) {
      return c.json({ error: 'limit must be a positive integer' }, 400)
    }
    return runBackendHttp(
      c,
      runtime,
      readPainterTotals({
        templateIds,
        range,
        windows,
        limit: Math.min(limit, MAX_PAINTER_TOTALS),
        includeUnpublished: includeUnpublished(c),
      }),
      (response) => c.json(response),
    )
  })

  routes.get('/contributions', read, async (c) => {
    const templateIds = parseTemplateIds(c.req.query('templateIds'))
    if (templateIds === null) return c.json({ error: TEMPLATE_IDS_ERROR }, 400)
    const range = parseRange(c)
    if (range === null) return c.json({ error: RANGE_ERROR }, 400)
    return runBackendHttp(
      c,
      runtime,
      readContributions({ templateIds, range, includeUnpublished: includeUnpublished(c) }),
      (response) => c.json(response),
    )
  })

  routes.get('/leaderboard', read, async (c) => {
    const season = seasonOf(c)
    if (season === null) return c.json({ error: SEASON_ERROR }, 400)
    const rawTemplateIds = c.req.query('templateIds')
    const templateIds = rawTemplateIds === undefined ? undefined : parseTemplateIds(rawTemplateIds)
    if (templateIds === null) return c.json({ error: TEMPLATE_IDS_ERROR }, 400)
    const from = optionalWholeNumber(c.req.query('from'))
    const to = optionalWholeNumber(c.req.query('to'))
    if (from === null || to === null || (from !== undefined && to !== undefined && to <= from)) {
      return c.json({ error: RANGE_ERROR }, 400)
    }
    const limit = parseLimit(c, DEFAULT_LEADERBOARD_LIMIT)
    if (limit === null || limit < 1 || limit > MAX_LEADERBOARD_LIMIT) {
      return c.json({ error: `limit must be 1..${MAX_LEADERBOARD_LIMIT}` }, 400)
    }
    return runBackendHttp(
      c,
      runtime,
      readLeaderboard({
        season,
        templateIds,
        from: from === undefined ? undefined : seconds(from),
        to: to === undefined ? undefined : seconds(to),
        limit,
        includeUnpublished: includeUnpublished(c),
      }),
      (response) => c.json(response),
    )
  })

  routes.get('/canvas', read, async (c) => {
    const season = seasonOf(c)
    if (season === null) return c.json({ error: SEASON_ERROR }, 400)
    return runBackendHttp(c, runtime, readCanvas(season, includeUnpublished(c)), (response) =>
      c.json(response),
    )
  })

  // GET here, PUT with a trailing `:hash` in the report routes. Hono matches on method and path
  // together, so the two never collide, and `history` is not a valid hash either.
  routes.get('/tiles/:x/:y/history', read, async (c) => {
    const tile = parseTileKey(`${c.req.param('x')}/${c.req.param('y')}`)
    if (tile === null) return c.json({ error: 'tile coordinates must be on the canvas' }, 400)
    const season = seasonOf(c)
    if (season === null) return c.json({ error: SEASON_ERROR }, 400)
    const legacyResolution = optionalWholeNumber(c.req.query('resolution'))
    if (
      legacyResolution === null ||
      (legacyResolution !== undefined && !TILE_HISTORY_RESOLUTIONS.includes(legacyResolution))
    ) {
      return c.json(
        { error: `resolution must be one of ${TILE_HISTORY_RESOLUTIONS.join(', ')}` },
        400,
      )
    }
    const range = parseRange(c)
    if (range === null) return c.json({ error: RANGE_ERROR }, 400)
    return runBackendHttp(
      c,
      runtime,
      readTileHistory({
        season,
        tile,
        range,
        legacyResolution,
        includeUnpublished: includeUnpublished(c),
        // Only the deployed season owns a cached manifest; earlier seasons read the database.
        server: season === options.currentSeason ? options.server : undefined,
      }),
      (response) => c.json(response),
    )
  })

  return routes
}
