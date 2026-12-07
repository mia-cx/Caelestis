import { WPLACE_PALETTE } from '@caelestis/shared'
import type { Appearance } from '@caelestis/ui/appearance'
import type { Cell } from './artwork.js'

/**
 * The extension's overlay, drawn in canvas 2D from the same appearance values the userscript's
 * shaders read (apps/userscript/src/gl): a contrast outline under the painted art, the stamps over
 * it, and crosshair markers on top. Selected-colour markers need Wplace's paint drawer, which the
 * homepage has no stand-in for, so they draw nothing, as in the extension with the drawer shut.
 *
 * The sky holds tens of thousands of cells, so nothing here is drawn per cell twice: a stamp is
 * rendered once per colour and size and copied, and cells too small to show a stamp's shape are
 * batched into one path per colour.
 */

/** The outline's alpha, as in its shader (gl/shaders.ts). */
const OUTLINE_ALPHA = 0.82
/** Under this many CSS pixels a cell's stamp shape is invisible; a plain square stands in. */
const FAST_STAMP_PIXELS = 3

export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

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
  /** One cell in CSS pixels, at any zoom: each cell's edges snap to device pixels as it draws. */
  readonly cellSize: number
  /** Where cell (0, 0)'s top-left corner lands on screen. */
  readonly originX: number
  readonly originY: number
  readonly appearance: Appearance
  /** The page is dark, so the contrast outline is white rather than black. */
  readonly dark: boolean
}

/**
 * Where a square of `size` CSS pixels at (x, y) is drawn: its edges rounded to whole device pixels,
 * so neighbours meet edge to edge rather than each half-covering the pixel between them, which
 * shows as a faint grid across anything dense. At any zoom, cells then come out a device pixel
 * wider or narrower as they fall, as Wplace's nearest-neighbour map draws them.
 */
export function snap(ratio: number, x: number, y: number, size: number) {
  const left = Math.round(x * ratio) / ratio
  const top = Math.round(y * ratio) / ratio
  return {
    x: left,
    y: top,
    width: Math.round((x + size) * ratio) / ratio - left,
    height: Math.round((y + size) * ratio) / ratio - top,
  }
}

/**
 * The cell under CSS position `at` along one axis, for cells `cs` wide from `origin`, by the edges
 * `snap` draws them with, so a press lands on the cell it visibly hits. Below a device pixel a
 * cell, runs of cells snap to nothing; the walk passes them to the one that drew the pixel.
 */
export function cellAt(ratio: number, origin: number, cs: number, at: number) {
  const edge = (cell: number) => Math.round((origin + cell * cs) * ratio) / ratio
  let cell = Math.floor((at - origin) / cs)
  while (at >= edge(cell + 1)) cell++
  while (at < edge(cell)) cell--
  return cell
}

/** The share of `cells` nobody has painted. */
export const unpaintedShare = (cells: readonly Cell[]): number =>
  cells.length === 0 ? 0 : cells.filter((cell) => cell.painted === null).length / cells.length

/** Fill one square per cell, one path per colour. */
function fillSquares(
  ctx: Context2D,
  cells: readonly Cell[],
  colourOf: (cell: Cell) => string | null,
  place: (cell: Cell) => readonly [number, number, number],
) {
  const byColour = new Map<string, Cell[]>()
  for (const cell of cells) {
    const colour = colourOf(cell)
    if (colour === null) continue
    const bucket = byColour.get(colour)
    if (bucket) bucket.push(cell)
    else byColour.set(colour, [cell])
  }
  const ratio = ctx.getTransform().a
  for (const [colour, bucket] of byColour) {
    ctx.fillStyle = colour
    ctx.beginPath()
    for (const cell of bucket) {
      const at = snap(ratio, ...place(cell))
      ctx.rect(at.x, at.y, at.width, at.height)
    }
    ctx.fill()
  }
}

