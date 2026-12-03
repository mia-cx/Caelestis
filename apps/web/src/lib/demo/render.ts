import { MARKER_COLOUR, MARKER_SIZE, type PixelStyle } from './appearance.js'
import { ARTWORK_HEIGHT, ARTWORK_WIDTH, CELLS, type Cell } from './artwork.js'

export interface Frame {
  /** Canvas size in CSS pixels. */
  readonly width: number
  readonly height: number
  /** One Wplace pixel in CSS pixels: the zoom. */
  readonly cellSize: number
  readonly style: PixelStyle
  readonly markMismatch: boolean
  readonly markUnpainted: boolean
  readonly mapColour: string
}

const MARKER_LINE = 2

/** Whether a cell gets a marker: painted the wrong colour, or not painted when asked. */
export const marked = (cell: Cell, markUnpainted: boolean): boolean =>
  cell.painted === null ? markUnpainted : cell.painted !== cell.colour

/**
 * Draw the map, the painted canvas, the overlay stamps and the markers. Stamps follow the
 * extension's shader: a rounded box about the cell's centre, rotated, offset, and cropped by its
 * own cell. Markers are crosshairs of a fixed screen size, so zooming out never shrinks them.
 */
export function drawFrame(ctx: CanvasRenderingContext2D, frame: Frame): void {
  const { width, height, cellSize: cs, style } = frame
  const originX = Math.round((width - ARTWORK_WIDTH * cs) / 2)
  const originY = Math.round((height - ARTWORK_HEIGHT * cs) / 2)

  ctx.fillStyle = frame.mapColour
  ctx.fillRect(0, 0, width, height)

  for (const cell of CELLS) {
    if (cell.painted === null) continue
    ctx.fillStyle = cell.painted
    ctx.fillRect(originX + cell.x * cs, originY + cell.y * cs, cs, cs)
  }

  const half = (style.size * cs) / 2
  const radius = style.radius * half
  ctx.globalAlpha = style.opacity
  for (const cell of CELLS) {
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
  ctx.globalAlpha = 1

  if (!frame.markMismatch) return
  ctx.strokeStyle = MARKER_COLOUR
  ctx.lineWidth = MARKER_LINE
  ctx.beginPath()
  for (const cell of CELLS) {
    if (!marked(cell, frame.markUnpainted)) continue
    const x = originX + (cell.x + 0.5) * cs
    const y = originY + (cell.y + 0.5) * cs
    ctx.moveTo(x - MARKER_SIZE, y)
    ctx.lineTo(x + MARKER_SIZE, y)
    ctx.moveTo(x, y - MARKER_SIZE)
    ctx.lineTo(x, y + MARKER_SIZE)
  }
  ctx.stroke()
}
