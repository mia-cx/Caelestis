import {
  canvasPixelToLatLng,
  latLngToCanvasPixel,
  type Point,
  TILE_SIZE,
  WORLD_PIXELS,
  worldPixel,
} from '@caelestis/shared'
import { PANEL_ID } from './chrome-ids.js'
import { notifyListeners } from './listeners.js'
import { getMap, type MapLike, onMapAttached } from './map-handle.js'
import { swallowNextClick } from './map-pointer.js'
import { requestMapFrame } from './map-view.js'
import { EDGE } from './ui/metrics.js'
import { MAP_CANVAS } from './wplace-dom.js'

/**
 * The measure tool: while it is on, dragging on the map draws a line between two canvas pixels and
 * reads its length, instead of panning. The line stays until the next drag, a click, or the tool
 * turning off, which the rail button and Escape both do.
 *
 * Both ends are whole canvas pixels, and the line runs between their centres, so a line from one
 * pixel to its neighbour is 1 pixel long. The world wraps east to west, so the far end is always
 * the copy of its pixel nearest the start, and a line across the antimeridian measures the short
 * way round.
 */

/** Two canvas pixels; `to.x` may run past the world's edge to stay beside `from`. */
export interface MeasureLine {
  readonly from: Point
  readonly to: Point
}

export interface Measurement {
  /** Pixels across and down, both positive. */
  readonly dx: number
  readonly dy: number
  /** Pixels between the two centres in a straight line. */
  readonly distance: number
  /** The same distance in 1,000-pixel tiles. */
  readonly tiles: number
}

/** `x`, moved by whole world widths to the copy nearest `near`. */
export const nearestCopy = (x: number, near: number): number =>
  x - Math.round((x - near) / WORLD_PIXELS) * WORLD_PIXELS

export const measureLine = ({ from, to }: MeasureLine): Measurement => {
  const dx = Math.abs(to.x - from.x)
  const dy = Math.abs(to.y - from.y)
  const distance = Math.hypot(dx, dy)
  return { dx, dy, distance, tiles: distance / TILE_SIZE }
}

const whole = new Intl.NumberFormat('en', { maximumFractionDigits: 0 })
const oneDecimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
const twoDecimals = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })

/** What the label beside the line reads, such as `240 × 75 · 251.5 px · 0.25 tiles`. */
export const measureText = ({ dx, dy, distance, tiles }: Measurement): string =>
  `${whole.format(dx)} × ${whole.format(dy)} · ${oneDecimal.format(distance)} px · ${twoDecimals.format(tiles)} ${tiles === 1 ? 'tile' : 'tiles'}`

let active = false
let line: MeasureLine | null = null
/** The pointer drawing the line, while one is. */
let drawing: number | null = null
/** A touch sequence that began with the drawing pointer, kept from the map until it lifts. */
let drawingTouch = false
const listeners: (() => void)[] = []

export const isMeasuring = (): boolean => active

/** The line on the map, or null. */
export const measuredLine = (): MeasureLine | null => line

/**
 * Both ends' pixel centres on the map, in CSS pixels from the map canvas's top left. The line is
 * the copy nearest the camera, so one near the antimeridian draws where the painter is looking.
 */
export const lineOnMap = (map: MapLike, { from, to }: MeasureLine): readonly [Point, Point] => {
  const shift = nearestCopy(from.x, latLngToCanvasPixel(map.getCenter()).x) - from.x
  const centreOf = (pixel: Point): Point => {
    const { lat, lng } = canvasPixelToLatLng({ x: pixel.x + shift + 0.5, y: pixel.y + 0.5 })
    return map.project([lng, lat])
  }
  return [centreOf(from), centreOf(to)]
}

/** The canvas pixel under a client position, at any zoom, or null without a map. */
const pixelAt = (clientX: number, clientY: number): Point | null => {
  const map = getMap()
  if (map === null) return null
  const box = map.getCanvas().getBoundingClientRect()
  const { x, y } = latLngToCanvasPixel(map.unproject([clientX - box.left, clientY - box.top]))
  return { x: worldPixel(x), y: worldPixel(y) }
}

/* The label: text cannot go through the GL layer, so it is a small chip above the line's end. */

const LABEL_ID = 'caelestis-measure-label'
/** CSS pixels between the line's end and the chip, so a finger or cursor there leaves it clear. */
const LABEL_GAP = 16

/** The room the chip may use, in client pixels: the window, less the open panel. */
export interface LabelBounds {
  readonly left: number
  readonly right: number
}

/**
 * The chip's top left for a line ending at `end`, both in client pixels: centred above the end, or
 * below it when there is no room above, and slid sideways to stay within `bounds`.
 */
export const labelPlacement = (
  end: Point,
  chip: { readonly width: number; readonly height: number },
  { left, right }: LabelBounds,
): Point => {
  const above = end.y - LABEL_GAP - chip.height
  return {
    x: Math.max(left, Math.min(end.x - chip.width / 2, right - chip.width)),
    y: above >= EDGE ? above : end.y + LABEL_GAP,
  }
}

/** The window less the panel, which covers the map on whichever side it opens. */
const labelBounds = (): LabelBounds => {
  const left = EDGE
  const right = window.innerWidth - EDGE
  const panel = document.getElementById(PANEL_ID)
  // A closing panel has already given its room back.
  if (panel === null || panel.dataset.state === 'closing') return { left, right }
  const box = panel.getBoundingClientRect()
  if (box.width === 0) return { left, right }
  return box.left + box.width / 2 < window.innerWidth / 2
    ? { left: Math.max(left, box.right + EDGE), right }
    : { left, right: Math.min(right, box.left - EDGE) }
}

let label: HTMLElement | null = null

