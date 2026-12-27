import { isSha256Hex, LIVE_TILE_SECONDS, parseTileKey, type ServerInfo } from '@caelestis/shared'
import { Effect } from 'effect'
import { type Context, Hono } from 'hono'
import { matchesIfNoneMatch, parseIfNoneMatch } from '../manifest/read-model.js'
import type { BackendRuntime } from '../runtime/backend-runtime.js'
import { NotFoundError, StorageError, UpstreamError } from '../runtime/errors.js'
import { afterResponse, runBackendHttp } from '../runtime/hono.js'
import { createLiveTiles, type LiveTileHost } from '../telemetry/live-tiles.js'
import { isTileInView } from '../telemetry/queries.js'
import { wholeNumber } from './params.js'

/** Workers have a cache per data centre at `caches.default`; Node has none. */
const edgeCache = (): Cache | undefined =>
  (globalThis as { caches?: { readonly default?: Cache } }).caches?.default

const hostOf = (c: Context): LiveTileHost => {
  const cache = edgeCache()
  return {
    keepAlive: (work) => afterResponse(c, work),
    ...(cache === undefined ? {} : { edge: { cache, origin: c.req.url } }),
  }
}

/** Canvas tiles as Wplace shows them now; `liveTilePath` documents what a client can rely on. */
export const createLiveTileRoutes = (
  runtime: BackendRuntime,
  options: { readonly server: ServerInfo; readonly currentSeason: number },
) => {
  const tiles = createLiveTiles()
  return new Hono().get('/:x/:y', async (c) => {
    const tile = parseTileKey(`${c.req.param('x')}/${c.req.param('y')}`)
    const season = wholeNumber(c.req.query('season'))
    const version = c.req.query('v')
    if (tile === null || season === null)
      return c.json({ error: 'tile and season must be whole numbers on the canvas' }, 400)
    if (version !== undefined && !isSha256Hex(version))
      return c.json({ error: 'v must be a canvas tile hash' }, 400)
    const picture = Effect.gen(function* () {
      const inView = yield* isTileInView({
        season,
        tile,
        includeUnpublished: c.get('caller').canSeeDrafts,
        server: season === options.currentSeason ? options.server : undefined,
      })
      if (!inView) return yield* Effect.fail(new NotFoundError({ message: 'not found' }))
      return yield* Effect.tryPromise({
        try: () => tiles.read(season, tile, hostOf(c)),
        catch: (cause) =>
          cause instanceof UpstreamError
            ? cause
            : new StorageError({ operation: 'readLiveTile', cause }),
      })
    })
    return runBackendHttp(c, runtime, picture, ({ bytes, hash }) => {
      const headers = {
        // `private`: the route sits behind a read scope, as stored tiles do.
        'cache-control':
          hash === version
            ? 'private, max-age=31536000, immutable'
            : `private, max-age=${LIVE_TILE_SECONDS}`,
        etag: `"${hash}"`,
      }
      return matchesIfNoneMatch(parseIfNoneMatch(c.req.header('if-none-match')), hash)
        ? c.body(null, 304, headers)
        : c.body(new Uint8Array(bytes), 200, { ...headers, 'content-type': 'image/png' })
    })
  })
}
