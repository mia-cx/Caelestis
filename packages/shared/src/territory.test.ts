import { describe, expect, it } from 'vitest'
import {
  type ArenaPixel,
  arenaToWorld,
  borderBoxPlanner,
  CAPTURE_ANCHOR_INSET,
  CAPTURE_PLAN_MODES,
  type CapturePlan,
  type CapturePlanMode,
  chamferWall,
  NO_TEAM,
  pairLines,
  simulateCapture,
  type TerritoryMap,
  worldToArena,
} from './territory.js'

const GREEN = 2
const SIZE = 40

/** Green holds the bottom-right quadrant of a small arena, as it starts in the real one. */
const quadrantMap = (): TerritoryMap => {
  const owner = new Uint8Array(SIZE * SIZE).fill(NO_TEAM)
  for (let y = SIZE / 2; y < SIZE; y++)
    for (let x = SIZE / 2; x < SIZE; x++) owner[y * SIZE + x] = GREEN
  return { size: SIZE, owner }
}

const run = (...points: [number, number][]): ArenaPixel[] => points.map(([x, y]) => ({ x, y }))

describe('simulateCapture', () => {
  it('refuses a pixel that touches the team only diagonally', () => {
    const outcome = simulateCapture(quadrantMap(), GREEN, { lines: [run([19, 19])] })
    expect(outcome).toMatchObject({ painted: 0, refused: 1, gained: 0 })
  })

  it('takes the area a wall encloses against the team', () => {
    // A 3x3 hook out of green's top edge encloses the one pixel between it and the border.
    const wall = run([20, 19], [20, 18], [20, 17], [21, 17], [22, 17], [22, 18], [22, 19])
    const outcome = simulateCapture(quadrantMap(), GREEN, { lines: [wall] })
    expect(outcome).toMatchObject({ painted: 7, refused: 0, gained: 9 })
  })

  it('leaves an area open where it touches the arena edge, which is no wall', () => {
    // The same hook against the right edge, open on that side.
    const wall = run([38, 19], [38, 18], [38, 17], [39, 17])
    const outcome = simulateCapture(quadrantMap(), GREEN, { lines: [wall] })
    expect(outcome.gained).toBe(4)
  })
})

/** A map of `size` where Green holds the cells `own` picks. */
const greenWhere = (size: number, own: (x: number, y: number) => boolean): TerritoryMap => {
  const owner = new Uint8Array(size * size).fill(NO_TEAM)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (own(x, y)) owner[y * size + x] = GREEN
  return { size, owner }
}

/**
 * Each guard's zone is the team's own cells, starting beside the first pixel its anchor's painter
 * places: past the recess, in line 1 for anchor A and line 2 for anchor B.
 */
const expectZonesBesideAnchors = (map: TerritoryMap, plan: CapturePlan): void => {
  plan.guardZones.forEach((zone, k) => {
    const start = plan.lines[k % 2]?.[CAPTURE_ANCHOR_INSET] as ArenaPixel
    const first = zone[0] as ArenaPixel
    expect(Math.abs(first.x - start.x) + Math.abs(first.y - start.y)).toBe(1)
    for (const { x, y } of zone) expect(map.owner[y * map.size + x]).toBe(GREEN)
  })
}

