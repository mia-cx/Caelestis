/**
 * The small patch of canvas Appearance previews each kind of marker on, and how a preview draws
 * it, with the same Canvas 2D calls the map's renderer rasterises its stamps from.
 */

import {
  fillMarker,
  type MarkerContext,
  outlineMarker,
  placeMarker,
  tintedSprite,
} from './marker-draw.js'
import { spriteImage } from './sprite.js'
import type { MarkerKind, MarkerStyle } from './values.js'

/** One pixel of the scene: template coordinates and a colour. */
type Cell = readonly [x: number, y: number, colour: string]

/** A section of Mia's own artwork, Floyd–Steinberg dithered to the Wplace palette. */
const ART = [
  [
    '#e8d45f',
    '#87ff5e',
    '#e8d45f',
    '#84c573',
    '#84c573',
    '#fffabc',
    '#d2d2d2',
    '#84c573',
    '#f9dd3b',
    '#fffabc',
    '#b3b9d1',
    '#4a6b3a',
    '#000000',
    '#000000',
    '#000000',
    '#333941',
  ],
  [
    '#87ff5e',
    '#e8d45f',
    '#84c573',
    '#84c573',
    '#f9dd3b',
    '#ffffff',
    '#bbfaf2',
    '#60f7f2',
    '#fffabc',
    '#bbfaf2',
    '#5a944a',
    '#4a6b3a',
    '#333941',
    '#333941',
    '#3c3c3c',
    '#3c3c3c',
  ],
  [
    '#e8d45f',
    '#87ff5e',
    '#c5ad31',
    '#84c573',
    '#fffabc',
    '#ffffff',
    '#bbfaf2',
    '#bbfaf2',
    '#d2d2d2',
    '#fffabc',
    '#4a6b3a',
    '#3c3c3c',
    '#4a6b3a',
    '#4a6b3a',
    '#4a6b3a',
    '#4a6b3a',
  ],
  [
    '#e8d45f',
    '#84c573',
    '#84c573',
    '#fffabc',
    '#ffffff',
    '#bbfaf2',
    '#bbfaf2',
    '#bbfaf2',
    '#bbfaf2',
    '#84c573',
    '#5a944a',
    '#3c3c3c',
    '#5a944a',
    '#4a6b3a',
    '#3c3c3c',
    '#4a6b3a',
  ],
  [
    '#84c573',
    '#84c573',
    '#e8d45f',
    '#fffabc',
    '#ffffff',
    '#b3b9d1',
    '#60f7f2',
    '#ffffff',
    '#60f7f2',
    '#4a6b3a',
    '#5a944a',
    '#4a6b3a',
    '#5a944a',
    '#4a6b3a',
    '#4a6b3a',
    '#684634',
  ],
  [
    '#84c573',
    '#c5ad31',
    '#fffabc',
    '#ffffff',
    '#10aea6',
    '#948c6b',
    '#ffffff',
    '#ffffff',
    '#84c573',
    '#4a6b3a',
    '#5a944a',
    '#4a6b3a',
    '#5a944a',
    '#4a6b3a',
    '#3c3c3c',
    '#4a6b3a',
  ],
  [
    '#5a944a',
    '#e8d45f',
    '#ffffff',
    '#d2d2d2',
    '#4a6b3a',
    '#10aea6',
    '#ffffff',
    '#ffffff',
    '#4a6b3a',
    '#4a6b3a',
    '#5a944a',
    '#0eb968',
    '#4a6b3a',
    '#5a944a',
    '#4a6b3a',
    '#4a6b3a',
  ],
  [
    '#84c573',
    '#ffffff',
    '#bbfaf2',
    '#0c816e',
    '#684634',
    '#d2d2d2',
    '#ffffff',
    '#ffffff',
    '#4a6b3a',
    '#3c3c3c',
    '#0eb968',
    '#84c573',
    '#5a944a',
    '#0eb968',
    '#3c3c3c',
    '#684634',
  ],
] as const
const WIDTH = ART[0].length
const HEIGHT = ART.length
const TEMPLATE: readonly Cell[] = ART.flatMap((row, y) =>
  row.map((colour, x): Cell => [x, y, colour]),
)
/** The colour selected in Wplace for the target scene, and the one drafted for overflow. */
const SELECTED = '#84c573'
const DRAFTING = '#4a6b3a'

