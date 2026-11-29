import { describe, expect, it } from 'vitest'
import { type DrawnWallRequest, drawnWall } from './drawn-wall.js'
import { type ArenaPixel, CAPTURE_ANCHOR_INSET, NO_TEAM, type TerritoryMap } from './territory.js'

const GREEN = 2
const SIZE = 40

/** Green holds the arena's bottom half, from y 20 down. */
const halfMap = (): TerritoryMap => {
  const owner = new Uint8Array(SIZE * SIZE).fill(NO_TEAM)
  owner.fill(GREEN, 20 * SIZE)
  return { size: SIZE, owner }
}

/** The pixels from one point to the next along a row or column, each corner once. */
const path = (...corners: [number, number][]): ArenaPixel[] =>
  corners.flatMap(([x, y], index) => {
    const [nx, ny] = corners[index + 1] ?? [x, y]
    const steps = Math.max(Math.abs(nx - x), Math.abs(ny - y))
    const last = index === corners.length - 1 ? 1 : 0
    return Array.from({ length: steps + last }, (_, k) => ({
      x: x + Math.sign(nx - x) * k,
      y: y + Math.sign(ny - y) * k,
    }))
  })

const plan = (drawn: readonly ArenaPixel[], change: Partial<DrawnWallRequest> = {}) =>
  drawnWall({
    map: halfMap(),
    team: GREEN,
    drawn,
    painters: 2,
    guards: 0,
    distribution: 'even',
    charges: 60,
    ...change,
  })

/** A hook out of Green's border, from x 10 to x 15, four pixels tall. */
const HOOK = path([10, 19], [10, 15], [15, 15], [15, 19])

const sideBySide = (a: ArenaPixel, b: ArenaPixel) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1

