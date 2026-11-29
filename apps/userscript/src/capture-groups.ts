/** A pixel and the four it shares an edge with: Wplace takes a pixel that touches the territory. */
const REACH = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const

type Pixel = { readonly x: number; readonly y: number }

const touches = (pixels: readonly Pixel[], hit: (x: number, y: number) => boolean): boolean =>
  pixels.some(({ x, y }) => REACH.some(([dx, dy]) => hit(x + dx, y + dy)))

/**
 * Painters grouped by how far their drafts are from the team's territory, the way a flood fill
 * spreads: first everyone whose draft touches it, then everyone whose draft touches one of
 * theirs, and so on. Wplace takes only pixels that touch the team's territory, so each group can
 * paint once the group before it has. A painter whose draft reaches none, or who drafted nothing,
 * is in no group.
 */
export const reachGroups = (
  drafts: ReadonlyMap<string, readonly Pixel[]>,
  held: (x: number, y: number) => boolean,
): string[][] => {
  const groups: string[][] = []
  const grouped = new Set<string>()
  let reached = held
  for (;;) {
    const group = [...drafts]
      .filter(([id, pixels]) => !grouped.has(id) && touches(pixels, reached))
      .map(([id]) => id)
    if (group.length === 0) return groups
    groups.push(group)
    for (const id of group) grouped.add(id)
    const cells = new Set(
      group.flatMap((id) => (drafts.get(id) ?? []).map(({ x, y }) => `${x},${y}`)),
    )
    reached = (x, y) => cells.has(`${x},${y}`)
  }
}
