import { WPLACE_PALETTE } from '@caelestis/shared'
import {
  type Appearance,
  type MarkerStyle,
  type MarkerUnit,
  markerReach,
} from '@caelestis/ui/appearance'
import {
  fillMarker,
  onSpriteLoad,
  outlineMarker,
  placeMarker,
  spriteImage,
  tintedSprite,
} from '@caelestis/ui/marker-draw'
import type { Cell } from './artwork.js'

/**
 * The extension's overlay, drawn in canvas 2D from the same appearance values and the same marker
 * drawing calls the userscript's stamps use (apps/userscript/src/gl/marker-stamps.ts): a contrast
 * outline under the painted art, the template markers over it, and mismatch markers on top.
 * Selected-colour markers need Wplace's paint drawer, which the homepage has no stand-in for, so
 * they draw nothing, as in the extension with the drawer shut.
 *
 * The sky holds tens of thousands of cells, so nothing here is drawn per cell twice: a stamp is
 * rendered once per look and colour and copied, and cells too small to show a stamp's shape are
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

/** CSS pixels per marker unit at `cs` CSS pixels per cell. */
const unitPixels = (unit: MarkerUnit, cs: number) => (unit === 'art' ? cs : 1)

/** How far `style`'s contrast outline reaches outside its shape, in CSS pixels. */
const outlineGrow = (style: MarkerStyle, cs: number) =>
  style.outlineThickness * unitPixels(style.outlineUnit, cs)

/** How far a marker can reach from its cell's centre, in CSS pixels, outline included. */
export const markerSpan = (style: MarkerStyle, cs: number): number =>
  (markerReach(style) + Math.hypot(style.offsetX, style.offsetY)) * unitPixels(style.unit, cs) +
  (style.outline ? outlineGrow(style, cs) : 0)

let decodedSprites = 0
onSpriteLoad(() => decodedSprites++)

/** Moves whenever a sprite finishes decoding, so a drawing cached without it draws again. */
export const spriteRevision = (): number => decodedSprites

/** A short stand-in for each sprite's data URL, so stamp keys stay small. */
const spriteIds = new Map<string, number>()

/**
 * Where a stamp goes: a template marker fills its cell and is clipped to it, grown by the outline;
 * any other marker sits centred on its cell in a square box wide enough for all of it.
 */
type StampBox = { readonly clipped: true } | { readonly clipped: false; readonly size: number }

/**
 * Stamps by look, colour and outline growth, least recently used first. Zooming changes the cell
 * size every step, so stamps for recent sizes stay until this many have been made.
 */
const MAX_STAMPS = 1024
const stamps = new Map<string, ImageBitmap>()

/** Everything a stamp's pixels depend on but its colour and growth. */
const stampLook = (style: MarkerStyle, cs: number, box: StampBox) => {
  let sprite: number | null = null
  if (style.sprite !== null) {
    sprite = spriteIds.get(style.sprite) ?? spriteIds.size
    spriteIds.set(style.sprite, sprite)
  }
  const ratio = globalThis.devicePixelRatio || 1
  return JSON.stringify([cs, ratio, box, { ...style, sprite, colour: null, opacity: null }])
}

/**
 * One marker at device resolution: its fill in `colour`, or with `grow`, its silhouette grown by
 * that many CSS pixels, which is what its contrast outline covers. Kept until the look changes;
 * null while its sprite decodes.
 */
function stamp(
  look: string,
  style: MarkerStyle,
  cs: number,
  box: StampBox,
  colour: string,
  grow: number | null,
): ImageBitmap | null {
  const key = `${look} ${colour} ${grow}`
  const cached = stamps.get(key)
  if (cached) {
    stamps.delete(key)
    stamps.set(key, cached)
    return cached
  }
  const sprite = style.shape === 'sprite' ? spriteImage(style.sprite) : null
  if (style.shape === 'sprite' && sprite === null) return null
  if (stamps.size >= MAX_STAMPS) {
    const oldest = stamps.keys().next().value
    if (oldest !== undefined) {
      stamps.get(oldest)?.close()
      stamps.delete(oldest)
    }
  }
  const ratio = globalThis.devicePixelRatio || 1
  const margin = grow ?? 0
  const outer = box.clipped ? cs + margin * 2 : box.size
  const side = Math.max(1, Math.ceil(outer * ratio))
  const image = new OffscreenCanvas(side, side)
  const ctx = image.getContext('2d')
  if (ctx) {
    ctx.scale(ratio, ratio)
    ctx.translate(outer / 2, outer / 2)
    if (box.clipped) {
      ctx.beginPath()
      ctx.roundRect(-outer / 2, -outer / 2, outer, outer, margin)
      ctx.clip()
    }
    const px = unitPixels(style.unit, cs)
    placeMarker(ctx, style, px)
    if (grow === null) {
      const tinted = sprite === null ? null : tintedSprite(sprite, colour)
      fillMarker(ctx, style, px, sprite, colour, tinted)
    } else outlineMarker(ctx, style, px, grow, sprite, colour)
  }
  // A bitmap, so the browser keeps it on the GPU rather than uploading it for every copy.
  const bitmap = image.transferToImageBitmap()
  stamps.set(key, bitmap)
  return bitmap
}

