import type { TileCoord } from '@caelestis/shared'
import { readBoundedBody } from '../routes/body.js'

/** The largest canvas tile image the server accepts, from Wplace or a reporter. */
export const MAX_CANVAS_TILE_BYTES = 8 * 1024 * 1024

const WPLACE_TILE_USER_AGENT = 'Caelestis-Tile-Fetcher/1.0'

/** A tile's current image from Wplace, or null when Wplace refuses it or sends an unusable size. */
export const downloadWplaceTile = async (
  season: number,
  tile: TileCoord,
  options: { readonly fetchImpl: typeof fetch; readonly signal?: AbortSignal },
): Promise<Uint8Array | null> => {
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
    return null
  }
  const bytes = await readBoundedBody(response, MAX_CANVAS_TILE_BYTES)
  return bytes === null || bytes.byteLength === 0 ? null : bytes
}
