import { encodeIndexedPng, TILE_SIZE, type TileCoord, TRANSPARENT_INDEX } from '@caelestis/shared'
import { readBoundedBody } from '../routes/body.js'

/** The largest canvas tile image the server accepts, from Wplace or a reporter. */
export const MAX_CANVAS_TILE_BYTES = 8 * 1024 * 1024

const WPLACE_TILE_USER_AGENT = 'Caelestis-Tile-Fetcher/1.0'

/** What Wplace answers for a tile. It answers 404 for one nobody has painted. */
export interface WplaceTile {
  readonly status: number
  /** The tile's current image, or null when Wplace refused it or sent an unusable size. */
  readonly bytes: Uint8Array | null
}

/** What a tile nobody has painted looks like. */
export const blankTile = (): Promise<Uint8Array> =>
  encodeIndexedPng(
    TILE_SIZE,
    TILE_SIZE,
    new Uint8Array(TILE_SIZE * TILE_SIZE).fill(TRANSPARENT_INDEX),
  )

export const downloadWplaceTile = async (
  season: number,
  tile: TileCoord,
  options: { readonly fetchImpl: typeof fetch; readonly signal?: AbortSignal },
): Promise<WplaceTile> => {
  const { fetchImpl, signal } = options
  const response = await fetchImpl(
    `https://backend.wplace.live/files/s${season}/tiles/${tile.x}/${tile.y}.png`,
    {
      headers: { 'user-agent': WPLACE_TILE_USER_AGENT },
      ...(signal === undefined ? {} : { signal }),
    },
  )
  if (!response.ok) {
    await response.body?.cancel()
    return { status: response.status, bytes: null }
  }
  const bytes = await readBoundedBody(response, MAX_CANVAS_TILE_BYTES)
  return { status: response.status, bytes: bytes?.byteLength ? bytes : null }
}
