import type { LayoutRect } from '@caelestis/shared'
import type { GuideModel } from './model.js'

/** Where the guide puts its labels and its card among the painter's own buttons. */

interface Size {
  readonly w: number
  readonly h: number
}
interface Point {
  readonly x: number
  readonly y: number
}
type Viewport = GuideModel['viewport']

/** Kept between the guide, the buttons and the screen's edge. */
const GAP = 8
/** How finely the card's spot is searched for. */
const STEP = 8

const overlap = (a: LayoutRect, b: LayoutRect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

const centre = (rect: LayoutRect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 })

const inside = (rect: LayoutRect, { width, height }: Viewport): boolean =>
  rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= width && rect.y + rect.h <= height

/**
 * A spot for each button's label: beside it toward the screen's middle, else above or below it. A
 * label with no free spot gets null, since one that covers another button names the wrong thing.
 */
export const placeLabels = (
  labels: readonly { readonly rect: LayoutRect; readonly size: Size }[],
  onScreen: readonly LayoutRect[],
  viewport: Viewport,
): readonly (Point | null)[] => {
  const taken = [...onScreen]
  return labels.map(({ rect, size: { w, h } }) => {
    const middle = centre(rect)
    const y = middle.y - h / 2
    const x = Math.min(Math.max(middle.x - w / 2, GAP), viewport.width - GAP - w)
    const spots = [
      { x: middle.x < viewport.width / 2 ? rect.x + rect.w + GAP : rect.x - GAP - w, y },
      { x, y: rect.y - GAP - h },
      { x, y: rect.y + rect.h + GAP },
    ]
    const spot = spots.find((at) => {
      const label = { ...at, w, h }
      return inside(label, viewport) && taken.every((other) => overlap(label, other) === 0)
    })
    if (spot === undefined) return null
    taken.push({ ...spot, w, h })
    return spot
  })
}

/**
 * The card's spot: never over `paint` while any spot clears it, over as little of `keepClear` as
 * there is room for, and then as near `near` as it can be. It stays at `held` while no other spot
 * covers less, so the card doesn't wander as Paint's timer changes its width.
 */
export const placeCard = (
  { w, h }: Size,
  {
    viewport,
    paint,
    keepClear,
    near,
    held,
  }: {
    readonly viewport: Viewport
    readonly paint: LayoutRect | null
    readonly keepClear: readonly LayoutRect[]
    /** The button the card is about, or null to stay near the middle of the screen. */
    readonly near: LayoutRect | null
    readonly held: Point | null
  },
): Point => {
  const target = near === null ? { x: viewport.width / 2, y: viewport.height / 2 } : centre(near)
  const cost = (at: Point) => {
    const card = { ...at, w: w + GAP, h: h + GAP }
    return {
      paint: paint === null ? 0 : overlap(card, paint),
      covered: keepClear.reduce((sum, rect) => sum + overlap(card, rect), 0),
      far: Math.hypot(at.x + w / 2 - target.x, at.y + h / 2 - target.y),
    }
  }
  const covers = (a: ReturnType<typeof cost>, b: ReturnType<typeof cost>): number =>
    a.paint - b.paint || a.covered - b.covered
  const lastX = Math.max(GAP, viewport.width - GAP - w)
  const lastY = Math.max(GAP, viewport.height - GAP - h)
  let best = { x: GAP, y: GAP }
  let bestCost = cost(best)
  for (let y = GAP; y <= lastY; y += STEP)
    for (let x = GAP; x <= lastX; x += STEP) {
      const next = cost({ x, y })
      const order = covers(next, bestCost)
      if (order < 0 || (order === 0 && next.far < bestCost.far)) {
        best = { x, y }
        bestCost = next
      }
    }
  const stays =
    held !== null && inside({ ...held, w, h }, viewport) && covers(cost(held), bestCost) <= 0
  return stays ? held : best
}