/** Copy each cell's stamp of `style` into place: its fill, or with `grow`, its silhouette. */
function drawStamps(
  ctx: Context2D,
  cells: readonly Cell[],
  { cellSize: cs, originX, originY }: CellLayer,
  style: MarkerStyle,
  box: StampBox,
  colourOf: (cell: Cell) => string,
  grow: number | null = null,
) {
  const ratio = ctx.getTransform().a
  const look = stampLook(style, cs, box)
  const margin = grow ?? 0
  for (const cell of cells) {
    const image = stamp(look, style, cs, box, colourOf(cell), grow)
    if (image === null) return
    if (box.clipped) {
      const at = snap(ratio, originX + cell.x * cs, originY + cell.y * cs, cs)
      ctx.drawImage(
        image,
        at.x - margin,
        at.y - margin,
        at.width + margin * 2,
        at.height + margin * 2,
      )
    } else {
      const x = originX + (cell.x + 0.5) * cs - box.size / 2
      const y = originY + (cell.y + 0.5) * cs - box.size / 2
      ctx.drawImage(image, x, y, box.size, box.size)
    }
  }
}

let outlineCanvas: OffscreenCanvas | undefined

/**
 * The contrast outline of each cell's marker: a ring `paint` around its silhouette, at `alpha`.
 * The ring never takes the fill's opacity, so it stays whole however faint the fill.
 */
function drawOutline(
  ctx: Context2D,
  cells: readonly Cell[],
  layer: CellLayer,
  style: MarkerStyle,
  box: StampBox,
  paint: string,
  alpha: number,
) {
  const { width, height } = ctx.canvas
  if (!outlineCanvas || outlineCanvas.width !== width || outlineCanvas.height !== height) {
    outlineCanvas = new OffscreenCanvas(width, height)
  }
  const ring = outlineCanvas.getContext('2d')
  if (!ring) return
  ring.setTransform(ctx.getTransform())
  ring.clearRect(0, 0, width, height)
  const grow = outlineGrow(style, layer.cellSize)
  drawStamps(ring, cells, layer, style, box, () => paint, grow)
  ring.globalCompositeOperation = 'destination-out'
  drawStamps(ring, cells, layer, style, box, () => paint)
  ring.globalCompositeOperation = 'source-over'
  ctx.save()
  ctx.resetTransform()
  ctx.globalAlpha = alpha
  ctx.drawImage(outlineCanvas, 0, 0)
  ctx.restore()
}

/** Every marker kind but the template's outlines in black (docs/marker-styles.md). */
const MARKER_OUTLINE = '#000000'

/** The mismatch marker, centred on each cell, its outline below it. */
function drawMarkers(ctx: Context2D, cells: readonly Cell[], layer: CellLayer) {
  const { cellSize: cs } = layer
  const style = layer.appearance.mismatchMarker
  // Far out, many markers land on the same spot; one marker per half its size says it all.
  // Spots follow the map rather than the screen, and cells are taken in a fixed order, so a strip
  // of the sky drawn on its own marks exactly what drawing it whole would.
  const spot = Math.max(1, markerReach(style) * unitPixels(style.unit, cs))
  const drawn = new Set<string>()
  const spots = [...cells]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .filter((cell) => {
      const key = `${Math.round(((cell.x + 0.5) * cs) / spot)},${Math.round(((cell.y + 0.5) * cs) / spot)}`
      if (drawn.has(key)) return false
      drawn.add(key)
      return true
    })
  // A device pixel of room on each side for the shape's antialiased edge.
  const box: StampBox = { clipped: false, size: Math.ceil(markerSpan(style, cs) * 2 + 2) }
  if (style.outline) drawOutline(ctx, spots, layer, style, box, MARKER_OUTLINE, 1)
  ctx.globalAlpha = style.opacity
  drawStamps(ctx, spots, layer, style, box, () => style.colour)
  ctx.globalAlpha = 1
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

/**
 * Whether template markers draw as their shape and outline at `cs` CSS pixels per cell, rather than
 * as plain squares. Below a few pixels an art-sized shape can't be seen, but one measured in screen
 * pixels, or with a screen-pixel outline, keeps its size however small the cells get.
 */
export const drawsDetail = (style: MarkerStyle, cs: number): boolean =>
  cs > FAST_STAMP_PIXELS ||
  style.unit === 'screen' ||
  (style.outline && style.outlineUnit === 'screen')

/** Draw one template: outline, painted pixels, overlay stamps, then markers. */
export function drawCells(ctx: Context2D, layer: CellLayer): void {
  const { cellSize: cs, originX, originY, appearance } = layer
  const shown = appearance.hiddenColours.length
    ? layer.cells.filter(colourShown(appearance))
    : layer.cells
  const style = appearance.templateMarker
  const detailed = drawsDetail(style, cs)

  const inCell: StampBox = { clipped: true }
  if (style.outline && detailed) {
    // Black on a light map and white on a dark one, under the painted art, which covers it.
    const paint = layer.dark ? '#ffffff' : '#000000'
    drawOutline(ctx, shown, layer, style, inCell, paint, OUTLINE_ALPHA)
  }

  const whole = (cell: Cell) => [originX + cell.x * cs, originY + cell.y * cs, cs] as const
  fillSquares(ctx, layer.cells, (cell) => cell.painted, whole)

  ctx.globalAlpha = style.opacity
  if (detailed) drawStamps(ctx, shown, layer, style, inCell, (cell) => cell.colour)
  else {
    // As wide as a square reaching as far as the shape does.
    const reach = markerReach(style) * Math.SQRT2 * unitPixels(style.unit, cs)
    const side = Math.max(1, Math.min(cs, Math.round(reach)))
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