const ensureLabel = (): HTMLElement => {
  if (label?.isConnected) return label
  label = document.createElement('div')
  label.id = LABEL_ID
  label.setAttribute('role', 'status')
  Object.assign(label.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    zIndex: '20',
    pointerEvents: 'none',
    padding: '2px 8px',
    borderRadius: '6px',
    background: 'rgb(0 0 0 / 0.75)',
    color: '#fff',
    font: '600 12px/1.4 ui-sans-serif, system-ui, sans-serif',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  } satisfies Partial<CSSStyleDeclaration>)
  document.body.appendChild(label)
  return label
}

/** Keep the chip on the line's end as the map moves, and gone while there is no line. */
const placeLabel = (): void => {
  const map = getMap()
  if (line === null || map === null) {
    label?.remove()
    return
  }
  const box = map.getCanvas().getBoundingClientRect()
  const bounds = labelBounds()
  const chip = ensureLabel()
  const text = measureText(measureLine(line))
  if (chip.textContent !== text) chip.textContent = text
  const [, end] = lineOnMap(map, line)
  const { x, y } = labelPlacement(
    { x: box.left + end.x, y: box.top + end.y },
    { width: chip.offsetWidth, height: chip.offsetHeight },
    bounds,
  )
  chip.style.transform = `translate(${x}px, ${y}px)`
}

const changed = (): void => {
  placeLabel()
  requestMapFrame()
  notifyListeners(listeners, 'measure listener failed')
}

/** Runs when the tool turns on or off, and whenever the line changes. */
export const onMeasureChange = (listener: () => void): void => {
  listeners.push(listener)
}

/* Gestures. */

/** Keep this event from Wplace and MapLibre: the map neither pans nor selects a pixel. */
const consume = (event: Event): void => {
  event.preventDefault()
  event.stopImmediatePropagation()
}

/**
 * A press on the map's canvas itself, read from the captured map rather than from a frame Wplace
 * drew, so Measure works before Wplace draws a tile, as when zoomed out past them. Markers and
 * controls MapLibre mounts beside the canvas keep their clicks.
 */
const isCanvasPress = (target: EventTarget | null, map: MapLike): boolean =>
  target === map.getCanvas()

const onPointerDown = (event: PointerEvent): void => {
  const map = getMap()
  if (!active || drawing !== null || event.button !== 0 || map === null) return
  if (!isCanvasPress(event.target, map)) return
  const from = pixelAt(event.clientX, event.clientY)
  if (from === null) return
  consume(event)
  drawing = event.pointerId
  line = { from, to: from }
  changed()
}

const drawTo = (event: PointerEvent): void => {
  const to = pixelAt(event.clientX, event.clientY)
  if (line === null || to === null) return
  const next = { x: nearestCopy(to.x, line.from.x), y: to.y }
  if (next.x === line.to.x && next.y === line.to.y) return
  line = { from: line.from, to: next }
  changed()
}

const onPointerMove = (event: PointerEvent): void => {
  if (event.pointerId !== drawing) return
  consume(event)
  drawTo(event)
}

const onPointerUp = (event: PointerEvent): void => {
  if (event.pointerId !== drawing) return
  consume(event)
  drawing = null
  // The release's own click comes before the next task; Wplace would open its pixel card on it.
  swallowNextClick(() => true, 0)
  drawTo(event)
  // A click without a drag clears the line.
  if (line !== null && line.from.x === line.to.x && line.from.y === line.to.y) line = null
  changed()
}

const onPointerCancel = (event: PointerEvent): void => {
  if (event.pointerId !== drawing) return
  drawing = null
  line = null
  changed()
}

/** Touch follows its pointer events, and MapLibre pans and pinches on touch alone. */
const onTouch = (event: TouchEvent): void => {
  if (event.type === 'touchstart' && drawing !== null) drawingTouch = true
  if (!drawingTouch) return
  consume(event)
  if (event.touches.length === 0) drawingTouch = false
}

/** Whether a key press came from inside a dialog or popover, whose Escape closes it instead. */
const fromDialog = (event: KeyboardEvent): boolean =>
  event
    .composedPath()
    .some(
      (node) =>
        node instanceof HTMLDialogElement ||
        (node instanceof HTMLElement && node.hasAttribute('popover')),
    )

const onKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape' || fromDialog(event)) return
  consume(event)
  stopMeasuring()
}

const TOUCH_TYPES = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const
/** Touch listeners that cancel must not be passive, so they are held only while the tool is on. */
const BLOCKING = { capture: true, passive: false } as const

const listen = (on: boolean): void => {
  if (on) {
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('keydown', onKeyDown, true)
    for (const type of TOUCH_TYPES) window.addEventListener(type, onTouch, BLOCKING)
    return
  }
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('pointermove', onPointerMove, true)
  window.removeEventListener('pointerup', onPointerUp, true)
  window.removeEventListener('pointercancel', onPointerCancel, true)
  window.removeEventListener('keydown', onKeyDown, true)
  for (const type of TOUCH_TYPES) window.removeEventListener(type, onTouch, BLOCKING)
}

const setCursor = (value: string): void => {
  const canvas = document.querySelector<HTMLElement>(MAP_CANVAS)
  if (canvas !== null) canvas.style.cursor = value
}

let labelFollowsMap = false

export const startMeasuring = (): void => {
  if (active) return
  active = true
  listen(true)
  setCursor('crosshair')
  if (!labelFollowsMap) {
    labelFollowsMap = true
    onMapAttached((map) => map.on('move', placeLabel))
  }
  changed()
}

export const stopMeasuring = (): void => {
  if (!active) return
  active = false
  listen(false)
  setCursor('')
  drawing = null
  drawingTouch = false
  line = null
  changed()
}

export const toggleMeasuring = (): void => (active ? stopMeasuring() : startMeasuring())
