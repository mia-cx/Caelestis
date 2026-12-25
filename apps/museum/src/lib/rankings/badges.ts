/** Which headquarters show on the map, where, and as what. */

import type { MapSize } from '../export.ts'
import { CANVAS_PIXELS, cssPerPixel, type Place, toCanvas } from '../geo.ts'
import type { Headquarters } from './types.ts'

/** A badge's picture in its frame, and the pointer under it whose tip marks the spot, in CSS
 * pixels. */
export const BADGE = { side: 38, pointer: 9 }
/** The mark of a headquarters whose badge has no room, centred on its spot. */
export const DOT = 10
/** The web-map zoom from which those without room show as dots. Further out there would be
 * hundreds, covering the map they mark. */
export const DOTS_FROM = 7
/** The room a badge keeps to itself, in CSS pixels, from zoom `CLOSE` in: its own size and a
 * gap. Further out it keeps `SPREAD` doublings more for each zoom level, so the world shows a few
 * everywhere rather than a carpet of them. */
const ROOM = { width: BADGE.side + 6, height: BADGE.side + BADGE.pointer + 6 }
const CLOSE = 8
const SPREAD = 0.13
/** How far around a dot a pointer still finds it. */
const DOT_REACH = 12

/** A headquarters and the zoom its badge has room from; further out it is a dot. */
export type Badge = { hq: Headquarters; from: number }
/** A badge on screen: its spot in CSS pixels, and whether it is a dot. Far out the map repeats
 * east and west, and `copy` counts a headquarters' spots from the one nearest the centre. */
export type Placed = { hq: Headquarters; copy: number; x: number; y: number; dot: boolean }

/** Two badges of `ROOM` that just clear each other at some zoom do so at this depth: the zoom
 * itself from `CLOSE` in, and less than it further out, where each keeps more room. */
const zoomAtDepth = (depth: number) =>
  depth >= CLOSE ? depth : (depth + SPREAD * CLOSE) / (1 + SPREAD)

/** The depths looked through for neighbours: from the whole world on the smallest screen, to where
 * hardly any are still this close. */
const [SHALLOWEST, DEEPEST] = [-3, 12]
type Kept = { x: number; y: number; depth: number }

/**
 * Gives every headquarters the zoom from which its badge fits. Where badges would overlap, the
 * alliance that painted most goes first, then one with a picture, then the older one. So the same
 * ones win while panning, one that fits stays as you zoom in, and wherever one has no room,
 * another is near: every part of the world that has any shows some.
 */
export function arrange(all: readonly Headquarters[]): Badge[] {
  const order = all.toSorted(
    (a, b) =>
      (b.pixels ?? 0) - (a.pixels ?? 0) ||
      Number(!!b.picture) - Number(!!a.picture) ||
      a.alliance - b.alliance,
  )
  // At each depth, the badges shown there, in cells twice the room one keeps: the four nearest a
  // spot then hold everything in its way.
  const levels = Array.from({ length: DEEPEST - SHALLOWEST + 1 }, (_, i) => ({
    cell: (2 * Math.max(ROOM.width, ROOM.height)) / cssPerPixel(SHALLOWEST + i),
    cells: new Map<number, Kept[]>(),
  }))
  const key = (column: number, row: number) => column * 1e6 + row

  return order.map((hq) => {
    const [x, y] = hq.at
    let depth = Number.NEGATIVE_INFINITY
    // The deepest neighbour in the way decides, so the search ends where it finds one.
    for (let i = levels.length - 1; i >= 0 && depth < SHALLOWEST + i; i--) {
      const { cell, cells } = levels[i]
      const [column, row] = [Math.floor(x / cell - 0.5), Math.floor(y / cell - 0.5)]
      for (let c = column; c <= column + 1; c++) {
        for (let r = row; r <= row + 1; r++) {
          for (const other of cells.get(key(c, r)) ?? []) {
            const scale = Math.min(
              ROOM.width / Math.abs(x - other.x),
              ROOM.height / Math.abs(y - other.y),
            )
            const apart = Math.log2(scale / cssPerPixel(0))
            // One that only gets its own badge once they are apart is never in the way.
            if (apart > SHALLOWEST + i && other.depth < apart) depth = Math.max(depth, apart)
          }
        }
      }
    }
    for (const [i, { cell, cells }] of levels.entries()) {
      // The deepest holds everyone, as some fit only further in than it.
      if (depth >= SHALLOWEST + i + 1 && i < levels.length - 1) continue
      // Once more across the date line, for neighbours there.
      const sides = [
        x,
        ...(x < cell ? [x + CANVAS_PIXELS] : []),
        ...(x > CANVAS_PIXELS - cell ? [x - CANVAS_PIXELS] : []),
      ]
      for (const side of sides) {
        const at = key(Math.floor(side / cell), Math.floor(y / cell))
        const here = cells.get(at)
        if (here) here.push({ x: side, y, depth })
        else cells.set(at, [{ x: side, y, depth }])
      }
    }
    return { hq, from: zoomAtDepth(depth) }
  })
}