/** What the canvas holds under one kind: what is painted, drafted, still to paint, and marked. */
interface Scene {
  readonly painted: readonly Cell[]
  readonly drafts: readonly Cell[]
  /** Template pixels still to paint, which show template markers. */
  readonly todo: readonly Cell[]
  /** Where this kind marks. */
  readonly marked: readonly Cell[]
}

const keyOf = ([x, y]: Cell): string => `${x},${y}`
const among = (cells: readonly Cell[]) => {
  const keys = new Set(cells.map(keyOf))
  return (cell: Cell): boolean => keys.has(keyOf(cell))
}

const SCENES: Record<MarkerKind, Scene> = (() => {
  const wrong: Record<string, string> = { '3,2': '#ed1c24', '6,4': '#4093e4', '12,5': '#f6aa09' }
  // The selected colour's pixels on the right are still to paint.
  const needsTarget = ([x, , colour]: Cell): boolean => colour === SELECTED && x >= 7
  // Two drafts fill missing pixels; the rest land on a correct pixel or outside the template.
  const ofDrafting = TEMPLATE.filter(([, , colour]) => colour === DRAFTING)
  const drafted = among(ofDrafting.slice(-2))
  const waiting = among(ofDrafting.slice(-3, -2))
  const first = ofDrafting[0] as Cell
  const overflow: Cell[] = [
    [first[0], first[1], DRAFTING],
    [-3, 1, DRAFTING],
    [-2, 5, DRAFTING],
    [WIDTH + 1, 2, DRAFTING],
    [WIDTH + 2, 6, DRAFTING],
  ]
  return {
    template: {
      painted: TEMPLATE.filter(([x]) => x < 7),
      drafts: [],
      todo: TEMPLATE.filter(([x]) => x >= 7),
      marked: [],
    },
    mismatch: {
      painted: TEMPLATE.map(([x, y, colour]): Cell => [x, y, wrong[`${x},${y}`] ?? colour]),
      drafts: [],
      todo: [],
      marked: TEMPLATE.filter(([x, y]) => `${x},${y}` in wrong),
    },
    target: {
      painted: TEMPLATE.filter((cell) => !needsTarget(cell)),
      drafts: [],
      todo: TEMPLATE.filter(needsTarget),
      marked: TEMPLATE.filter(needsTarget),
    },
    overflow: {
      painted: TEMPLATE.filter((cell) => !drafted(cell) && !waiting(cell)),
      drafts: [...TEMPLATE.filter(drafted), ...overflow],
      todo: TEMPLATE.filter(waiting),
      marked: overflow,
    },
  }
})()

/** Screen pixels per art pixel in each preview. */
export const PREVIEW_ZOOM = { out: 8, in: 24 } as const
export type PreviewZoom = keyof typeof PREVIEW_ZOOM

/** Where each kind's zoomed-in view centres, in template pixels: where its markers are. */
const FOCUS: Record<MarkerKind, readonly [number, number]> = {
  template: [7, 4],
  mismatch: [4.5, 3.5],
  target: [9.5, 4],
  overflow: [14.5, 3],
}

const BACKGROUND = '#e8edf5'
const GRID = 'rgba(27, 42, 68, 0.07)'
const OUTLINE = '#000000'

/** One marker to draw: where its pixel's top-left corner lands, and its colour. */
interface Placed {
  readonly left: number
  readonly top: number
  readonly colour: string
}

/**
 * Draw `markers` of one style: their contrast outlines first, as rings outside each shape, then
 * their fills at the style's opacity. A template marker is clipped to its own pixel.
 */
