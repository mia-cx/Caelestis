import {
  encodeIndexedPngNow,
  TILE_SIZE,
  type TileCoord,
  TRANSPARENT_INDEX,
  tileKey,
} from '@caelestis/shared'
import { log } from './debug.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { onFetchedTile } from './tile-attribution.js'
import { tileFromUrl } from './wplace-raster.js'
import { isWplacePatchEnabled, onWplacePatchChange } from './wplace-switches.js'
import { mapShowsTile } from './wplace-tile-refresh.js'

/**
 * Wplace's own world picker, answered without a download, with a template colour where one is drawn.
 *
 * Both of Wplace's world picks, the picker tool's map `click` and the middle-click instant
 * eyedropper (`paint.pick-hover`, on `mousedown`), end in one function. It answers from Wplace's own
 * overlay, then from a pixel waiting in the draft, and otherwise fetches the canvas tile under the
 * pick, decodes it and reads that one pixel, then selects the colour itself. It never reads the
 * rendered map. Tiles are served `no-store`, so every such pick downloads the whole tile again.
 *
 * So this answers that tile request before it is sent. Over a template pixel the answer is a tile
 * holding the template colour at the picked pixel, which trips no flag. Elsewhere it is Wplace's
 * last download of that tile, but only while the map shows it, since Wplace's refresh keeps only
 * the tiles it shows current (the `pick-tile` patch). Any other pick is left to the network.
 *
 * Wplace sends the request from inside its handler, so the answer holds only while the event Wplace
 * picks on is dispatched: the map's own tile loads come later and never see it.
 */

interface Pick {
  readonly tileX: number
  readonly tileY: number
  readonly pixelX: number
  readonly pixelY: number
  /** The template colour drawn at the pick, or null to answer with the placed pixel. */
  readonly index: number | null
}

let armed: Pick | null = null

/**
 * Wplace's last download of each tile, most recent last. Only tiles the map shows are answered from,
 * so a few screens of tiles is plenty; each is a PNG of a few hundred KB.
 */
const KEEP_LOADED_TILES = 16
const loadedTiles = new Map<string, Uint8Array<ArrayBuffer>>()

const keepLoadedTile = (tile: TileCoord, bytes: Uint8Array<ArrayBuffer>): void => {
  const key = tileKey(tile)
  loadedTiles.delete(key)
  loadedTiles.set(key, bytes)
  for (const oldest of loadedTiles.keys()) {
    if (loadedTiles.size <= KEEP_LOADED_TILES) break
    loadedTiles.delete(oldest)
  }
}

/**
 * Answer Wplace's pick at canvas pixel `x`, `y` with palette colour `index`, or with the placed
 * pixel when `index` is null. Call it from a capture listener of the event Wplace picks on, before
 * Wplace handles it; the answer ends with that event.
 */
export const answerPickNow = (x: number, y: number, index: number | null): void => {
  const column = Math.floor(x)
  const row = Math.floor(y)
  armed = {
    tileX: Math.floor(column / TILE_SIZE),
    tileY: Math.floor(row / TILE_SIZE),
    pixelX: column % TILE_SIZE,
    pixelY: row % TILE_SIZE,
    index,
  }
  setTimeout(() => {
    armed = null
  }, 0)
}

/**
 * The tile Wplace reads one pixel from: as wide as a real tile, so the pixel sits where Wplace
 * looks, and only as tall as that pixel's row. The rest is transparent and never read.
 */
const templatePickTile = ({ pixelX, pixelY }: Pick, index: number) => {
  const indices = new Uint8Array(TILE_SIZE * (pixelY + 1)).fill(TRANSPARENT_INDEX)
  indices[pixelY * TILE_SIZE + pixelX] = index
  return encodeIndexedPngNow(TILE_SIZE, pixelY + 1, indices)
}

const pickRoute: RequestRoute = (request) => {
  const pick = armed
  if (pick === null) return undefined
  const tile = tileFromUrl(request.raw)
  if (tile?.x !== pick.tileX || tile.y !== pick.tileY) return undefined
  armed = null
  const body =
    pick.index !== null
      ? templatePickTile(pick, pick.index)
      : mapShowsTile(tile.x, tile.y)
        ? (loadedTiles.get(tileKey(tile)) ?? null)
        : null
  if (body === null) return undefined
  return {
    answer: () => {
      log(
        `answered Wplace pick with the ${pick.index === null ? 'loaded tile' : 'template colour'}`,
        {
          ...pick,
        },
      )
      return new request.realm.Response(body, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    },
  }
}

/** Start answering picks, keeping the map's tile downloads while the `pick-tile` patch is on. */
export const installPickTileRoute = (): void => {
  observePageRequests(pickRoute)
  onFetchedTile(keepLoadedTile, () => isWplacePatchEnabled('pick-tile'))
  onWplacePatchChange((patch, enabled) => {
    // Downloads missed while off would leave stale tiles to answer from when it comes back on.
    if (patch === 'pick-tile' && !enabled) loadedTiles.clear()
  })
}
