import type { CaptureDistribution } from './capture-run.js'
import {
  type ArenaPixel,
  CAPTURE_ANCHOR_INSET,
  type CaptureOutcome,
  type CapturePlan,
  chainLines,
  guardZonesNear,
  pairLines,
  simulateCapture,
  type TerritoryMap,
  type TerritoryTeam,
} from './territory.js'

/**
 * A wall a lobby's host drew themselves, made into what the planner makes of its own walls, so the
 * lobby cuts it into legs and guards it the same way.
 */

export interface DrawnWallRequest {
  readonly map: TerritoryMap
  readonly team: TerritoryTeam
  /** The pixels the host drew, in any order; an editor's mask lists them row by row. */
  readonly drawn: readonly ArenaPixel[]
  /** Members who paint the wall or stand by in reserve, guards apart: `capturePainterCount`. */
  readonly painters: number
  readonly guards: number
  readonly distribution: CaptureDistribution
  /** The most pixels one leg holds. */
  readonly charges: number
  /** Cells each end reaches into the team's territory; `CAPTURE_ANCHOR_INSET` when unset. */
  readonly inset?: number
}

export interface DrawnWall extends CapturePlan {
  /**
   * The drawing's ends that reach the team's territory. With 2, the wall runs from anchor A to
   * anchor B and is painted in pairs from both, as the planner's are. With 1, it reaches out from
   * A alone, B's recess is empty, and its lines follow one another out from A (`chainLines`). With
   * 0, Wplace refuses all of it.
   */
  readonly anchors: 0 | 1 | 2
  /** Painting `lines` in slot order; `refused` counts the pixels Wplace would refuse. */
  readonly outcome: CaptureOutcome
}

const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const
const AROUND = [...SIDES, [1, 1], [1, -1], [-1, 1], [-1, -1]] as const

/**
 * The host's drawing as a wall from anchor A to anchor B, or out from A alone, with each anchor's
 * recess and the guards' zones, cut into legs as the lobby would cut it now and painted leg by leg.
 *
 * - A pencil steps diagonally, and Wplace takes a pixel only beside the team's territory, so a
 *   diagonal step gets the corner pixel between its two cells.
 * - The drawn pixels the team already holds cost nothing and are left out.
 * - The anchors are the two drawn pixels beside the territory furthest apart along the drawing,
 *   and A is the one `drawn` lists first. Pixels are ordered by how much nearer A they are than
 *   B, along the drawing, so a line reads from A to B and each pixel of a thicker stroke comes
 *   after one beside it nearer its own end.
 * - A drawing whose pixels beside the territory all lie nearer one end than the other, along it,
 *   has anchor A alone: the one of them furthest from the other end. Pixels are ordered by how far they are from A,
 *   so each comes after one beside it, and the legs follow one another out from A.
 * - Each anchor then reaches `inset` cells into the territory, through drawn cells first,
 *   else straight on, and each anchor's guards take the team's border cells nearest it.
 *
 * Whatever does not join up shows in `outcome.refused`: a drawing that touches the territory
 * nowhere, or falls apart.
 */