/**
 * The stamp for one colour: a rounded box about the cell's centre, offset then rotated, cropped by
 * its cell, and grown by `grow` CSS pixels for the outline. Rendered at device resolution once per
 * look and kept until the look changes.
 */
/**
 * Stamps by look, colour and outline growth, least recently used first. Zooming changes the cell
 * size every step, so stamps for recent sizes stay until this many have been made.
 */
const MAX_STAMPS = 1024
const stamps = new Map<string, ImageBitmap>()

function stamp(cs: number, appearance: Appearance, colour: string, grow: number) {
  const ratio = globalThis.devicePixelRatio || 1
  const style = appearance.templateMarker
  const look = [
    cs,
    ratio,
    style.size,
    style.outerRounding,
    style.rotation,
    style.offsetX,
    style.offsetY,
  ].join()
  const key = `${look} ${colour} ${grow}`
  const cached = stamps.get(key)
  if (cached) {
    stamps.delete(key)
    stamps.set(key, cached)
    return cached
  }
  if (stamps.size >= MAX_STAMPS) {
    const oldest = stamps.keys().next().value
    if (oldest !== undefined) {
      stamps.get(oldest)?.close()
      stamps.delete(oldest)
    }
  }
  const outer = cs + grow * 2
  const image = new OffscreenCanvas(
    Math.max(1, Math.ceil(outer * ratio)),
    Math.max(1, Math.ceil(outer * ratio)),
  )
  const ctx = image.getContext('2d')
  if (ctx) {
    ctx.scale(ratio, ratio)
    ctx.translate(outer / 2, outer / 2)
    const half = (style.size * cs) / 2
    ctx.rotate((style.rotation * Math.PI) / 180)
    ctx.translate(style.offsetX * cs, style.offsetY * cs)
    ctx.beginPath()
    ctx.roundRect(
      -half - grow,
      -half - grow,
      (half + grow) * 2,
      (half + grow) * 2,
      Math.min(half, style.outerRounding * cs) + grow,
    )
    ctx.fillStyle = colour
    ctx.fill()
  }
  // A bitmap, so the browser keeps it on the GPU rather than uploading it for every copy.
  const bitmap = image.transferToImageBitmap()
  stamps.set(key, bitmap)
  return bitmap
}

/** Copy each cell's stamp into place. */
function drawStamps(
  ctx: Context2D,
  cells: readonly Cell[],
  { cellSize: cs, originX, originY, appearance }: CellLayer,
  colourOf: (cell: Cell) => string,
  grow = 0,
) {
  const ratio = ctx.getTransform().a
  for (const cell of cells) {
    const image = stamp(cs, appearance, colourOf(cell), grow)
    const at = snap(ratio, originX + cell.x * cs, originY + cell.y * cs, cs)
    ctx.drawImage(image, at.x - grow, at.y - grow, at.width + grow * 2, at.height + grow * 2)
  }
}

let outlineCanvas: OffscreenCanvas | undefined

/**
 * A ring around the stamps' silhouette, black on a light map and white on a dark one, drawn
 * before the painted art so the art covers it. Its width is a fraction of a cell, so it scales
 * with zoom.
 */
function drawOutline(ctx: Context2D, cells: readonly Cell[], layer: CellLayer) {
  const { width, height } = ctx.canvas
  if (!outlineCanvas || outlineCanvas.width !== width || outlineCanvas.height !== height) {
    outlineCanvas = new OffscreenCanvas(width, height)
  }
  const ring = outlineCanvas.getContext('2d')
  if (!ring) return
  ring.setTransform(ctx.getTransform())
  ring.clearRect(0, 0, width, height)
  const colour = layer.dark ? '#ffffff' : '#000000'
  const grow = layer.appearance.templateMarker.outlineThickness * layer.cellSize
  drawStamps(ring, cells, layer, () => colour, grow)
  ring.globalCompositeOperation = 'destination-out'
  drawStamps(ring, cells, layer, () => colour)
  ring.globalCompositeOperation = 'source-over'
  ctx.save()
  ctx.resetTransform()
  ctx.globalAlpha = OUTLINE_ALPHA * layer.appearance.templateMarker.opacity
  ctx.drawImage(outlineCanvas, 0, 0)
  ctx.restore()
}

