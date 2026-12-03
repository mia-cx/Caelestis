import { MARKER_COLOUR, MARKER_SIZE, type PixelStyle } from './appearance.js'
import { ARTWORK_HEIGHT, ARTWORK_WIDTH, type Cell } from './artwork.js'

/** Where the camera looks: one Wplace pixel in CSS pixels, and how far the art is dragged. */
export interface View {
  readonly cellSize: number
  readonly panX: number
  readonly panY: number
}

export interface Frame {
  /** Canvas size in CSS pixels. */
  readonly width: number
  readonly height: number
  readonly view: View
  readonly cells: readonly Cell[]
  readonly style: PixelStyle
  readonly markMismatch: boolean
  readonly mapColour: string
}

const MARKER_LINE = 2
const FAST_STAMP_PIXELS = 3

/** Whether a cell gets a marker: painted, but not the template's colour. */
export const marked = (cell: Cell): boolean => cell.painted !== null && cell.painted !== cell.colour

/**
 * A cell's drawn size. Zoom moves smoothly, but cells snap to whole CSS pixels so neighbours
 * never leave a hairline between them.
 */
export const cellPixels = (view: View): number => Math.max(1, Math.round(view.cellSize))

/** The screen position of the artwork's top-left corner: centred, then panned. */
export const origin = (view: View, width: number, height: number) => ({
  x: Math.round((width - ARTWORK_WIDTH * cellPixels(view)) / 2 + view.panX),
  y: Math.round((height - ARTWORK_HEIGHT * cellPixels(view)) / 2 + view.panY),
})

/** The view at a new cell size that keeps the art under screen point (x, y) where it is. */
export function zoomAround(
  view: View,
  cellSize: number,
  point: { x: number; y: number },
  width: number,
  height: number,
): View {
  const from = origin(view, width, height)
  const worldX = (point.x - from.x) / cellPixels(view)
  const worldY = (point.y - from.y) / cellPixels(view)
  const next = Math.max(1, Math.round(cellSize))
  return {
    cellSize,
    panX: point.x - worldX * next - (width - ARTWORK_WIDTH * next) / 2,
    panY: point.y - worldY * next - (height - ARTWORK_HEIGHT * next) / 2,
  }
}

/** The artwork cell under screen point (x, y), as `"x,y"`. */
export function cellAt(view: View, point: { x: number; y: number }, width: number, height: number) {
  const { x, y } = origin(view, width, height)
  const cs = cellPixels(view)
  return `${Math.floor((point.x - x) / cs)},${Math.floor((point.y - y) / cs)}`
}

/**
 * Draw the map, the painted canvas, the overlay stamps and the markers. Stamps follow the
 * extension's shader: a rounded box about the cell's centre, rotated, offset, and cropped by its
 * own cell. Markers are crosshairs of a fixed screen size, so zooming out never shrinks them.
 */
export function drawFrame(ctx: CanvasRenderingContext2D, frame: Frame): void {
  const { width, height, view } = frame
  const { x, y } = origin(view, width, height)

  ctx.fillStyle = frame.mapColour
  ctx.fillRect(0, 0, width, height)
  drawCells(ctx, {
    cells: frame.cells,
    cellSize: cellPixels(view),
    originX: x,
    originY: y,
    style: frame.style,
    markMismatch: frame.markMismatch,
  })
}

export interface CellLayer {
  readonly cells: readonly Cell[]
  /** One cell in CSS pixels, a whole number so neighbours meet without hairlines. */
  readonly cellSize: number
  /** Where cell (0, 0)'s top-left corner lands on screen. */
  readonly originX: number
  readonly originY: number
  readonly style: PixelStyle
  readonly markMismatch: boolean
}

/** The extension's stamp: a rounded box about the cell's centre, rotated, offset, cropped by its cell. */
function drawStamps(
  ctx: CanvasRenderingContext2D,
  { cells, cellSize: cs, originX, originY, style }: CellLayer,
) {
  const half = (style.size * cs) / 2
  const radius = style.radius * half
  for (const cell of cells) {
    const left = originX + cell.x * cs
    const top = originY + cell.y * cs
    ctx.save()
    ctx.beginPath()
    ctx.rect(left, top, cs, cs)
    ctx.clip()
    ctx.translate(left + cs / 2, top + cs / 2)
    ctx.rotate((style.rotation * Math.PI) / 180)
    ctx.translate(style.translateX * cs, style.translateY * cs)
    ctx.beginPath()
    ctx.roundRect(-half, -half, half * 2, half * 2, radius)
    ctx.fillStyle = cell.colour
    ctx.fill()
    ctx.restore()
  }
}

/** Under a few screen pixels a stamp's shape is invisible, so a plain square stands in for it. */
function drawTinyStamps(
  ctx: CanvasRenderingContext2D,
  { cells, cellSize: cs, originX, originY, style }: CellLayer,
) {
  const side = Math.max(1, Math.min(cs, Math.round(style.size * cs)))
  const inset = (cs - side) / 2
  for (const cell of cells) {
    ctx.fillStyle = cell.colour
    ctx.fillRect(originX + cell.x * cs + inset, originY + cell.y * cs + inset, side, side)
  }
}

/** Draw painted pixels, then the overlay stamps over them, then the markers on top. */
export function drawCells(ctx: CanvasRenderingContext2D, layer: CellLayer): void {
  const { cells, cellSize: cs, originX, originY, style } = layer

  for (const cell of cells) {
    if (cell.painted === null) continue
    ctx.fillStyle = cell.painted
    ctx.fillRect(originX + cell.x * cs, originY + cell.y * cs, cs, cs)
  }

  ctx.globalAlpha = style.opacity
  if (cs <= FAST_STAMP_PIXELS) drawTinyStamps(ctx, layer)
  else drawStamps(ctx, layer)
  ctx.globalAlpha = 1

  if (!layer.markMismatch) return
  ctx.strokeStyle = MARKER_COLOUR
  ctx.lineWidth = MARKER_LINE
  ctx.beginPath()
  for (const cell of cells) {
    if (!marked(cell)) continue
    const x = originX + (cell.x + 0.5) * cs
    const y = originY + (cell.y + 0.5) * cs
    ctx.moveTo(x - MARKER_SIZE, y)
    ctx.lineTo(x + MARKER_SIZE, y)
    ctx.moveTo(x, y - MARKER_SIZE)
    ctx.lineTo(x, y + MARKER_SIZE)
  }
  ctx.stroke()
}
