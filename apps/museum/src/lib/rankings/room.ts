import { type MapSize, type Rect, canvasAt, framingRect } from '../export.ts'
import { type Place, spotAt, TILE_PIXELS } from '../geo.ts'

/** Below this map width the panel is a sheet along the bottom, as Share or download is. */
const NARROW = 640
const WIDTH = 320
/** From the map's edge, and with the tools' column between. */
const EDGE = 12
const BESIDE_TOOLS = EDGE + 40 + EDGE
/** The height the tools' column takes on a phone, which the sheet stays clear of. */
const TOOLS = 5 * 48 + 2 * EDGE
/** Room under the panel for the credits. */
const CREDITS = 52
const REGION = 4 * TILE_PIXELS
const REGIONS_ACROSS = 512

/** Where the leaderboards' panel lies on a map of `size`, and what of the map it covers from the
 * right and the bottom, in CSS pixels. */
export function panelRoom({ width, height }: MapSize) {
  if (width < NARROW) {
    const tall = Math.max(200, Math.min(height * 0.62, height - TOOLS))
    return { sheet: true, height: tall, covers: { right: 0, bottom: tall + EDGE } }
  }
  return {
    sheet: false,
    width: WIDTH,
    top: EDGE,
    right: BESIDE_TOOLS,
    height: height - EDGE - CREDITS,
    covers: { right: WIDTH + BESIDE_TOOLS, bottom: 0 },
  }
}

/** The view that frames `rect` in the part of the map the panel leaves free. */
export function framingBeside(rect: Rect, size: MapSize): Place {
  const { right, bottom } = panelRoom(size).covers
  const place = framingRect(rect, { width: size.width - right, height: size.height - bottom })
  return { ...spotAt(place, right / 2, bottom / 2), zoom: place.zoom }
}

/** The number of the Wplace region in the middle of what the panel leaves free. */
export function regionInView(place: Place, size: MapSize): number {
  const { right, bottom } = panelRoom(size).covers
  const [x, y] = canvasAt(place, (size.width - right) / 2, (size.height - bottom) / 2, size)
  const row = Math.min(REGIONS_ACROSS - 1, Math.max(0, Math.floor(y / REGION)))
  return row * REGIONS_ACROSS + Math.floor(x / REGION)
}

/** A region's area, in canvas pixels. */
export function regionArea(region: number): Rect {
  const [x, y] = [(region % REGIONS_ACROSS) * REGION, Math.floor(region / REGIONS_ACROSS) * REGION]
  return { x: [x, x + REGION], y: [y, y + REGION] }
}
