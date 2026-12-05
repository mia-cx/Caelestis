import { encodeIndexedPngNow, TILE_SIZE, TRANSPARENT_INDEX } from '@caelestis/shared'
import { log } from './debug.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { tileFromUrl } from './wplace-raster.js'

/**
 * Wplace's own world picker, answered with a template colour, which trips no flag.
 *
 * Both of Wplace's world picks, the picker tool's map `click` and the middle-click instant
 * eyedropper (`paint.pick-hover`, on `mousedown`), end in one function. It answers from Wplace's own
 * overlay, then from a pixel waiting in the draft, and otherwise fetches the canvas tile under the
 * pick, decodes it and reads that one pixel, then selects the colour itself. It never reads the
 * rendered map. So this answers that tile request with a tile holding the template colour at the
 * picked pixel.
 *
 * Wplace sends the request from inside its handler, so the answer holds only while the event Wplace
 * picks on is dispatched: the map's own tile loads come later and never see it.
 */

interface Pick {
  readonly tileX: number
  readonly tileY: number
  readonly pixelX: number
  readonly pixelY: number
  readonly index: number
}

let armed: Pick | null = null

/**
 * Answer Wplace's pick at canvas pixel `x`, `y` with palette colour `index`. Call it from a capture
 * listener of the event Wplace picks on, before Wplace handles it; the answer ends with that event.
 */
export const answerPickNow = (x: number, y: number, index: number): void => {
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
const pickTile = ({ pixelX, pixelY, index }: Pick) => {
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
  return {
    response: (response) => {
      void response.body?.cancel().catch(() => {})
      log('answered Wplace pick with the template colour', { ...pick })
      return new request.realm.Response(pickTile(pick), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    },
  }
}

/**
 * Start answering picks. Install after the tile observer: routes see the response in the order they
 * were added, so the observer tags the real tile and never the answer.
 */
export const installPickTileRoute = (): void => {
  observePageRequests(pickRoute)
}