describe('borderBoxPlanner', () => {
  it('ends each leg on the border at its own line, spending the whole budget on a stepped border', () => {
    // Green's top border drops from y 70 to y 120 at x 100.
    const map = greenWhere(200, (x, y) => y >= (x < 100 ? 70 : 120))
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 2, charges: 60 })
    if (plan === undefined) throw new Error('Expected a plan')
    const outcome = simulateCapture(map, GREEN, plan)
    // The whole budget, both ends' recesses held already.
    expect(plan.lines.flat()).toHaveLength(120)
    expect(outcome).toMatchObject({ painted: 120 - 2 * CAPTURE_ANCHOR_INSET, refused: 0 })
    // Legs that end on one line put both anchors on one row or column; these share neither.
    const [a, b] = plan.lines.map((line) => line[CAPTURE_ANCHOR_INSET] as ArenaPixel)
    if (a === undefined || b === undefined) throw new Error('Expected two lines')
    expect(a.x === b.x || a.y === b.y).toBe(false)
    // A box with equal legs L and far side W, 2L + W = budget, wins at most budget² / 8 plus its
    // own pixels: 15 per pixel here.
    expect(outcome.gained / outcome.painted).toBeGreaterThan(114 / 8 + 1)
    expectZonesBesideAnchors(map, plan)
  })

  it('reaches into the territory at each anchor, so a cut there is the anchor painter’s to repaint', () => {
    const map = greenWhere(200, (_, y) => y >= 100)
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60 })
    if (plan === undefined) throw new Error('Expected a plan')
    const [lineA] = plan.lines
    if (lineA === undefined) throw new Error('Expected a line')
    for (const { x, y } of lineA.slice(0, CAPTURE_ANCHOR_INSET))
      expect(map.owner[y * 200 + x]).toBe(GREEN)
    // An enemy takes the border pixel the first pixel painted from anchor A was to touch.
    const cut = lineA[CAPTURE_ANCHOR_INSET - 1] as ArenaPixel
    const bitten = { size: 200, owner: map.owner.slice() }
    bitten.owner[cut.y * 200 + cut.x] = NO_TEAM
    // Without the recess, that pixel touches nothing; with it, the painter paints the cut back first.
    const bare = { lines: [lineA.slice(CAPTURE_ANCHOR_INSET, CAPTURE_ANCHOR_INSET + 1)] }
    expect(simulateCapture(bitten, GREEN, bare).refused).toBe(1)
    expect(simulateCapture(bitten, GREEN, plan)).toMatchObject({ refused: 0 })
    expect(simulateCapture(bitten, GREEN, plan).gained).toBeGreaterThan(0)
  })

  it.each([0, 8])(
    'reaches %i cells in at each anchor and pays for them from the budget',
    (inset) => {
      const map = greenWhere(200, (x, y) => y >= (x < 100 ? 70 : 120))
      const [plan] = borderBoxPlanner({
        map,
        team: GREEN,
        painters: 2,
        guards: 0,
        charges: 60,
        inset,
      })
      if (plan === undefined) throw new Error('Expected a plan')
      const green = ({ x, y }: ArenaPixel) => map.owner[y * 200 + x] === GREEN
      // Each first line starts with exactly `inset` of Green's cells, then paints.
      for (const line of plan.lines.slice(0, 2)) {
        expect(line.slice(0, inset).every(green)).toBe(true)
        expect(green(line[inset] as ArenaPixel)).toBe(false)
      }
      expect(simulateCapture(map, GREEN, plan)).toMatchObject({
        painted: 120 - 2 * inset,
        refused: 0,
      })
    },
  )

  it('gives each of many guards their own zone, alternating between the anchors', () => {
    const map = greenWhere(200, (x, y) => y >= (x < 100 ? 70 : 120))
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 5, charges: 60 })
    if (plan === undefined) throw new Error('Expected a plan')
    const anchors = plan.lines.map((line) => line[0] as ArenaPixel)
    const near = (pixel: ArenaPixel, anchor: ArenaPixel | undefined) =>
      anchor === undefined ? Infinity : Math.abs(pixel.x - anchor.x) + Math.abs(pixel.y - anchor.y)
    expect(plan.guardZones).toHaveLength(5)
    const cells = plan.guardZones.flat().map(({ x, y }) => y * 200 + x)
    expect(new Set(cells).size).toBe(cells.length)
    plan.guardZones.forEach((zone, k) => {
      expect(zone.length).toBeGreaterThan(0)
      expect(zone.length).toBeLessThanOrEqual(60)
      // Guards 0, 2 and 4 hold anchor A; 1 and 3 hold B.
      const [own, other] = k % 2 === 0 ? anchors : [...anchors].reverse()
      for (const pixel of zone) {
        expect(map.owner[pixel.y * 200 + pixel.x]).toBe(GREEN)
        expect(near(pixel, own)).toBeLessThan(near(pixel, other))
      }
    })
  })

  it('gives both anchors guard cells where their strips share a short flat front', () => {
    const map = greenWhere(200, (_, y) => y >= 100)
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 16, charges: 30 })
    if (plan === undefined) throw new Error('Expected a plan')
    const anchorCells = (side: 0 | 1) =>
      plan.guardZones.filter((_, k) => k % 2 === side).flat().length
    expect(anchorCells(0)).toBeGreaterThan(0)
    expect(anchorCells(1)).toBeGreaterThan(0)
    const cells = plan.guardZones.flat().map(({ x, y }) => y * 200 + x)
    expect(new Set(cells).size).toBe(cells.length)
  })

  it('keeps the whole wall within the budget when a chamfer would cost more', () => {
    // A thin Green arm reaches up from the base and along row 37, so a chamfered corner would
    // trade the arm's cells for ones to paint.
    const map = greenWhere(
      160,
      (x, y) =>
        y >= 65 ||
        (y === 37 && x >= 42 && x <= 60) ||
        (y >= 38 &&
          y <= 64 &&
          (x === 42 - Math.floor((y - 37) / 3) || x === 42 - Math.floor((y - 38) / 3))),
    )
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60 })
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans) {
      // Two painters' charges pay for every pixel of the wall.
      expect(plan.lines.flat().length).toBeLessThanOrEqual(2 * 60)
      const outcome = simulateCapture(map, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.gained).toBeGreaterThan(outcome.painted)
    }
  })

  it('plans a wall the group can place in pairs from both anchors, which closes', () => {
    const map = quadrantMap()
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 2, charges: 15 })
    if (plan === undefined) throw new Error('Expected a plan')
    expect(plan.lines).toHaveLength(2)
    for (const line of plan.lines) expect(line.length).toBeLessThanOrEqual(15)
    const outcome = simulateCapture(map, GREEN, plan)
    expect(outcome.refused).toBe(0)
    expect(outcome.gained).toBeGreaterThan(outcome.painted)
    // Both first lines start against green: the pair paints at the same moment.
    for (const line of plan.lines)
      expect(simulateCapture(map, GREEN, { lines: [line.slice(0, 1)] }).refused).toBe(0)
    // Each guard's zone is green's own cells past one anchor.
    expect(plan.guardZones).toHaveLength(2)
    for (const zone of plan.guardZones)
      for (const { x, y } of zone) expect(map.owner[y * SIZE + x]).toBe(GREEN)
  })

  it('reaches the arena edge across specks of the team on a ragged border', () => {
    const map = quadrantMap()
    for (const x of [15, 17]) map.owner[(SIZE - 1) * SIZE + x] = GREEN
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 15 })
    if (plan === undefined) throw new Error('Expected a plan')
    expect(plan.lines.flat().some(({ y }) => y === SIZE - 1)).toBe(true)
    // The specks are not painted again: past the anchors' recesses, every cell is still to paint.
    plan.lines.forEach((line, k) => {
      for (const { x, y } of line.slice(k < 2 ? CAPTURE_ANCHOR_INSET : 0))
        expect(map.owner[y * SIZE + x]).not.toBe(GREEN)
    })
    expect(simulateCapture(map, GREEN, plan).refused).toBe(0)
  })

  it('proposes only walls around the focus pixel', () => {
    const request = {
      map: quadrantMap(),
      team: GREEN,
      painters: 2,
      guards: 0,
      charges: 15,
    } as const
    const focus = { x: 30, y: 17 }
    const plans = borderBoxPlanner({ ...request, focus })
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans) {
      const cells = plan.lines.flat()
      const xs = cells.map(({ x }) => x)
      const ys = cells.map(({ y }) => y)
      expect(focus.x).toBeGreaterThanOrEqual(Math.min(...xs))
      expect(focus.x).toBeLessThanOrEqual(Math.max(...xs))
      expect(focus.y).toBeGreaterThanOrEqual(Math.min(...ys))
      expect(focus.y).toBeLessThanOrEqual(Math.max(...ys))
    }
    expect(borderBoxPlanner({ ...request, focus: { x: 2, y: 2 } })).toEqual([])
  })

  it('plans around the view centre, which falls between pixels', () => {
    const world = arenaToWorld({ x: 30, y: 17 })
    const focus = worldToArena({ x: world.x + 0.4, y: world.y + 0.6 })
    if (focus === null) throw new Error('Expected the centre inside the arena')
    const request = {
      map: quadrantMap(),
      team: GREEN,
      painters: 1,
      guards: 1,
      charges: 60,
    } as const
    expect(borderBoxPlanner({ ...request, focus })).toEqual(
      borderBoxPlanner({ ...request, focus: { x: 30, y: 17 } }),
    )
    expect(borderBoxPlanner({ ...request, focus }).length).toBeGreaterThan(0)
  })

  it('skips a wall whose chamfered corner cuts the focus out', () => {
    const map = greenWhere(180, (_, y) => y >= 90)
    const focus = { x: 40, y: 54 }
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60, focus })
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans)
      expect(simulateCapture(map, GREEN, plan).map.owner[focus.y * 180 + focus.x]).toBe(GREEN)
  })

  /** Every plan paints without refusals and leaves `focus` the team's. */
  const expectHeld = (map: TerritoryMap, focus: ArenaPixel, plans: readonly CapturePlan[]) => {
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans) {
      const outcome = simulateCapture(map, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.gained).toBeGreaterThan(outcome.painted)
      expect(outcome.map.owner[focus.y * map.size + focus.x]).toBe(GREEN)
    }
  }

  it('proposes a wall that paints the focus itself, also on the arena edge', () => {
    const map = greenWhere(200, (x, y) => x >= 100 && y >= 100)
    const focus = { x: 199, y: 90 }
    expectHeld(
      map,
      focus,
      borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60, focus }),
    )
  })

  it('falls back to an overlapping wall when the best estimate leaks', () => {
    // A shelf at y 40 to 47 overhangs open ground, so a leg that stops on it leaves a way out.
    const map = greenWhere(
      160,
      (x, y) => y >= 110 || (x >= 150 && y >= 40) || (x >= 45 && y >= 40 && y < 48),
    )
    const focus = { x: 48, y: 29 }
    expectHeld(
      map,
      focus,
      borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60, focus }),
    )
  })

  /** A map of `size` where Green holds these inclusive `[x0, y0, x1, y1]` rectangles. */
  const greenRects = (size: number, rects: readonly (readonly number[])[]) =>
    greenWhere(size, (x, y) =>
      rects.some(([x0 = 0, y0 = 0, x1 = 0, y1 = 0]) => x >= x0 && x <= x1 && y >= y0 && y <= y1),
    )

  /** The cells, by index, that `plan` takes for Green. */
  const enclosed = (map: TerritoryMap, plan: CapturePlan): ReadonlySet<number> => {
    const after = simulateCapture(map, GREEN, plan).map.owner
    const cells = new Set<number>()
    after.forEach((owner, at) => {
      if (owner === GREEN && map.owner[at] !== GREEN) cells.add(at)
    })
    return cells
  }
  const disjoint = (a: ReadonlySet<number>, b: ReadonlySet<number>) =>
    ![...a].some((at) => b.has(at))

  it('checks other stretches of border when one leaks on every try', () => {
    // A pillar hangs from y 7 to the base beside an overhang: many walls against it leak.
    const map = greenRects(160, [
      [0, 122, 159, 159],
      [141, 93, 159, 159],
      [68, 93, 141, 108],
      [41, 7, 49, 122],
    ])
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 0, charges: 60 })
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans) {
      const outcome = simulateCapture(map, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.gained).toBeGreaterThan(outcome.painted)
    }
  })

  it('ranks overlapping walls from different facings by what they enclose', () => {
    const map = greenRects(160, [
      [0, 140, 159, 159],
      [95, 77, 159, 159],
      [76, 23, 91, 140],
      [6, 77, 95, 105],
    ])
    const [plan] = borderBoxPlanner({ map, team: GREEN, painters: 4, guards: 0, charges: 60 })
    if (plan === undefined) throw new Error('Expected a plan')
    // A wall facing another way encloses 8,581 here; one found first encloses 5,683.
    expect(simulateCapture(map, GREEN, plan).gained).toBeGreaterThanOrEqual(8581)
  })

  it('still proposes a wall whose overlapping rival loses to a wall on another facing', () => {
    // A top-facing wall over x 0 to 45 loses to a left-facing one from x 43; the top-facing wall
    // over x 0 to 42 overlaps neither and is still worth proposing.
    const map = greenRects(160, [
      [0, 111, 159, 159],
      [135, 0, 159, 131],
    ])
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 3, guards: 0, charges: 60 })
    for (const plan of plans) {
      const outcome = simulateCapture(map, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.gained).toBeGreaterThan(outcome.painted)
    }
    const [best, ...rest] = plans.map((plan) => enclosed(map, plan))
    if (best === undefined) throw new Error('Expected a plan')
    // The top-facing wall left of the winner takes ground the winner doesn't.
    const left = rest.find((cells) => [...cells].every((at) => at % 160 <= 45))
    expect(left?.size).toBeGreaterThan(0)
    expect(disjoint(best, left ?? new Set())).toBe(true)
  })

  it('gives a wall apart from the first one a fill before more copies of the first', () => {
    // Two overlapping blocks stand on the base; most good walls crowd one notch between them.
    const map = greenRects(160, [
      [0, 107, 159, 159],
      [32, 27, 100, 114],
      [64, 12, 126, 97],
    ])
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 4, guards: 0, charges: 60 })
    for (const plan of plans) {
      const outcome = simulateCapture(map, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.gained).toBeGreaterThan(outcome.painted)
    }
    const [first, second] = plans.map((plan) => enclosed(map, plan))
    expect(second?.size).toBeGreaterThan(0)
    expect(disjoint(first ?? new Set(), second ?? new Set())).toBe(true)
  })

  it('fills the waiting walls best estimate first, so a focused wall keeps its strongest form', () => {
    const map = greenRects(175, [
      [0, 134, 174, 174],
      [154, 45, 174, 86],
      [169, 45, 174, 134],
    ])
    const focus = { x: 39, y: 68 }
    const [plan] = borderBoxPlanner({
      map,
      team: GREEN,
      painters: 5,
      guards: 0,
      charges: 60,
      focus,
    })
    if (plan === undefined) throw new Error('Expected a plan')
    const outcome = simulateCapture(map, GREEN, plan)
    expect(outcome.refused).toBe(0)
    // Filled in round order, a weaker wall took the last fill and gained only 5,160.
    expect(outcome.gained).toBeGreaterThanOrEqual(17195)
  })

  it("starts each guard's zone beside the first pixel its painter places, on a slope", () => {
    const map = greenWhere(200, (x, y) => y >= 25 + x)
    const plans = borderBoxPlanner({ map, team: GREEN, painters: 2, guards: 2, charges: 60 })
    expect(plans.length).toBeGreaterThan(0)
    for (const plan of plans) expectZonesBesideAnchors(map, plan)
  })

  it('returns nothing when the budget cannot close any box', () => {
    expect(
      borderBoxPlanner({ map: quadrantMap(), team: GREEN, painters: 1, guards: 0, charges: 2 }),
    ).toEqual([])
  })
})

