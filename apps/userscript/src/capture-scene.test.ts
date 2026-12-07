import {
  arenaToWorld,
  borderBoxPlanner,
  CAPTURE_ANCHOR_INSET,
  type CaptureRun,
  GUARD_MARGIN,
  NO_TEAM,
  type TerritoryMap,
} from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import {
  anchorRects,
  anchorWatch,
  approachPath,
  caterpillarFrames,
  enclosedArea,
} from './capture-scene.js'

const GREEN = 2
const SIZE = 40

/** Green holds the arena's bottom-right quadrant. */
const quadrant = (): TerritoryMap => {
  const owner = new Uint8Array(SIZE * SIZE).fill(NO_TEAM)
  for (let y = SIZE / 2; y < SIZE; y++)
    for (let x = SIZE / 2; x < SIZE; x++) owner[y * SIZE + x] = GREEN
  return { size: SIZE, owner }
}

const world = (x: number, y: number) => arenaToWorld({ x, y })
const touching = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1

describe('approachPath', () => {
  it('runs from next to the territory to beside the line, one side-step at a time', () => {
    const line = world(14, 25)
    const path = approachPath(quadrant(), GREEN, line)
    // Five pixels from x 19 (beside green at x 20) to x 15 (beside the line at x 14).
    expect(path).toEqual([19, 18, 17, 16, 15].map((x) => world(x, 25)))
  })
})

describe('caterpillarFrames', () => {
  const path = [19, 18, 17, 16, 15, 14, 13, 12].map((x) => world(x, 25))
  const line = [11, 10, 9].map((x) => world(x, 25))

  it("never lets the chain break, and ends on the line's first pixel without covering the rest", () => {
    const frames = caterpillarFrames(path, line)
    for (const frame of frames)
      for (let at = 1; at < frame.length; at++)
        expect(
          touching(
            frame[at - 1] as { x: number; y: number },
            frame[at] as { x: number; y: number },
          ),
        ).toBe(true)
    // The chain is at most five long, so it fits in a painter's charges.
    expect(Math.max(...frames.map((frame) => frame.length))).toBeLessThanOrEqual(5)
    expect(frames.at(-1)).toEqual([line[0]])
  })

  it('plays nothing for a line that already touches the territory', () => {
    expect(caterpillarFrames([], line)).toEqual([])
  })
})

describe('enclosedArea', () => {
  it('hatches what a closed wall takes, and not the wall', () => {
    const hook = [
      [20, 19],
      [20, 18],
      [20, 17],
      [21, 17],
      [22, 17],
      [22, 18],
      [22, 19],
    ].flatMap(([x, y]) => {
      const pixel = world(x as number, y as number)
      return [pixel.x, pixel.y]
    })
    const area = enclosedArea(quadrant(), GREEN, [hook])
    if (area == null) throw new Error('Expected the hook to enclose an area')
    const hatched = [...area.mask.entries()]
      .filter(([, set]) => set)
      .map(([at]) => ({
        x: area.rect.x + (at % area.rect.w),
        y: area.rect.y + Math.floor(at / area.rect.w),
      }))
    // The one column inside the hook, from its top bar down to the territory.
    expect(hatched).toEqual([world(21, 18), world(21, 19)])
    expect(area.count).toBe(2)
  })
})

describe('the guard’s anchor', () => {
  // A painter and a guard, on a straight 40-pixel wall whose ends reach into the territory.
  const wall = Array.from({ length: 40 }, (_, x) => [1000 + x, 2000]).flat()
  const run: CaptureRun = {
    id: 'run',
    team: GREEN,
    coordinator: 1,
    painters: 1,
    guards: 1,
    distribution: 'even',
    members: [1, 2].map((id) => ({
      sessionId: `s${id}`,
      painter: { wplaceUserId: id, displayName: `Painter ${id}` },
      drafted: 0,
    })),
    wall,
    guardZones: [[]],
    startsAt: null,
    staggerMs: 500,
    cut: 0,
  }
  const guard = 1
  const at = (index: number) => ({ x: wall[index * 2], y: wall[index * 2 + 1] })

  it('watches the recess and the first pixels painted from each anchor', () => {
    const watched = anchorWatch(run, guard, GUARD_MARGIN)
    const deepest = CAPTURE_ANCHOR_INSET + GUARD_MARGIN - 1
    expect(watched).toContainEqual(at(0))
    expect(watched).toContainEqual(at(deepest))
    expect(watched).toContainEqual(at(39 - deepest))
    expect(watched).not.toContainEqual(at(deepest + 1))
  })

  it.each([
    [undefined, CAPTURE_ANCHOR_INSET],
    [6, 6],
  ])(
    'boxes the first pixel painted from each anchor, past an inset of %s',
    (anchorInset, depth) => {
      const inset = { ...run, ...(anchorInset === undefined ? {} : { anchorInset }) }
      const centres = anchorRects(inset, guard, GUARD_MARGIN).map(({ x, y }) => ({
        x: x + GUARD_MARGIN,
        y: y + GUARD_MARGIN,
      }))
      expect(centres).toEqual([at(depth), at(39 - depth)])
    },
  )

  it('boxes and watches each end past its own recess where one ran out of owned cells', () => {
    // At 10 px, end B's owned cells ran out after 2, on a wall long enough that the ends' watched
    // cells never meet.
    const long = Array.from({ length: 80 }, (_, x) => [1000 + x, 2000]).flat()
    const short = { ...run, wall: long, anchorInset: 10, recess: [10, 2] as const }
    const cell = (index: number) => ({ x: 1000 + index, y: 2000 })
    const centres = anchorRects(short, guard, GUARD_MARGIN).map(({ x, y }) => ({
      x: x + GUARD_MARGIN,
      y: y + GUARD_MARGIN,
    }))
    expect(centres).toEqual([cell(10), cell(79 - 2)])
    const watched = anchorWatch(short, guard, GUARD_MARGIN)
    expect(watched).toContainEqual(cell(79 - 2 - GUARD_MARGIN + 1))
    expect(watched).not.toContainEqual(cell(79 - 2 - GUARD_MARGIN))
  })

  it("holds every cell of each guard's zone, also where the border steps", () => {
    // Green's top border steps 15 rows every two columns.
    const size = 120
    const owner = new Uint8Array(size * size).fill(NO_TEAM)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (y >= 35 + 15 * (Math.floor(x / 2) % 2)) owner[y * size + x] = GREEN
    const [plan] = borderBoxPlanner({
      map: { size, owner },
      team: GREEN,
      painters: 2,
      guards: 2,
      charges: 60,
    })
    if (plan === undefined) throw new Error('Expected a plan')
    const flat = (cells: readonly { x: number; y: number }[]) => cells.flatMap(({ x, y }) => [x, y])
    const stepped: CaptureRun = {
      ...run,
      painters: 2,
      guards: 2,
      members: [1, 2, 3, 4].map((id) => ({
        sessionId: `s${id}`,
        painter: { wplaceUserId: id, displayName: `Painter ${id}` },
        drafted: 0,
      })),
      wall: flat(plan.wall),
      guardZones: plan.guardZones.map(flat),
    }
    expect(plan.guardZones.map((zone) => zone.length > 0)).toEqual([true, true])
    for (const [k, zone] of plan.guardZones.entries()) {
      const rects = anchorRects(stepped, 2 + k, GUARD_MARGIN)
      for (const { x, y } of zone)
        expect(rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)).toBe(true)
    }
  })
})
