import { WPLACE_PALETTE } from '@caelestis/shared'
import type { Appearance } from '@caelestis/ui/appearance'
import type { Cell } from './artwork.js'

/**
 * The extension's overlay, drawn in canvas 2D from the same appearance values the userscript's
 * shaders read (apps/userscript/src/gl): a contrast outline under the painted art, the stamps over
 * it, and crosshair markers on top. Selected-colour markers need Wplace's paint drawer, which the
 * homepage has no stand-in for, so they draw nothing, as in the extension with the drawer shut.
 */

/** The userscript's crosshair line width (gl/marker-frame.ts). */
const MARKER_THICKNESS = 2
/** The outline's alpha, as in its shader (gl/shaders.ts). */
const OUTLINE_ALPHA = 0.82
/** Under this many CSS pixels a cell's stamp shape is invisible; a plain square stands in. */
const FAST_STAMP_PIXELS = 3

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const PALETTE_INDEX = new Map(
  WPLACE_PALETTE.map((colour) => [colour.hex.toLowerCase(), colour.index]),
)

/** Whether a cell gets a mismatch marker: painted, but not the template's colour. */
export const marked = (cell: Cell): boolean => cell.painted !== null && cell.painted !== cell.colour

export interface CellLayer {
  /** The cells to draw: the template's, or the ones on screen. */
  readonly cells: readonly Cell[]
  /** The share of the whole template nobody has painted yet, for marking what is left. */
  readonly unpainted: number
  /** One cell in CSS pixels; whole while the camera rests. */
  readonly cellSize: number
  /** Where cell (0, 0)'s top-left corner lands on screen. */
  readonly originX: number
  readonly originY: number
  readonly appearance: Appearance
  /** The page is dark, so the contrast outline is white rather than black. */
  readonly dark: boolean
}

/** The share of `cells` nobody has painted. */
export const unpaintedShare = (cells: readonly Cell[]): number =>
  cells.length === 0 ? 0 : cells.filter((cell) => cell.painted === null).length / cells.length

/** The stamp's path about the cell's centre, grown by `grow` CSS pixels each way. */
function stampPath(ctx: Context2D, cs: number, appearance: Appearance, grow = 0) {
  const half = (appearance.size * cs) / 2
  ctx.rotate((appearance.rotation * Math.PI) / 180)
  ctx.translate(appearance.translateX * cs, appearance.translateY * cs)
  ctx.beginPath()
  ctx.roundRect(
    -half - grow,
    -half - grow,
    (half + grow) * 2,
    (half + grow) * 2,
    appearance.radius * half + grow,
  )
}

/** Each stamp, rotated and offset about its cell's centre and cropped by its cell. */
function drawStamps(
  ctx: Context2D,
  cells: readonly Cell[],
  { cellSize: cs, originX, originY, appearance }: CellLayer,
  paint: (cell: Cell) => string,
  grow = 0,
) {
  for (const cell of cells) {
    const left = originX + cell.x * cs
    const top = originY + cell.y * cs
    ctx.save()
    ctx.beginPath()
    ctx.rect(left - grow, top - grow, cs + grow * 2, cs + grow * 2)
    ctx.clip()
    ctx.translate(left + cs / 2, top + cs / 2)
    stampPath(ctx, cs, appearance, grow)
    ctx.fillStyle = paint(cell)
    ctx.fill()
    ctx.restore()
  }
}

let outlineCanvas: OffscreenCanvas | undefined

/**
 * A ring around the stamps' silhouette, black on a light map and white on a dark one, drawn
 * before the painted art so the art covers it. Its width is a fraction of a cell, so it scales
 * with zoom.
 */
function drawOutline(ctx: CanvasRenderingContext2D, cells: readonly Cell[], layer: CellLayer) {
  const { width, height } = ctx.canvas
  if (!outlineCanvas || outlineCanvas.width !== width || outlineCanvas.height !== height) {
    outlineCanvas = new OffscreenCanvas(width, height)
  }
  const ring = outlineCanvas.getContext('2d')
  if (!ring) return
  ring.setTransform(ctx.getTransform())
  ring.clearRect(0, 0, width, height)
  const colour = layer.dark ? '#ffffff' : '#000000'
  const grow = (layer.appearance.contrastOutlineSize / 8) * layer.cellSize
  drawStamps(ring, cells, layer, () => colour, grow)
  ring.globalCompositeOperation = 'destination-out'
  drawStamps(ring, cells, layer, () => colour)
  ring.globalCompositeOperation = 'source-over'
  ctx.save()
  ctx.resetTransform()
  ctx.globalAlpha = OUTLINE_ALPHA * layer.appearance.opacity
  ctx.drawImage(outlineCanvas, 0, 0)
  ctx.restore()
}

/** Crosshairs `size` CSS pixels across, centred on each cell. */
function drawMarkers(ctx: CanvasRenderingContext2D, cells: readonly Cell[], layer: CellLayer) {
  const { cellSize: cs, originX, originY, appearance } = layer
  const arm = appearance.markerSize / 2
  ctx.strokeStyle = appearance.markerColour
  ctx.lineWidth = MARKER_THICKNESS
  ctx.beginPath()
  for (const cell of cells) {
    const x = originX + (cell.x + 0.5) * cs
    const y = originY + (cell.y + 0.5) * cs
    ctx.moveTo(x - arm, y)
    ctx.lineTo(x + arm, y)
    ctx.moveTo(x, y - arm)
    ctx.lineTo(x, y + arm)
  }
  ctx.stroke()
}

/** Draw one template: outline, painted pixels, overlay stamps, then markers. */
export function drawCells(ctx: CanvasRenderingContext2D, layer: CellLayer): void {
  const { cellSize: cs, originX, originY, appearance } = layer
  const hidden = new Set(appearance.hiddenColours)
  // Only colours the overlay draws can disagree with the canvas.
  const shown = layer.cells.filter(
    (cell) => !hidden.has(PALETTE_INDEX.get(cell.colour.toLowerCase()) ?? -1),
  )
  const detailed = cs > FAST_STAMP_PIXELS

  if (appearance.contrastOutline && detailed) drawOutline(ctx, shown, layer)

  for (const cell of layer.cells) {
    if (cell.painted === null) continue
    ctx.fillStyle = cell.painted
    ctx.fillRect(originX + cell.x * cs, originY + cell.y * cs, cs, cs)
  }

  ctx.globalAlpha = appearance.opacity
  if (detailed) drawStamps(ctx, shown, layer, (cell) => cell.colour)
  else {
    const side = Math.max(1, Math.min(cs, Math.round(appearance.size * cs)))
    const inset = (cs - side) / 2
    for (const cell of shown) {
      ctx.fillStyle = cell.colour
      ctx.fillRect(originX + cell.x * cs + inset, originY + cell.y * cs + inset, side, side)
    }
  }
  ctx.globalAlpha = 1

  if (!appearance.markMismatch) return
  // Unpainted pixels count once little enough of the template is left to make a to-do list.
  const remainder = appearance.markUnpainted && layer.unpainted <= appearance.unpaintedLimit
  drawMarkers(
    ctx,
    shown.filter((cell) => marked(cell) || (remainder && cell.painted === null)),
    layer,
  )
}
