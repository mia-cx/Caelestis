/**
 * The template studio's handles on the map, as geometry: which way each handle pulls, the cursor
 * it shows, and the box a pull makes. Corners keep the draft's proportions and edges stretch one
 * side (the caller swaps the two while Shift is held). The userscript's map overlay
 * (`apps/userscript/src/templates/studio-frame.ts`) and the product site's studio demo both turn
 * pointer gestures into sizes with this, so they resize alike.
 */

export interface FramePoint {
  readonly x: number
  readonly y: number
}

export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Which side of a box stays put along one axis while it resizes. */
export type FixedSide = 'start' | 'centre' | 'end'

export type FixedSides = { readonly x: FixedSide; readonly y: FixedSide }

export type FrameHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
/** A handle, the inside of the draft (moves it), or crop mode's image outside the crop (draws one). */
export type FrameGrip = FrameHandle | 'move' | 'draw'

/** Which way each handle pulls: -1 the start edge, 1 the end edge, 0 neither. */
export const FRAME_PULL: Readonly<Record<FrameHandle, readonly [number, number]>> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
}
export const FRAME_CORNERS: readonly FrameHandle[] = ['nw', 'ne', 'se', 'sw']
export const FRAME_EDGES: readonly FrameHandle[] = ['n', 'e', 's', 'w']
export const FRAME_CURSORS: Readonly<Record<FrameGrip, string>> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  move: 'move',
  draw: 'crosshair',
}

/** Where `handle` sits on `box`: a corner, or the middle of an edge. */
export const handlePoint = (box: Box, handle: FrameHandle): FramePoint => {
  const [pullX, pullY] = FRAME_PULL[handle]
  return { x: box.x + (box.width * (pullX + 1)) / 2, y: box.y + (box.height * (pullY + 1)) / 2 }
}

/**
 * Where a side `size` long starts when the `side` of a box at `start`, `length` long, stays put.
 * The studio also places a resized draft with it, so the fixed edge holds even when the studio's
 * own limits cut the new size short.
 */
export const placeSide = (side: FixedSide, start: number, length: number, size: number): number =>
  side === 'start' ? start : side === 'end' ? start + length - size : start + (length - size) / 2

/**
 * `from` with the sides `handle` pulls moved to `point`, at least `min` across. `lock` keeps its
 * proportions: a corner by whichever side the pointer pulls farther, an edge about its middle.
 * Within `bounds`, it stops at their edges, still in proportion when locked.
 */
export const pulled = (
  from: Box,
  handle: FrameHandle,
  point: FramePoint,
  lock: boolean,
  min: number,
  bounds?: { readonly width: number; readonly height: number },
): { box: Box; fixed: FixedSides } => {
  const [pullX, pullY] = FRAME_PULL[handle]
  const right = from.x + from.width
  const bottom = from.y + from.height
  let width =
    pullX === 0 ? from.width : Math.max(min, pullX > 0 ? point.x - from.x : right - point.x)
  let height =
    pullY === 0 ? from.height : Math.max(min, pullY > 0 ? point.y - from.y : bottom - point.y)
  if (lock) {
    const scale =
      pullX !== 0 && pullY !== 0
        ? Math.max(width / from.width, height / from.height)
        : pullX !== 0
          ? width / from.width
          : height / from.height
    width = Math.max(min, from.width * scale)
    height = Math.max(min, from.height * scale)
  }
  const fixed: FixedSides = {
    x: pullX > 0 ? 'start' : pullX < 0 ? 'end' : 'centre',
    y: pullY > 0 ? 'start' : pullY < 0 ? 'end' : 'centre',
  }
  if (bounds !== undefined) {
    const room = (side: FixedSide, start: number, length: number, limit: number): number =>
      side === 'start'
        ? limit - start
        : side === 'end'
          ? start + length
          : 2 * Math.min(start + length / 2, limit - start - length / 2)
    const roomX = room(fixed.x, from.x, from.width, bounds.width)
    const roomY = room(fixed.y, from.y, from.height, bounds.height)
    if (lock) {
      const fit = Math.min(1, roomX / width, roomY / height)
      width *= fit
      height *= fit
    } else {
      width = Math.min(width, roomX)
      height = Math.min(height, roomY)
    }
  }
  return {
    box: {
      x: placeSide(fixed.x, from.x, from.width, width),
      y: placeSide(fixed.y, from.y, from.height, height),
      width,
      height,
    },
    fixed,
  }
}