describe('drawnWall', () => {
  it('reads a drawn line from the end listed first, reaching into the territory at both', () => {
    const { anchors, recess, wall, outcome } = plan(HOOK)
    const down = (x: number) => [22, 21, 20].map((y) => ({ x, y }))
    expect(anchors).toBe(2)
    expect(recess).toEqual([CAPTURE_ANCHOR_INSET, CAPTURE_ANCHOR_INSET])
    expect(wall).toEqual([...down(10), ...HOOK, ...down(15).reverse()])
    expect(plan([...HOOK].reverse()).wall).toEqual([
      ...down(15),
      ...[...HOOK].reverse(),
      ...down(10).reverse(),
    ])
    // The hook's 14 pixels and the 4 by 4 they enclose; the recesses are Green's already.
    expect(outcome).toMatchObject({
      painted: 14,
      held: 2 * CAPTURE_ANCHOR_INSET,
      refused: 0,
      gained: 30,
    })
  })

  it.each([0, 6])('reaches %i cells into the territory at each end of a drawn wall', (inset) => {
    const { wall, outcome } = plan(HOOK, { inset })
    const down = (x: number) => Array.from({ length: inset }, (_, k) => ({ x, y: 19 + inset - k }))
    expect(wall).toEqual([...down(10), ...HOOK, ...down(15).reverse()])
    expect(outcome).toMatchObject({ painted: 14, held: 2 * inset, refused: 0, gained: 30 })
  })

  it('keeps each recess joined to its own end where close anchors share a narrow strip', () => {
    // Green holds only rows 20 and 21, and the anchors are three apart: a deep A recess runs
    // along the strip under B's anchor.
    const owner = new Uint8Array(SIZE * SIZE).fill(NO_TEAM)
    owner.fill(GREEN, 20 * SIZE, 22 * SIZE)
    const narrow = path([10, 19], [10, 15], [13, 15], [13, 19])
    const { wall, recess } = plan(narrow, { map: { size: SIZE, owner }, inset: 10 })
    expect(recess).toEqual([10, 10])
    expect(wall).toHaveLength(narrow.length + 20)
    expect(new Set(wall.map(({ x, y }) => y * SIZE + x)).size).toBe(wall.length)
    for (let k = 1; k < wall.length; k++)
      expect(sideBySide(wall[k - 1] as ArenaPixel, wall[k] as ArenaPixel)).toBe(true)
  })

  it('walks a drawing whose pixels arrive in any order from one anchor to the other', () => {
    const shuffled = [...HOOK].sort(
      (a, b) => ((a.x * 7 + a.y * 13) % 11) - ((b.x * 7 + b.y * 13) % 11),
    )
    const { wall, outcome } = plan(shuffled)
    for (let k = 1; k < wall.length; k++)
      expect(sideBySide(wall[k - 1] as ArenaPixel, wall[k] as ArenaPixel)).toBe(true)
    expect(outcome).toMatchObject({ refused: 0, gained: 30 })
  })

  it("fills a pencil's diagonal steps, which Wplace would refuse, with their corners", () => {
    // A tent drawn with diagonal steps only, as a one-pixel pencil draws a slant.
    const tent = [
      ...Array.from({ length: 5 }, (_, k) => ({ x: 10 + k, y: 19 - k })),
      ...Array.from({ length: 4 }, (_, k) => ({ x: 15 + k, y: 16 + k })),
    ]
    const { wall, outcome } = plan(tent)
    // Eight steps, the two either side of the peak sharing one corner.
    expect(wall).toHaveLength(tent.length + 7 + 2 * CAPTURE_ANCHOR_INSET)
    expect(outcome).toMatchObject({ painted: tent.length + 7, refused: 0 })
    expect(outcome.gained).toBeGreaterThan(outcome.painted)
  })

  it('reaches into the territory along the stroke the host drew there', () => {
    // The stroke starts inside Green and turns before it leaves.
    const { wall } = plan([...path([12, 21], [10, 21], [10, 20]), ...HOOK])
    expect(wall.slice(0, CAPTURE_ANCHOR_INSET)).toEqual([
      { x: 11, y: 21 },
      { x: 10, y: 21 },
      { x: 10, y: 20 },
    ])
  })

  it('paints a wall that reaches the territory at one end out from it, leg after leg', () => {
    // A spur out and along, listed loose end first: A is still the end at the border.
    const spur = path([10, 19], [10, 15], [15, 15])
    const { anchors, wall, recess, lines, outcome } = plan([...spur].reverse(), { charges: 5 })
    expect(anchors).toBe(1)
    // One recess, so the budget pays for one inset; the loose end holds none.
    expect(recess).toEqual([CAPTURE_ANCHOR_INSET, 0])
    expect(wall).toEqual([{ x: 10, y: 22 }, { x: 10, y: 21 }, { x: 10, y: 20 }, ...spur])
    // Each leg picks up where the one before it ended, so nothing is refused.
    expect(lines.flat()).toEqual(wall)
    expect(lines.map((line) => line.length)).toEqual([5, 4, 4])
    expect(outcome).toMatchObject({ painted: spur.length, refused: 0 })
  })

  it("starts every guard's zone at a one-ended wall's anchor, none at its loose end", () => {
    // The loose end stops a row short of the border, 25 columns along from A.
    const spur = path([10, 19], [10, 15], [35, 15], [35, 18])
    const { anchors, lines, guardZones } = plan(spur, { guards: 2 })
    expect(anchors).toBe(1)
    expect(guardZones).toHaveLength(2)
    expect(
      sideBySide(guardZones[0]?.[0] as ArenaPixel, lines[0]?.[CAPTURE_ANCHOR_INSET] as ArenaPixel),
    ).toBe(true)
    // The second guard takes the next cells of A's strip.
    expect(guardZones[1]?.length).toBeGreaterThan(0)
    const cells = guardZones.flat()
    expect(new Set(cells.map(({ x, y }) => y * SIZE + x)).size).toBe(cells.length)
    for (const { x, y } of cells) {
      expect(y).toBeGreaterThanOrEqual(20)
      expect(Math.abs(x - 35)).toBeGreaterThan(3)
    }
  })

  it('keeps a hook two-ended when an end cap hangs a pixel past the border', () => {
    // Green lacks the cells under the caps' outer corners, so only (10, 19) and (15, 19) touch.
    const map = halfMap()
    for (const x of [9, 16]) map.owner[20 * SIZE + x] = NO_TEAM
    const capped = [{ x: 9, y: 19 }, ...HOOK, { x: 16, y: 19 }]
    const { anchors, recess, lines, outcome } = plan(capped, { map })
    expect(anchors).toBe(2)
    expect(recess).toEqual([CAPTURE_ANCHOR_INSET, CAPTURE_ANCHOR_INSET])
    // Painted in pairs from both ends: the first leg starts in one recess, the second in the other.
    expect(lines.map((line) => line[0]?.x)).toEqual([10, 15])
    expect(outcome.refused).toBe(0)
  })

  it('paints out from the border a wall that runs along it, then turns to the edge', () => {
    // All its contact is on its first stretch, along the border; its loose end is the canvas edge.
    const along = path([12, 19], [4, 19], [4, 15], [0, 15])
    const { anchors, recess, lines, outcome } = plan(along)
    expect(anchors).toBe(1)
    expect(recess).toEqual([CAPTURE_ANCHOR_INSET, 0])
    expect(lines[0]?.[CAPTURE_ANCHOR_INSET]).toEqual({ x: 12, y: 19 })
    expect(outcome).toMatchObject({ painted: along.length, refused: 0 })
  })

  it('reads a wall touching the territory nowhere as having no anchor, refusing all of it', () => {
    const { anchors, recess, outcome } = plan(path([10, 15], [15, 15]))
    expect(anchors).toBe(0)
    expect(recess).toEqual([0, 0])
    expect(outcome).toMatchObject({ painted: 0, refused: 6, gained: 0 })
  })

  it('gains nothing from a drawing inside the territory', () => {
    expect(plan(path([10, 25], [15, 25])).outcome).toMatchObject({
      painted: 0,
      refused: 0,
      gained: 0,
    })
  })

  it("starts each guard's zone on the team's border beside its anchor, no two sharing a cell", () => {
    const { lines, guardZones } = plan(HOOK, { painters: 2, guards: 2 })
    const cells = guardZones.flat().map(({ x, y }) => y * SIZE + x)
    expect(new Set(cells).size).toBe(cells.length)
    guardZones.forEach((zone, k) => {
      expect(zone.length).toBeGreaterThan(0)
      expect(
        sideBySide(zone[0] as ArenaPixel, lines[k % 2]?.[CAPTURE_ANCHOR_INSET] as ArenaPixel),
      ).toBe(true)
      for (const { y } of zone) expect(y).toBeGreaterThanOrEqual(20)
    })
    // A lone guard holds both anchors.
    const [lone] = plan(HOOK, { guards: 1 }).guardZones
    expect(lone?.some(({ x }) => x <= 10) && lone.some(({ x }) => x >= 15)).toBe(true)
  })

  it('cuts a wall past the charges into as many legs as it needs, each within them', () => {
    // 20 pixels over one painter with 10 charges: two legs, as the lobby cuts it once one more joins.
    const { lines, outcome } = plan(HOOK, { painters: 1, charges: 10 })
    expect(lines.map((line) => line.length)).toEqual([10, 10])
    expect(outcome).toMatchObject({ refused: 0, gained: 30 })
    // Reserve cuts the fewest legs that fit.
    expect(plan(HOOK, { painters: 4, distribution: 'reserve' }).lines).toHaveLength(1)
  })
})