describe('borderBoxPlanner modes', () => {
  // Green's straight top border at y 100, open ground in front of it.
  const map = greenWhere(200, (_, y) => y >= 100)
  const request = { map, team: GREEN, painters: 6, guards: 0, charges: 60 } as const
  const best = (mode: CapturePlanMode): CapturePlan => {
    const [plan] = borderBoxPlanner({ ...request, mode })
    if (plan === undefined) throw new Error(`Expected a ${mode} plan`)
    return plan
  }

  /** The least the plan keeps when an enemy takes any one pixel of its far side before it closes. */
  const keptAfterOneCut = (plan: CapturePlan): number => {
    const far = Math.min(...plan.wall.map(({ y }) => y))
    const farSide = plan.wall.filter(({ y }) => y === far)
    expect(farSide.length).toBeGreaterThan(0)
    return Math.min(...farSide.map((cut) => simulateCapture(map, GREEN, plan, [cut]).gained))
  }

  it('gains at least as much with max capture as balanced, from the same budget', () => {
    const max = simulateCapture(map, GREEN, best('max-capture'))
    const balanced = simulateCapture(map, GREEN, best('balanced'))
    expect(max.refused).toBe(0)
    expect(max.gained).toBeGreaterThanOrEqual(balanced.gained)
    expect(max.painted).toBeLessThanOrEqual(6 * 60)
  })

  it('keeps more territory with safe than balanced when one cut opens the far side', () => {
    const safe = best('safe')
    const balanced = best('balanced')
    const painted = simulateCapture(map, GREEN, safe)
    expect(painted.refused).toBe(0)
    expect(painted.painted).toBeLessThanOrEqual(6 * 60)
    // A cut anywhere on balanced's far side opens the whole claim; safe loses at most two sections.
    expect(keptAfterOneCut(safe)).toBeGreaterThan(keptAfterOneCut(balanced) * 4)
  })

  /**
   * Every safe plan around `focus` keeps at least a quarter of its enclosed ground whichever one
   * pixel an enemy cuts before it closes.
   */
  const expectEveryCutLeavesGround = (map: TerritoryMap, focus: ArenaPixel, painters = 1) => {
    const plans = borderBoxPlanner({
      map,
      team: GREEN,
      painters,
      guards: 0,
      charges: 60,
      focus,
      mode: 'safe',
    })
    for (const plan of plans) {
      const { painted, gained } = simulateCapture(map, GREEN, plan)
      const toPaint = plan.wall.filter(({ x, y }) => map.owner[y * map.size + x] !== GREEN)
      // What stays enclosed beyond the wall, which loses the one cut pixel.
      const kept = toPaint.map(
        (cut) => simulateCapture(map, GREEN, plan, [cut]).gained - (painted - 1),
      )
      expect(Math.min(...kept)).toBeGreaterThanOrEqual((gained - painted) / 4)
    }
    return plans
  }

  it('checks every safe wall it could propose, finding one that ranks twentieth in a notch', () => {
    // A notch eleven columns wide and 61 deep in Green's border: the first safe wall that
    // survives every single cut comes twentieth by enclosure.
    const notch = greenWhere(150, (x, y) => y >= (x >= 88 && x <= 98 ? 131 : 70))
    expect(expectEveryCutLeavesGround(notch, { x: 98, y: 103 }, 2).length).toBeGreaterThan(0)
  })

  it('tries narrower safe walls when every wall of the usual widths fails the cut check', () => {
    // A spur of Green's and a deep notch near the focus: walls of the usual widths close but
    // one cut opens them, and a narrow wall beside the spur survives.
    const start = (x: number) => (x >= 26 && x <= 33 ? 1 : x === 41 ? 35 : 7)
    const notched = greenWhere(60, (x, y) => y >= start(x))
    const plans = expectEveryCutLeavesGround(notched, { x: 25, y: 2 })
    expect(plans.length).toBeGreaterThan(0)
  })

  it('measures the quarter against the whole claim, a sealed pocket past the wall’s box included', () => {
    // A chamber under Green's border, joined to the open ground by a three-pixel channel: a wall
    // across the channel's mouth seals the chamber too, so a cut there loses far more than the
    // ground near the wall.
    const chamber = greenWhere(300, (_, y) => y >= 120)
    const give = (x0: number, x1: number, y0: number, y1: number, owner: number) => {
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) chamber.owner[y * 300 + x] = owner
    }
    give(4, 200, 132, 172, NO_TEAM)
    give(12, 14, 120, 132, NO_TEAM)
    give(12, 14, 135, 172, GREEN)
    expect(expectEveryCutLeavesGround(chamber, { x: 12, y: 114 }, 2).length).toBeGreaterThan(0)
  })

  it('proposes no safe wall whose worst cut keeps under a quarter of the claim', () => {
    // A deep pocket under one stretch of Green's border makes one section far larger than the
    // others: a cut beside it opens most of the claim, though a sliver stays.
    const pocket = greenWhere(200, (x, y) => y >= (x >= 60 && x < 80 ? 190 : 96))
    expectEveryCutLeavesGround(pocket, { x: 62, y: 93 }, 3)
  })

  it('proposes no safe wall that one cut loses whole, in an inlet too narrow to split', () => {
    const inlet = greenWhere(60, (x, y) => y >= (x >= 28 && x <= 30 ? 13 : 1))
    expectEveryCutLeavesGround(inlet, { x: 29, y: 6 })
  })

  it('proposes no safe wall that one cut loses whole, where two inlets meet at one pixel', () => {
    // Two narrow inlets either side of a one-pixel spur of Green's, with Blue along the top
    // edge: the far side caps the spur, so a cut there opens both inlets at once.
    const depth = (x: number) =>
      x === 29 ? 2 : x >= 27 && x <= 32 ? 21 : x >= 22 && x <= 36 ? 9 : 25
    const inlets = greenWhere(60, (x, y) => y >= depth(x))
    for (let x = 0; x <= 29; x++) inlets.owner[x] = 0
    expectEveryCutLeavesGround(inlets, { x: 28, y: 11 })
  })

  it('finds a wall on a frontage narrower than the budget, in every mode', () => {
    // Green holds a 90 px wide corner of the arena; 16 painters could pay for a far wider wall.
    const size = 400
    const corner = greenWhere(size, (x, y) => x >= 310 && y >= 290)
    const focus = { x: 370, y: 270 }
    for (const mode of CAPTURE_PLAN_MODES) {
      const [plan] = borderBoxPlanner({
        map: corner,
        team: GREEN,
        painters: 16,
        guards: 0,
        charges: 60,
        focus,
        mode,
      })
      if (plan === undefined) throw new Error(`Expected a ${mode} plan`)
      const outcome = simulateCapture(corner, GREEN, plan)
      expect(outcome.refused).toBe(0)
      expect(outcome.map.owner[focus.y * size + focus.x]).toBe(GREEN)
    }
  })

  it('paints a safe wall in order however the lobby cuts it into legs', () => {
    const { wall } = best('safe')
    for (const legs of [1, 2, 3, 6, 9]) {
      const lines = pairLines(wall, legs, wall.length)
      expect(simulateCapture(map, GREEN, { lines }).refused).toBe(0)
    }
  })
})