/** Crosshairs `size` CSS pixels across, centred on each cell. */
function drawMarkers(ctx: Context2D, cells: readonly Cell[], layer: CellLayer) {
  const { cellSize: cs, originX, originY, appearance } = layer
  const { length, thickness, colour } = appearance.mismatchMarker
  const arm = length / 2
  ctx.strokeStyle = colour
  ctx.lineWidth = thickness
  ctx.beginPath()
  // Far out, many markers land on the same spot; one crosshair per half its size says it all.
  // Spots follow the map rather than the screen, and cells are taken in a fixed order, so a strip
  // of the sky drawn on its own marks exactly what drawing it whole would.
  const spot = Math.max(1, arm)
  const drawn = new Set<string>()
  for (const cell of [...cells].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const key = `${Math.round(((cell.x + 0.5) * cs) / spot)},${Math.round(((cell.y + 0.5) * cs) / spot)}`
    const x = originX + (cell.x + 0.5) * cs
    const y = originY + (cell.y + 0.5) * cs
    if (drawn.has(key)) continue
    drawn.add(key)
    ctx.moveTo(x - arm, y)
    ctx.lineTo(x + arm, y)
    ctx.moveTo(x, y - arm)
    ctx.lineTo(x, y + arm)
  }
  ctx.stroke()
}

/** Whether the overlay draws a cell's colour: the colour filter has not hidden it. */
export const colourShown = (appearance: Appearance) => {
  const hidden = new Set(appearance.hiddenColours)
  return (cell: Cell) => !hidden.has(PALETTE_INDEX.get(cell.colour.toLowerCase()) ?? -1)
}

/**
 * The markers for a template's cells: wrong colours, and with Include unpainted pixels, the
 * pixels nobody painted once little enough of the template is left to make a to-do list. Only
 * colours the overlay draws can disagree with the canvas.
 */
export function drawCellMarkers(ctx: Context2D, layer: CellLayer): void {
  const { appearance } = layer
  if (!appearance.markMismatch) return
  const shown = colourShown(appearance)
  const remainder = appearance.markUnpainted && layer.unpainted <= appearance.unpaintedLimit
  drawMarkers(
    ctx,
    layer.cells.filter(
      (cell) => shown(cell) && (marked(cell) || (remainder && cell.painted === null)),
    ),
    layer,
  )
}

/** Draw one template: outline, painted pixels, overlay stamps, then markers. */
export function drawCells(ctx: Context2D, layer: CellLayer): void {
  const { cellSize: cs, originX, originY, appearance } = layer
  const shown = appearance.hiddenColours.length
    ? layer.cells.filter(colourShown(appearance))
    : layer.cells
  const detailed = cs > FAST_STAMP_PIXELS

  const style = appearance.templateMarker
  if (style.outline && detailed) drawOutline(ctx, shown, layer)

  const whole = (cell: Cell) => [originX + cell.x * cs, originY + cell.y * cs, cs] as const
  fillSquares(ctx, layer.cells, (cell) => cell.painted, whole)

  ctx.globalAlpha = style.opacity
  if (detailed) drawStamps(ctx, shown, layer, (cell) => cell.colour)
  else {
    const side = Math.max(1, Math.min(cs, Math.round(style.size * cs)))
    const inset = (cs - side) / 2
    fillSquares(
      ctx,
      shown,
      (cell) => cell.colour,
      (cell) => [originX + cell.x * cs + inset, originY + cell.y * cs + inset, side],
    )
  }
  ctx.globalAlpha = 1

  drawCellMarkers(ctx, layer)
}
