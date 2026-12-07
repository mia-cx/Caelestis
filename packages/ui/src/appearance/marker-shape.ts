/**
 * The geometry of a marker shape (docs/marker-styles.md), shared by the map's renderer and the
 * editor's previews so both draw the same outline. Pure maths, except `traceMarker`, which writes
 * into any canvas path.
 */

export type MarkerShape = 'polygon' | 'star' | 'cross' | 'sprite'

/** What a shape's outline is made of. Lengths are in the marker's unit. */
export interface MarkerGeometry {
  readonly shape: MarkerShape
  readonly sides: number
  readonly splitSize: boolean
  readonly size: number
  readonly width: number
  readonly height: number
  readonly points: number
  readonly outerRadius: number
  readonly innerRadius: number
  readonly arms: number
  readonly length: number
  readonly thickness: number
  readonly outerRounding: number
  readonly innerRounding: number
  readonly rotation: number
}

/** One corner of a shape's outline: outer (convex) or inner (concave). */
export interface Corner {
  readonly x: number
  readonly y: number
  readonly inner: boolean
}

/** A regular polygon's corners on the unit circle, pointing up; an even one sits flat on its base. */
export const polygonCorners = (sides: number): readonly (readonly [number, number])[] => {
  const turn = sides % 2 === 0 ? Math.PI / sides : 0
  return Array.from({ length: sides }, (_, i) => {
    const angle = Math.PI / 2 + turn + ((2 * Math.PI) / sides) * i
    return [Math.cos(angle), -Math.sin(angle)] as const
  })
}

/** The width and height of that polygon's box. */
export const polygonBox = (sides: number): readonly [number, number] => {
  const corners = polygonCorners(sides)
  const xs = corners.map(([x]) => x)
  const ys = corners.map(([, y]) => y)
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
}

/**
 * The shape's corners, centred on the origin and unrotated, with `px` output units per marker
 * unit. A sprite has none.
 */
export const markerCorners = (style: MarkerGeometry, px: number): Corner[] => {
  const corners: Corner[] = []
  switch (style.shape) {
    case 'sprite':
      return corners
    case 'cross': {
      const step = (2 * Math.PI) / style.arms
      const half = (Math.min(style.thickness, style.length) * px) / 2
      const end = (style.length * px) / 2
      for (let arm = 0; arm < style.arms; arm++) {
        const angle = -Math.PI / 2 + arm * step
        const dx = Math.cos(angle)
        const dy = Math.sin(angle)
        corners.push({ x: dx * end + dy * half, y: dy * end - dx * half, inner: false })
        corners.push({ x: dx * end - dy * half, y: dy * end + dx * half, inner: false })
        // Two arms meet in a straight line, so their "inner corner" is the midpoint of a flat side.
        const between = angle + step / 2
        const reach = half / Math.sin(step / 2)
        corners.push({ x: Math.cos(between) * reach, y: Math.sin(between) * reach, inner: true })
      }
      return corners
    }
    case 'star': {
      const outer = style.outerRadius * px
      // An inner radius past the outer one is drawn at the outer one.
      const inner = Math.min(style.innerRadius, style.outerRadius) * px
      for (let i = 0; i < style.points * 2; i++) {
        const angle = -Math.PI / 2 + (Math.PI / style.points) * i
        const radius = i % 2 === 1 ? inner : outer
        corners.push({
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius,
          inner: i % 2 === 1,
        })
      }
      return corners
    }
    case 'polygon': {
      // Size scales evenly until the longer side of the unrotated box reaches it, so the sides stay
      // equal and a square fills its pixel at 1 art pixel. Only a split width and height stretch it.
      const [boxWidth, boxHeight] = polygonBox(style.sides)
      const even = (style.size * px) / Math.max(boxWidth, boxHeight)
      const sx = style.splitSize ? (style.width * px) / boxWidth : even
      const sy = style.splitSize ? (style.height * px) / boxHeight : even
      for (const [x, y] of polygonCorners(style.sides))
        corners.push({ x: x * sx, y: y * sy, inner: false })
      return corners
    }
  }
}

/** The path operations `traceMarker` uses, which both `Path2D` and a 2D context offer. */
export interface PathSink {
  moveTo(x: number, y: number): void
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void
  closePath(): void
}

/**
 * Trace the shape into `path`, each corner rounded by its radius, or as far as it can go before
 * its arcs meet: half the shorter neighbouring edge times the tangent of half the corner's angle.
 */
export const traceMarker = (path: PathSink, style: MarkerGeometry, px: number): void => {
  const corners = markerCorners(style, px)
  const count = corners.length
  if (count === 0) return
  const mid = (a: Corner, b: Corner): [number, number] => [(a.x + b.x) / 2, (a.y + b.y) / 2]
  const last = corners[count - 1] as Corner
  path.moveTo(...mid(last, corners[0] as Corner))
  for (let i = 0; i < count; i++) {
    const previous = corners[(i - 1 + count) % count] as Corner
    const corner = corners[i] as Corner
    const next = corners[(i + 1) % count] as Corner
    const ux = previous.x - corner.x
    const uy = previous.y - corner.y
    const vx = next.x - corner.x
    const vy = next.y - corner.y
    const lu = Math.hypot(ux, uy)
    const lv = Math.hypot(vx, vy)
    const angle = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv || 1))))
    const most = angle > Math.PI - 1e-3 ? 0 : (Math.min(lu, lv) / 2) * Math.tan(angle / 2)
    const wanted = (corner.inner ? style.innerRounding : style.outerRounding) * px
    path.arcTo(corner.x, corner.y, ...mid(corner, next), Math.max(0, Math.min(most, wanted)))
  }
  path.closePath()
}

/** How far the shape reaches from its centre, unrotated, in marker units. */
export const markerReach = (style: MarkerGeometry): number => {
  if (style.shape === 'sprite') return (style.size / 2) * Math.SQRT2
  return markerCorners(style, 1).reduce((most, { x, y }) => Math.max(most, Math.hypot(x, y)), 0)
}

/** How many of a shape's corners repeat around it, which is how often a turn looks the same. */
const repeats = (style: Pick<MarkerGeometry, 'shape' | 'sides' | 'points' | 'arms'>): number => {
  switch (style.shape) {
    case 'sprite':
      return 1
    case 'star':
      return style.points
    case 'cross':
      return style.arms
    case 'polygon':
      return style.sides
  }
}

/** Degrees after which the shape looks the same again, so turning further adds nothing. */
export const markerSymmetry = (
  style: Pick<MarkerGeometry, 'shape' | 'sides' | 'points' | 'arms'>,
): number => Math.round((360 / repeats(style)) * 100) / 100

/** The furthest a shape turns either way: half its symmetry, in whole degrees so 0 stays a stop. */
export const rotationLimit = (
  style: Pick<MarkerGeometry, 'shape' | 'sides' | 'points' | 'arms'>,
): number => Math.floor(markerSymmetry(style) / 2)

/** Whether the shape has concave corners for Inner corners to round. A polygon never does. */
export const hasInnerCorners = (style: Pick<MarkerGeometry, 'shape' | 'arms'>): boolean =>
  style.shape === 'star' || (style.shape === 'cross' && style.arms > 2)