describe('chamferWall', () => {
  // Up 30 cells, then right 30, well away from the arena edge.
  const corner: ArenaPixel[] = [
    ...Array.from({ length: 31 }, (_, i) => ({ x: 50, y: 100 - i })),
    ...Array.from({ length: 30 }, (_, i) => ({ x: 51 + i, y: 70 })),
  ]

  it('turns an exposed corner into a 45 degree staircase with the same pixel count', () => {
    const wall = chamferWall(corner, 200)
    expect(wall).toHaveLength(corner.length)
    expect(wall).not.toContainEqual({ x: 50, y: 70 })
    expect(wall[0]).toEqual(corner[0])
    expect(wall.at(-1)).toEqual(corner.at(-1))
    for (let i = 1; i < wall.length; i++) {
      const a = wall[i - 1] as ArenaPixel
      const b = wall[i] as ArenaPixel
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1)
    }
  })

  it('leaves a corner on the arena edge square, since only one side can reach it', () => {
    const onEdge = corner.map(({ x, y }) => ({ x: x - 50, y }))
    expect(chamferWall(onEdge, 200)).toEqual(onEdge)
  })
})

describe('pairLines', () => {
  const wall = Array.from({ length: 130 }, (_, x) => ({ x, y: 0 }))

  it('shares a short wall evenly, at most the charges each', () => {
    expect(pairLines(wall, 4, 60).map((line) => line.length)).toEqual([33, 33, 32, 32])
    expect(pairLines(wall.slice(0, 3), 4, 60).map((line) => line.length)).toEqual([1, 1, 1, 0])
    // The remainder goes one pixel at a time, so nobody is left out of a wall they could share.
    expect(pairLines(wall.slice(0, 17), 16, 60).map((line) => line.length)).toEqual([
      2,
      ...Array<number>(15).fill(1),
    ])
  })
})