const drawMarkers = (
  ctx: CanvasRenderingContext2D,
  layer: CanvasRenderingContext2D,
  style: MarkerStyle,
  markers: readonly Placed[],
  cell: number,
  clipped: boolean,
): void => {
  const sprite = style.shape === 'sprite' ? spriteImage(style.sprite) : null
  if (style.shape === 'sprite' && sprite === null) return
  const px = style.unit === 'art' ? cell : 1
  const grow = style.outlineThickness * (style.outlineUnit === 'art' ? cell : 1)
  /** Run `draw` with the context on `marker`'s centre, clipped to its pixel grown by `margin`. */
  const at = (
    target: CanvasRenderingContext2D,
    marker: Placed,
    margin: number,
    draw: (ctx: MarkerContext) => void,
  ) => {
    target.save()
    if (clipped) {
      target.beginPath()
      target.roundRect(
        marker.left - margin,
        marker.top - margin,
        cell + margin * 2,
        cell + margin * 2,
        margin,
      )
      target.clip()
    }
    target.translate(marker.left + cell / 2, marker.top + cell / 2)
    placeMarker(target, style, px)
    draw(target)
    target.restore()
  }
  if (style.outline) {
    const { width, height } = layer.canvas
    layer.save()
    layer.setTransform(1, 0, 0, 1, 0, 0)
    layer.clearRect(0, 0, width, height)
    layer.restore()
    for (const marker of markers)
      at(layer, marker, grow, (target) => outlineMarker(target, style, px, grow, sprite, OUTLINE))
    layer.globalCompositeOperation = 'destination-out'
    for (const marker of markers)
      at(layer, marker, 0, (target) => fillMarker(target, style, px, sprite, OUTLINE))
    layer.globalCompositeOperation = 'source-over'
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(layer.canvas, 0, 0)
    ctx.restore()
  }
  ctx.globalAlpha = style.opacity
  for (const marker of markers) {
    at(ctx, marker, 0, (target) =>
      fillMarker(
        target,
        style,
        px,
        sprite,
        marker.colour,
        sprite === null ? null : tintedSprite(sprite, marker.colour),
      ),
    )
  }
  ctx.globalAlpha = 1
}

const layers = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>()

/** A scratch layer the size of `canvas`, for outlines. */
const layerFor = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
  let layer = layers.get(canvas)
  if (layer === undefined) {
    const made = document.createElement('canvas').getContext('2d')
    if (made === null) return null
    layer = made
    layers.set(canvas, layer)
  }
  if (layer.canvas.width !== canvas.width || layer.canvas.height !== canvas.height) {
    layer.canvas.width = canvas.width
    layer.canvas.height = canvas.height
  }
  return layer
}

/**
 * Draw `kind`'s preview at `zoom` on `canvas`, sized to its box at the device's pixel ratio:
 * zoomed out shows the whole patch, zoomed in centres on the kind's markers. Template markers
 * show wherever pixels are still to paint, and the kind's own markers where it marks, unless off.
 */
export const drawPreview = (
  canvas: HTMLCanvasElement,
  kind: MarkerKind,
  zoom: PreviewZoom,
  template: MarkerStyle,
  style: MarkerStyle,
  on: boolean,
): void => {
  const ratio = globalThis.devicePixelRatio || 1
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  const ctx = canvas.getContext('2d')
  const layer = layerFor(canvas)
  if (ctx === null || layer === null) return
  ctx.scale(ratio, ratio)
  layer.setTransform(ratio, 0, 0, ratio, 0, 0)
  const cell = PREVIEW_ZOOM[zoom]
  const scene = SCENES[kind]
  const [focusX, focusY] = zoom === 'out' ? [WIDTH / 2, HEIGHT / 2] : FOCUS[kind]
  const originX = Math.round(width / 2 - focusX * cell)
  const originY = Math.round(height / 2 - focusY * cell)
  ctx.fillStyle = BACKGROUND
  ctx.fillRect(0, 0, width, height)
  ctx.strokeStyle = GRID
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = ((originX % cell) + cell) % cell; x < width; x += cell) {
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, height)
  }
  for (let y = ((originY % cell) + cell) % cell; y < height; y += cell) {
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(width, y + 0.5)
  }
  ctx.stroke()
  const place = ([x, y, colour]: Cell): Placed => ({
    left: originX + x * cell,
    top: originY + y * cell,
    colour,
  })
  for (const [x, y, colour] of [...scene.painted, ...scene.drafts]) {
    ctx.fillStyle = colour
    ctx.fillRect(originX + x * cell, originY + y * cell, cell, cell)
  }
  drawMarkers(ctx, layer, template, scene.todo.map(place), cell, true)
  if (kind !== 'template' && on) {
    const marked = scene.marked.map((one) => ({ ...place(one), colour: style.colour }))
    drawMarkers(ctx, layer, style, marked, cell, false)
  }
}
