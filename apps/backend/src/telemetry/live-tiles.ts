import {
  encodeIndexedPng,
  LIVE_TILE_SECONDS,
  PngError,
  pngSize,
  sha256Hex,
  TILE_SIZE,
  type TileCoord,
  TRANSPARENT_INDEX,
} from '@caelestis/shared'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'
import { UpstreamError } from '../runtime/errors.js'
import { downloadWplaceTile } from './wplace-tile.js'

/** Shorter than a picture is held, so nobody starts a second download while one still runs. */
const DOWNLOAD_TIMEOUT_MS = (LIVE_TILE_SECONDS - 1) * 1_000
const MAX_HELD_BYTES = 16 * 1024 * 1024
const MAX_HELD_TILES = 512

/** One canvas tile's picture as Wplace last served it. */
export interface LiveTile {
  readonly bytes: Uint8Array
  readonly hash: string
}

/** What the request reading a picture lends to it. */
export interface LiveTileHost {
  /** Keeps work alive when its request ends first, so callers sharing it still get an answer. */
  readonly keepAlive: (work: Promise<unknown>) => void
  /** Where the pictures are kept in a cache shared by a data centre, for hosts that have one. */
  readonly edge?: { readonly cache: Cache; readonly origin: string }
}

/** What an unpainted tile looks like. */
const blankTile = (): Promise<Uint8Array> =>
  encodeIndexedPng(
    TILE_SIZE,
    TILE_SIZE,
    new Uint8Array(TILE_SIZE * TILE_SIZE).fill(TRANSPARENT_INDEX),
  )

const download = async (season: number, tile: TileCoord): Promise<Uint8Array> => {
  const { status, bytes } = await downloadWplaceTile(season, tile, {
    fetchImpl: globalThis.fetch.bind(globalThis),
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  }).catch((cause: unknown) => {
    throw new UpstreamError({ message: 'Wplace could not be reached.', cause })
  })
  if (status === 404) return blankTile()
  if (bytes === null) throw new UpstreamError({ message: 'Wplace did not return this tile.' })
  try {
    const { width, height } = pngSize(bytes)
    if (width === TILE_SIZE && height === TILE_SIZE) return bytes
  } catch (error) {
    if (!(error instanceof PngError)) throw error
  }
  throw new UpstreamError({ message: 'Wplace did not return a canvas tile.' })
}

/**
 * Canvas tiles straight from Wplace, never stored. Everyone asking for a tile within
 * `LIVE_TILE_SECONDS` shares one download and its result, a failure included, so viewers and
 * retries add nothing to what Wplace serves.
 */
export const createLiveTiles = () => {
  const held = new BoundedCache<Promise<LiveTile | UpstreamError>>({
    maxBytes: MAX_HELD_BYTES,
    maxEntries: MAX_HELD_TILES,
    ttlMs: LIVE_TILE_SECONDS * 1_000,
  })

  const load = async (season: number, tile: TileCoord, host: LiveTileHost): Promise<LiveTile> => {
    const { edge } = host
    const key = edge && new URL(`/live-tiles/${season}/${tile.x}/${tile.y}.png`, edge.origin)
    const cached = key && (await edge.cache.match(key))
    const bytes = cached ? new Uint8Array(await cached.arrayBuffer()) : await download(season, tile)
    if (key && !cached)
      host.keepAlive(
        edge.cache
          .put(
            key,
            new Response(new Uint8Array(bytes), {
              headers: { 'cache-control': `public, max-age=${LIVE_TILE_SECONDS}` },
            }),
          )
          .catch((error: unknown) => console.error('live tile not cached', error)),
      )
    return { bytes, hash: await sha256Hex(bytes) }
  }

  return {
    /** Rejects with an `UpstreamError` when Wplace has no picture to give. */
    read: async (season: number, tile: TileCoord, host: LiveTileHost): Promise<LiveTile> => {
      const result = await memoize(
        held,
        `${season}:${tile.x}/${tile.y}`,
        () => {
          const loading = load(season, tile, host).catch((error: unknown) => {
            if (error instanceof UpstreamError) return error
            throw error
          })
          host.keepAlive(loading.catch(() => {}))
          return loading
        },
        (value) => (value instanceof UpstreamError ? 1 : value.bytes.byteLength),
      )
      if (result instanceof UpstreamError) throw result
      return result
    },
  }
}

export type LiveTiles = ReturnType<typeof createLiveTiles>
