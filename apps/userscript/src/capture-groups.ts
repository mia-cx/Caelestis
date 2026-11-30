/** A pixel and the four it shares an edge with: Wplace takes a pixel that touches the territory. */
const REACH = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const

type Pixel = { readonly x: number; readonly y: number }

const key = ({ x, y }: Pixel): string => `${x},${y}`

/** A draft's pieces: its pixels joined edge to edge, each piece as its pixels. */
const pieces = (pixels: readonly Pixel[]): Pixel[][] => {
  const left = new Map(pixels.map((pixel) => [key(pixel), pixel]))
  const found: Pixel[][] = []
  for (const start of pixels) {
    if (!left.delete(key(start))) continue
    const piece = [start]
    for (let at = 0; at < piece.length; at++) {
      const { x, y } = piece[at] as Pixel
      for (const [dx, dy] of REACH) {
        const next = left.get(key({ x: x + dx, y: y + dy }))
        if (next === undefined) continue
        left.delete(key(next))
        piece.push(next)
      }
    }
    found.push(piece)
  }
  return found
}

/**
 * Painters grouped by how far their drafts are from the team's territory, the way a flood fill
 * spreads: first everyone whose draft touches it, then everyone whose draft touches what the
 * first group painted, and so on. Wplace takes only pixels that touch the team's territory, so
 * each group can paint once the group before it has. Only the pieces of a draft that touch what
 * was reached carry the fill on: a piece cut off from it is refused when its painter paints. A
 * painter whose draft reaches nothing, or who drafted nothing, is in no group.
 */
export const reachGroups = (
  drafts: ReadonlyMap<string, readonly Pixel[]>,
  held: (x: number, y: number) => boolean,
): string[][] => {
  const split = new Map([...drafts].map(([id, pixels]) => [id, pieces(pixels)]))
  const reached = new Set<string>()
  const touches = (piece: readonly Pixel[]) =>
    piece.some(({ x, y }) =>
      REACH.some(([dx, dy]) => held(x + dx, y + dy) || reached.has(key({ x: x + dx, y: y + dy }))),
    )
  const groups: string[][] = []
  for (;;) {
    // Measured against what earlier groups reached: painters in one group paint at once.
    const step = [...split].flatMap(([id, parts]) => {
      const painted = parts.filter(touches)
      return painted.length === 0 ? [] : [{ id, painted }]
    })
    if (step.length === 0) return groups
    groups.push(step.map(({ id }) => id))
    for (const { id, painted } of step) {
      split.delete(id)
      for (const pixel of painted.flat()) reached.add(key(pixel))
    }
  }
}