const covers = (badge: Placed, x: number, y: number) =>
  Math.abs(badge.x - x) <= BADGE.side / 2 &&
  y <= badge.y &&
  y >= badge.y - BADGE.side - BADGE.pointer

/** The badges in view between `west` and `east`, dots first so badges lie over them. A dot whose
 * spot a badge covers is left out until there is room to see it. */
export function placeBadges(
  badges: readonly Badge[],
  place: Place,
  size: MapSize,
  west = 0,
  east = size.width,
): Placed[] {
  const scale = cssPerPixel(place.zoom)
  const [cx, cy] = toCanvas(place.lat, place.lng)
  const half = CANVAS_PIXELS / 2
  const world = CANVAS_PIXELS * scale
  const past = BADGE.side / 2
  const dots: Placed[] = []
  const full: Placed[] = []
  for (const { hq, from } of badges) {
    const dot = place.zoom < from
    if (dot && place.zoom < DOTS_FROM) continue
    const y = Math.round(size.height / 2 + (hq.at[1] - cy) * scale)
    if (y < 0 || y > size.height + BADGE.side + BADGE.pointer) continue
    // The nearer way round the world first, then its copies to either side while in view.
    const dx = ((((hq.at[0] - cx + half) % CANVAS_PIXELS) + CANVAS_PIXELS) % CANVAS_PIXELS) - half
    const nearest = size.width / 2 + dx * scale
    const away = dx < 0 ? world : -world
    for (let copy = 0; copy === 0 || copy * world < size.width + world; copy++) {
      const x = Math.round(nearest + Math.ceil(copy / 2) * (copy % 2 ? away : -away))
      if (x >= west - past && x <= east + past) (dot ? dots : full).push({ hq, copy, x, y, dot })
    }
  }
  return [...dots.filter(({ x, y }) => !full.some((badge) => covers(badge, x, y))), ...full]
}

/** The badge under a pointer at `x`, `y`, or else the nearest dot in reach. */
export function badgeAt(placed: readonly Placed[], x: number, y: number): Placed | undefined {
  const full = placed.find((badge) => !badge.dot && covers(badge, x, y))
  if (full) return full
  const away = (dot: Placed) => Math.hypot(dot.x - x, dot.y - y)
  return placed
    .filter((badge) => badge.dot && away(badge) <= DOT_REACH)
    .sort((a, b) => away(a) - away(b))[0]
}

/** The nearest badge from `from` towards an arrow key's direction, one axis of `dx`, `dy` set. */
export function neighbour(
  placed: readonly Placed[],
  from: Placed,
  dx: number,
  dy: number,
): Placed | undefined {
  let best: Placed | undefined
  let least = Infinity
  for (const badge of placed) {
    const [x, y] = [badge.x - from.x, badge.y - from.y]
    const along = x * dx + y * dy
    const aside = Math.abs(x * dy) + Math.abs(y * dx)
    if (along <= 0) continue
    // Straight ahead beats nearer but off to the side.
    const distance = along + 2 * aside
    if (distance < least) {
      least = distance
      best = badge
    }
  }
  return best
}