export const drawnWall = ({
  map,
  team,
  drawn,
  painters,
  guards,
  distribution,
  charges,
  inset = CAPTURE_ANCHOR_INSET,
}: DrawnWallRequest): DrawnWall => {
  const { size, owner } = map
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size
  const at = (x: number, y: number) => y * size + x
  const pixel = (cell: number): ArenaPixel => ({ x: cell % size, y: Math.floor(cell / size) })
  const ours = (cell: number) => owner[cell] === team
  const around = (cell: number, steps: readonly (readonly [number, number])[]) => {
    const { x, y } = pixel(cell)
    return steps.flatMap(([dx, dy]) => (inside(x + dx, y + dy) ? [at(x + dx, y + dy)] : []))
  }

  const marked = new Set<number>()
  for (const { x, y } of drawn) if (inside(x, y)) marked.add(at(x, y))
  for (const cell of [...marked]) {
    const { x, y } = pixel(cell)
    for (const [dx, dy] of AROUND.slice(SIDES.length)) {
      if (!inside(x + dx, y + dy) || !marked.has(at(x + dx, y + dy))) continue
      if (ours(cell) && ours(at(x + dx, y + dy))) continue
      const corners = [at(x + dx, y), at(x, y + dy)]
      if (!corners.some((corner) => marked.has(corner) || ours(corner)))
        marked.add(corners[0] as number)
    }
  }

  const paint = [...marked].filter((cell) => !ours(cell))
  const painted = new Set(paint)
  const distances = (from: number): Map<number, number> => {
    const distance = new Map([[from, 0]])
    const queue = [from]
    for (let next = 0; next < queue.length; next++) {
      const cell = queue[next] as number
      for (const side of around(cell, SIDES)) {
        if (!painted.has(side) || distance.has(side)) continue
        distance.set(side, (distance.get(cell) as number) + 1)
        queue.push(side)
      }
    }
    return distance
  }
  const touching = paint.filter((cell) => around(cell, SIDES).some(ours))
  const ends = touching.length > 0 ? touching : paint.slice(0, 1)
  const furthest = (distance: ReadonlyMap<number, number>, among = ends) =>
    among.reduce((best, cell) =>
      (distance.get(cell) ?? -1) > (distance.get(best) ?? -1) ? cell : best,
    )
  const first = ends[0]
  const one = first === undefined ? undefined : furthest(distances(first))
  const fromOne = one === undefined ? new Map<number, number>() : distances(one)
  const other = one === undefined ? undefined : furthest(fromOne)
  // The drawing's far end from `one`. It reaches the territory at both ends when the contact
  // furthest from `one` lies on the far end's half, so a corner of an end cap hanging past the
  // border leaves it two-ended.
  const far = one === undefined ? undefined : furthest(fromOne, paint)
  const fromFar = far === undefined ? new Map<number, number>() : distances(far)
  const farHalf = other !== undefined && (fromFar.get(other) ?? 0) <= (fromOne.get(other) ?? 0)
  const anchors = touching.length === 0 ? 0 : farHalf ? 2 : 1
  // The end listed first is A, so a line given in draw order reads the way it was drawn.
  const [a, b] =
    anchors === 1
      ? [furthest(fromFar), undefined]
      : one !== undefined && other !== undefined && paint.indexOf(other) < paint.indexOf(one)
        ? [other, one]
        : [one, other]
  const fromA = a === undefined ? new Map<number, number>() : distances(a)
  // Out from A alone, every pixel leans by its distance from A.
  const fromB = b === undefined ? null : distances(b)
  const order = paint
    .map((cell, index) => {
      const da = fromA.get(cell)
      const db = fromB === null ? 0 : fromB.get(cell)
      return {
        cell,
        index,
        da: da ?? 0,
        lean: da === undefined || db === undefined ? null : da - db,
      }
    })
    // Ties: nearer A first on A's half, nearer B last on B's. Pixels apart from the drawing go last.
    .sort(
      (p, q) =>
        Number(p.lean === null) - Number(q.lean === null) ||
        (p.lean ?? 0) - (q.lean ?? 0) ||
        ((p.lean ?? 0) <= 0 ? p.da - q.da : q.da - p.da) ||
        p.index - q.index,
    )
    .map(({ cell }) => cell)

  /** The team's cells an end reaches into, nearest first, none of them `taken` by the other end. */
  const recess = (
    end: number | undefined,
    next: number | undefined,
    taken: readonly number[] = [],
  ): number[] => {
    if (end === undefined) return []
    const cells: number[] = []
    let from = end
    let step = next === undefined ? null : end - next
    while (cells.length < inset) {
      const options = around(from, SIDES).filter(
        (cell) => ours(cell) && !cells.includes(cell) && !taken.includes(cell),
      )
      const chosen =
        options.find((cell) => marked.has(cell)) ??
        options.find((cell) => cell - from === step) ??
        options[0]
      if (chosen === undefined) break
      cells.push(chosen)
      step = chosen - from
      from = chosen
    }
    return cells
  }
  const recessA = recess(order[0], order[1])
  // B walks around A's recess, so where the two meet, each stays joined to its own end.
  const recessB = anchors === 1 ? [] : recess(order.at(-1), order.at(-2), recessA)
  const wall = [...recessA.reverse(), ...order, ...recessB].map(pixel)

  /** The team's border cells nearest an end, from the cells beside it, its recess first. */
  const near = (end: 0 | 1, cells: number): ArenaPixel[] => {
    const anchor = end === 0 ? order[0] : order.at(-1)
    if (anchor === undefined) return []
    const nearest = end === 0 ? recessA.at(-1) : recessB[0]
    const seeds = around(anchor, SIDES)
      .filter(ours)
      .sort((p, q) => Number(q === nearest) - Number(p === nearest))
    const border = (cell: number) => around(cell, SIDES).some((side) => !ours(side))
    const seen = new Set(seeds)
    const queue = [...seeds]
    for (let next = 0; next < queue.length && queue.length < cells; next++)
      for (const cell of around(queue[next] as number, AROUND)) {
        if (seen.has(cell) || !ours(cell) || !border(cell)) continue
        seen.add(cell)
        queue.push(cell)
      }
    return queue.slice(0, cells).map(pixel)
  }
  const guardZones = guardZonesNear(near, guards, size, anchors === 1 ? 1 : 2)

  // The lobby's own cut: a leg per painter, or the fewest that fit, and as many as the wall needs.
  const needed = Math.ceil(wall.length / charges)
  const legs = distribution === 'even' ? Math.max(painters, needed) : Math.max(1, needed)
  const lines = (anchors === 1 ? chainLines : pairLines)(wall, legs, charges)
  return {
    anchors,
    wall,
    recess: [recessA.length, recessB.length],
    lines,
    guardZones,
    outcome: simulateCapture(map, team, { lines }),
  }
}
