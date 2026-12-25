/** Which headquarters show on the map, where, and as what. */

import type { MapSize } from '../export.ts'
import { CANVAS_PIXELS, cssPerPixel, type Place, toCanvas } from '../geo.ts'
import type { Headquarters } from './types.ts'

/** A badge's picture in its frame, and the pointer under it whose tip marks the spot, in CSS
 * pixels. */
export const BADGE = { side: 38, pointer: 9 }
/** The mark of a headquarters whose badge has no room, centred on the spot. */
export const DOT = 10
/** The web-map zoom badges appear from: a country fills the map, and single drawings begin to
 * show. Any further out they would cover the map rather than mark it. */
export const SHOWN_FROM = 7.5
/** The room a badge keeps to itself, in CSS pixels: its own size and a gap. */
const ROOM = { width: BADGE.side + 6, height: BADGE.side + BADGE.pointer + 6 }
/** How far around a dot a pointer still finds it. */
const DOT_REACH = 12

/** A headquarters and the zoom its badge has room from; further out it is a dot. */
export type Badge = { hq: Headquarters; from: number }
/** A badge on screen: its spot in CSS pixels, and whether it is a dot. */
export type Placed = { hq: Headquarters; x: number; y: number; dot: boolean }

const zoomAt = (scale: number) => Math.log2(scale / cssPerPixel(0))

/**
 * Gives every headquarters the zoom from which its badge fits. Where badges would overlap, an
 * alliance with a picture goes before one without, then the older alliance, so the same ones win
 * at every moment and while panning, and one that fits stays as you zoom in.
 */
export function arrange(all: readonly Headquarters[]): Badge[] {
  const order = all.toSorted(
    (a, b) => Number(!!b.picture) - Number(!!a.picture) || a.alliance - b.alliance,
  )
  const furthest = cssPerPixel(SHOWN_FROM)
  // Only headquarters this near, in canvas pixels, can overlap at a zoom that shows badges.
  const cell = Math.max(ROOM.width, ROOM.height) / furthest
  const cells = new Map<string, { at: [number, number]; scale: number }[]>()
  return order.map((hq) => {
    const [column, row] = hq.at.map((v) => Math.floor(v / cell))
    let scale = furthest
    for (let c = column - 1; c <= column + 1; c++) {
      for (let r = row - 1; r <= row + 1; r++) {
        for (const other of cells.get(`${c},${r}`) ?? []) {
          const apart = Math.min(
            ROOM.width / Math.abs(hq.at[0] - other.at[0]),
            ROOM.height / Math.abs(hq.at[1] - other.at[1]),
          )
          // One that only gets its own badge once they are apart is never in the way.
          if (other.scale < apart) scale = Math.max(scale, apart)
        }
      }
    }
    const key = `${column},${row}`
    const here = cells.get(key)
    if (here) here.push({ at: hq.at, scale })
    else cells.set(key, [{ at: hq.at, scale }])
    return { hq, from: zoomAt(scale) }
  })
}

/** The badges in view between `west` and `east`, dots first so badges lie over them. */
export function placeBadges(
  badges: readonly Badge[],
  place: Place,
  size: MapSize,
  west = 0,
  east = size.width,
): Placed[] {
  if (place.zoom < SHOWN_FROM) return []
  const scale = cssPerPixel(place.zoom)
  const [cx, cy] = toCanvas(place.lat, place.lng)
  const half = CANVAS_PIXELS / 2
  const dots: Placed[] = []
  const full: Placed[] = []
  for (const { hq, from } of badges) {
    // The nearer way round the world, as the map repeats across the date line.
    const dx = ((((hq.at[0] - cx + half) % CANVAS_PIXELS) + CANVAS_PIXELS) % CANVAS_PIXELS) - half
    const x = size.width / 2 + dx * scale
    const y = size.height / 2 + (hq.at[1] - cy) * scale
    const past = BADGE.side / 2
    if (x < west - past || x > east + past) continue
    if (y < 0 || y > size.height + BADGE.side + BADGE.pointer) continue
    const dot = place.zoom < from
    ;(dot ? dots : full).push({ hq, x: Math.round(x), y: Math.round(y), dot })
  }
  return [...dots, ...full]
}

/** The badge under a pointer at `x`, `y`, the topmost first. */
export function badgeAt(placed: readonly Placed[], x: number, y: number): Placed | undefined {
  return placed.findLast((badge) =>
    badge.dot
      ? Math.hypot(badge.x - x, badge.y - y) <= DOT_REACH
      : Math.abs(badge.x - x) <= BADGE.side / 2 &&
        y <= badge.y &&
        y >= badge.y - BADGE.side - BADGE.pointer,
  )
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
