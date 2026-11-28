import type { RgbaImage } from './png.js'
import { TILE_SIZE } from './tiles.js'

/**
 * Wplace's Territory Weekend event: four teams grow territory in one 2000 px arena.
 *
 * Rules, as the event explains them and as `simulateCapture` models them:
 *
 * - A painted pixel joins its team only when one of its four sides touches that team's territory.
 *   Diagonals do not connect.
 * - Territory that a team's pixels fully enclose becomes that team's, enemy territory included.
 *   The arena edge is not a wall: an area touching it is open.
 * - Territory cut off from the team's 250 px home base is lost.
 *
 * The constants come from Wplace's client config (`territory` in its bundle).
 */

/** Where the arena sits on the world canvas, and its side in pixels. */
export const TERRITORY_ARENA = { tileX: 635, tileY: 1027, size: 2000 } as const

/** When the event runs, in epoch milliseconds. */
export const TERRITORY_EVENT = {
  startsAt: Date.parse('2026-11-27T16:00:00Z'),
  endsAt: Date.parse('2026-11-27T16:00:00Z') + 72 * 3_600_000,
} as const

/** Whether the event is running at `now`. */
export const territoryEventLive = (now: number): boolean =>
  now >= TERRITORY_EVENT.startsAt && now < TERRITORY_EVENT.endsAt

/** Charges each painter holds when full: the most pixels one painter places in one go. */
export const TERRITORY_CHARGES = 60

/** The side of each team's starting base, in its corner of the arena. */
export const TERRITORY_HOME_SIZE = 250

/** In Wplace's team order. `colour` and `dark` are this package's palette indices. */
export const TERRITORY_TEAMS = [
  { key: 'blue', colour: 18, dark: 17, corner: { x: 0, y: 0 } },
  { key: 'orange', colour: 7, dark: 34, corner: { x: 1, y: 0 } },
  { key: 'green', colour: 12, dark: 11, corner: { x: 1, y: 1 } },
  { key: 'purple', colour: 23, dark: 22, corner: { x: 0, y: 1 } },
] as const

export type TerritoryTeam = 0 | 1 | 2 | 3

/** An arena pixel no team holds. */
export const NO_TEAM = 255

/** Who holds each arena pixel, row by row: a team index, or `NO_TEAM`. */
export interface TerritoryMap {
  readonly size: number
  readonly owner: Uint8Array
}

/** A pixel in arena coordinates, 0 to `size - 1` from the arena's top-left corner. */
export interface ArenaPixel {
  readonly x: number
  readonly y: number
}

/** The world pixel an arena pixel is. */
export const arenaToWorld = ({ x, y }: ArenaPixel): ArenaPixel => ({
  x: TERRITORY_ARENA.tileX * TILE_SIZE + x,
  y: TERRITORY_ARENA.tileY * TILE_SIZE + y,
})

/**
 * The arena pixel a world point falls in, or null outside the arena. A fractional point, such as
 * the view's centre, lands on the whole pixel under it.
 */
export const worldToArena = ({ x, y }: ArenaPixel): ArenaPixel | null => {
  const local = {
    x: Math.floor(x) - TERRITORY_ARENA.tileX * TILE_SIZE,
    y: Math.floor(y) - TERRITORY_ARENA.tileY * TILE_SIZE,
  }
  const inside = (value: number) => value >= 0 && value < TERRITORY_ARENA.size
  return inside(local.x) && inside(local.y) ? local : null
}

/**
 * Read Wplace's `/territory/snapshot` image, decoded to RGBA, into owners. Each team shows in its
 * colour or its dark shade; anything else, transparent included, is no team.
 */
export const territoryMapFromImage = (
  image: RgbaImage,
  palette: ReadonlyArray<readonly [number, number, number]>,
): TerritoryMap => {
  const teamOf = new Map<number, TerritoryTeam>()
  TERRITORY_TEAMS.forEach((team, index) => {
    for (const entry of [team.colour, team.dark]) {
      const rgb = palette[entry]
      if (rgb !== undefined)
        teamOf.set((rgb[0] << 16) | (rgb[1] << 8) | rgb[2], index as TerritoryTeam)
    }
  })
  const owner = new Uint8Array(image.width * image.height).fill(NO_TEAM)
  const { pixels } = image
  for (let at = 0; at < owner.length; at++) {
    const offset = at * 4
    if ((pixels[offset + 3] ?? 0) === 0) continue
    const key =
      ((pixels[offset] ?? 0) << 16) | ((pixels[offset + 1] ?? 0) << 8) | (pixels[offset + 2] ?? 0)
    owner[at] = teamOf.get(key) ?? NO_TEAM
  }
  return { size: image.width, owner }
}

/**
 * The pixels a group paints, one line per painter in paint order, and each guard's zone. Painters
 * go in pairs from the wall's two anchors: lines 1 and 2 start inside the territory at anchors A
 * and B (see `CAPTURE_RECESS`), and every later line continues from the line two before it, so
 * each pixel touches territory the team holds when its turn comes: the border, or a pixel placed
 * before it. The last one or two lines close the middle.
 */
export interface CapturePlan {
  readonly lines: readonly (readonly ArenaPixel[])[]
  /**
   * What `pairLines` splits, from anchor A to anchor B: each end's `CAPTURE_RECESS` cells of the
   * team's territory, and between them the wall's pixels still to paint.
   */
  readonly wall: readonly ArenaPixel[]
  /**
   * Per guard, the team's own cells just past an anchor: free to draft, and what they repair.
   * Guards alternate between anchors A and B, and no two zones share a cell.
   */
  readonly guardZones: readonly (readonly ArenaPixel[])[]
}

/**
 * How a plan trades ground for defence. `max-capture` encloses the most for the budget;
 * `balanced` gives some up for walls that are harder to take back; `safe` also ties the far side
 * to the border with pillars, so one cut opens one section rather than the whole claim.
 */
export const CAPTURE_PLAN_MODES = ['max-capture', 'balanced', 'safe'] as const

export type CapturePlanMode = (typeof CAPTURE_PLAN_MODES)[number]

/** What a planner is asked: the live map, whose side we are on, and the group's budget. */
export interface CaptureRequest {
  readonly map: TerritoryMap
  readonly team: TerritoryTeam
  /** Painters who build the wall; guards are counted separately. */
  readonly painters: number
  /** Anchor guards, alternating between the wall's two anchors; one holds both. */
  readonly guards: number
  /** Pixels each painter places, at most `TERRITORY_CHARGES`. */
  readonly charges: number
  /** When set, only boxes holding this arena pixel are proposed. */
  readonly focus?: ArenaPixel
  /** `balanced` when unset. */
  readonly mode?: CapturePlanMode
}

/**
 * Proposes plans for a request, best first. The planner's shape is its defence; `simulateCapture`
 * only confirms that a proposal closes.
 */
export type CapturePlanner = (request: CaptureRequest) => readonly CapturePlan[]

/** What painting a plan in order would do to the map. */
export interface CaptureOutcome {
  /** Pixels that joined the team when painted. */
  readonly painted: number
  /** Pixels already the team's, which the plan need not paint. */
  readonly held: number
  /** Pixels that touch no territory when their turn comes, so Wplace would refuse them. */
  readonly refused: number
  /** Territory the team holds afterwards minus before, enclosure and lost islands included. */
  readonly gained: number
  readonly map: TerritoryMap
}

const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const

const touches = (owner: Uint8Array, size: number, x: number, y: number, team: number): boolean =>
  SIDES.some(([dx, dy]) => {
    const nx = x + dx
    const ny = y + dy
    return nx >= 0 && ny >= 0 && nx < size && ny < size && owner[ny * size + nx] === team
  })

const countTeam = (owner: Uint8Array, team: number): number => {
  let count = 0
  for (const value of owner) if (value === team) count++
  return count
}

/**
 * Fill outward from every non-team pixel on the arena edge, through non-team pixels in all eight
 * directions: a team wall stops the fill only where its pixels share sides. What the fill never
 * reaches is enclosed and becomes the team's.
 */
const enclose = (owner: Uint8Array, size: number, team: number): void => {
  const open = new Uint8Array(owner.length)
  const stack: number[] = []
  const seed = (at: number) => {
    if (open[at] === 1 || owner[at] === team) return
    open[at] = 1
    stack.push(at)
  }
  for (let i = 0; i < size; i++) {
    seed(i)
    seed((size - 1) * size + i)
    seed(i * size)
    seed(i * size + size - 1)
  }
  while (stack.length > 0) {
    const at = stack.pop() as number
    const x = at % size
    const y = (at - x) / size
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < size && ny < size) seed(ny * size + nx)
      }
  }
  for (let at = 0; at < owner.length; at++) if (open[at] === 0) owner[at] = team
}

/** Drop the team's territory that no longer reaches its home corner through shared sides. */
const dropIslands = (owner: Uint8Array, size: number, team: TerritoryTeam): void => {
  const { corner } = TERRITORY_TEAMS[team]
  const home = (corner.y ? size - 1 : 0) * size + (corner.x ? size - 1 : 0)
  if (owner[home] !== team) return
  const linked = new Uint8Array(owner.length)
  const stack = [home]
  linked[home] = 1
  while (stack.length > 0) {
    const at = stack.pop() as number
    const x = at % size
    const y = (at - x) / size
    for (const [dx, dy] of SIDES) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue
      const next = ny * size + nx
      if (linked[next] === 1 || owner[next] !== team) continue
      linked[next] = 1
      stack.push(next)
    }
  }
  for (let at = 0; at < owner.length; at++)
    if (owner[at] === team && linked[at] === 0) owner[at] = NO_TEAM
}

/**
 * Paint a plan in order on a copy of the map, then apply enclosure and the home-link rule. Each of
 * `cuts` is a pixel an enemy takes once the plan is painted and before the wall closes, so a test
 * can measure what one cut costs a claim.
 */
export const simulateCapture = (
  map: TerritoryMap,
  team: TerritoryTeam,
  plan: Pick<CapturePlan, 'lines'>,
  cuts: readonly ArenaPixel[] = [],
): CaptureOutcome => {
  const { size } = map
  const owner = map.owner.slice()
  const before = countTeam(owner, team)
  let painted = 0
  let held = 0
  let refused = 0
  for (const line of plan.lines)
    for (const { x, y } of line) {
      const at = y * size + x
      if (owner[at] === team) held++
      else if (touches(owner, size, x, y, team)) {
        owner[at] = team
        painted++
      } else refused++
    }
  for (const { x, y } of cuts) owner[y * size + x] = NO_TEAM
  enclose(owner, size, team)
  dropIslands(owner, size, team)
  return { painted, held, refused, gained: countTeam(owner, team) - before, map: { size, owner } }
}

/*
 * The border-box planner.
 *
 * A capture is a wall set against the team's border: a straight far side, and two legs that run
 * from its ends back to the team's territory, each along its own row or column. Each leg ends where
 * it meets the border, so on a slanted or stepped border the legs differ in length and the claim
 * hugs the real border; where the far side runs into the territory itself, that leg is empty.
 * Against a straight border the best wall is the half-square (legs a quarter of the budget, the far
 * side half); next to an earlier claim the same search fills the notch, and where the border bulges
 * the far side crosses it for free.
 *
 * The defence is in the shape, so nothing is simulated while searching:
 * - Walls score by what they enclose, scaled down while their `contact` (the border between the
 *   anchors, wall the team already holds, and wall on the arena edge) is under three quarters of
 *   the budget. That is what an enemy must repaint to take the claim back whole, and three quarters
 *   is what a half-square with one leg on the canvas edge reaches, so edge walls win without a
 *   special case.
 * - Corners an enemy can reach from two sides become 45° staircases of 24 steps: the same pixel
 *   count and about 300 px less area, and the worst bite one enemy painter can take falls from
 *   about 930 to 630. Corners on the arena edge are reachable from one side only and stay square.
 *
 * Those two make the `balanced` mode. The request's `mode` can also ask for:
 * - `max-capture`: the most area for the budget. Contact does not scale the score, and corners
 *   stay square, since a staircase gives up area.
 * - `safe`: `balanced` plus pillars, straight struts from the far side inward to the team's
 *   territory along their own lines, spaced along each open stretch of far side in at least three
 *   sections of at most `SAFE_SECTION` lines. An enemy who cuts the far side then opens one
 *   section, or the two either side of the cell where a pillar meets it, rather than the whole
 *   claim. The search prices pillars from the border profile, so the far side sits shallower and
 *   the claim shrinks to fit the budget; a wall whose real pillars cost more is not proposed.
 *   Pillars are part of the wall, spliced in after the far side cell they leave from, so the lobby
 *   cuts them into legs with the rest (see `withPillars`). The guarantee is checked, not assumed:
 *   a safe wall is proposed only if, for every pixel the team paints, taking that one pixel still
 *   leaves at least `SAFE_KEEP`, a quarter, of its claim enclosed (`claimUnderOneCut`). The claim
 *   is the whole of what the wall encloses, as `simulateCapture` counts it and the lobby shows it,
 *   including a pocket sealed past the wall's box. That also rules out cuts where two narrow
 *   stretches meet, an inlet too narrow to split, and sections so uneven that the worst cut opens
 *   nearly all of the claim. At most `SAFE_CHECKS` walls are checked per selection.
 *
 * Every candidate costs O(1) through prefix sums, and O(pillars) more in `safe`, so the full arena
 * searches in well under a second in every mode. Up to `KEEP` candidates are then filled within
 * their own bounds to count what they enclose, best estimate first and one per stretch of border
 * each round; until there are enough distinct walls to propose, candidates apart from every closed
 * wall go before those overlapping one. Of the walls that close and hold the focus, the best
 * enclosure goes first and each later one is kept unless it overlaps one already kept.
 *
 * When no wall of the usual widths can be proposed, the search and fills run again over
 * `shortSpans`: on a frontage narrower than an eighth of the budget, nothing closes; in `safe`,
 * every wall that closes may still fail its cut check. A search with a proposal never runs it.
 */

/** A border starts where at least this many of the team's pixels run in a row. */
const SOLID = 8
/** Far-side lengths tried per facing, spaced geometrically from an eighth of the budget to 0.9. */
const SIDE_LENGTHS = 24
/** Shorter far-side lengths tried when none of the usual ones gives a wall: see `shortSpans`. */
const SHORT_LENGTHS = 12
/** The shortest wall worth trying: its legs with one line between them. */
const SHORTEST_SPAN = 3

/** The lines from leg A to leg B a search tries, as `SIDE_LENGTHS` describes. */
const sideSpans = (budget: number): Set<number> => {
  const spans = new Set<number>()
  for (let k = 0; k < SIDE_LENGTHS; k++)
    spans.add(Math.floor((budget / 8) * (0.9 * 8) ** (k / (SIDE_LENGTHS - 1))) + 2)
  return spans
}

/**
 * Spans below the shortest of `sideSpans`, spaced geometrically from `SHORTEST_SPAN`: for a
 * frontage narrower than an eighth of the budget, such as a corner of the arena, where only a
 * narrow, deep wall fits.
 */
const shortSpans = (budget: number): Set<number> => {
  const below = Math.floor(budget / 8) + 1
  const spans = new Set<number>()
  for (let k = 0; below >= SHORTEST_SPAN && k < SHORT_LENGTHS; k++)
    spans.add(Math.floor(SHORTEST_SPAN * (below / SHORTEST_SPAN) ** (k / (SHORT_LENGTHS - 1))))
  return spans
}
/** The share of the budget `contact` must reach for a wall to score its full area. */
const CONTACT_TARGET = 0.75
/** The most candidates filled to count what they enclose. */
const KEEP = 40
/** Steps in a corner's 45° staircase. */
const CHAMFER = 24
/** The area one chamfered corner gives up. */
const CHAMFER_CUT = (CHAMFER * (CHAMFER + 1)) / 2
/**
 * Cells in a guard's zone: from the team's cell beside the first pixel its painter places, along
 * the team's own border, or along the territory that an empty leg's far side meets. Each further
 * guard at the same anchor takes the next cells along.
 */
export const GUARD_MARGIN = 15
/**
 * Cells of the team's own territory each end of the wall reaches into. While the team holds them
 * they cost nothing and count as drafted; when an enemy cuts the border at an anchor, or the map
 * planned on was a few seconds old, they are the anchor painter's to repaint, from territory the
 * cut left behind. The wall is planned that much shorter so they always fit the charges.
 */
export const CAPTURE_RECESS = 3
/** Proposals returned: the best few distinct walls. */
const PROPOSALS = 3
/**
 * The widest section of far side between two of a safe wall's pillars: one painter's charges. The
 * search then settles on sections about as deep as they are wide, and an enemy who cuts the far
 * side opens one of them.
 */
const SAFE_SECTION = TERRITORY_CHARGES
/**
 * The fewest sections a stretch of far side is split into. A cut where a pillar meets the far side
 * opens the sections either side of it, so with three a single cut always leaves one standing.
 */
const SAFE_SECTIONS = 3
/**
 * The share of its whole claim a safe wall keeps after the worst single cut. With
 * `SAFE_SECTIONS` sections, a cut where a pillar meets the far side keeps about a third, so a
 * quarter allows for uneven sections while still meaning one cut costs one part of the claim.
 */
const SAFE_KEEP = 0.25
/**
 * The most walls one selection checks against every single cut. Each check fills and labels the
 * wall's bounds, so where wall after wall fails, the cap keeps planning from stalling the host's
 * tab. On the live arena a selection rarely needs more: 2 of 252 sampled requests reached it.
 */
const SAFE_CHECKS = 16

/**
 * Pillars across a stretch of far side that is closed at lines `from` and `to`, by a leg or by the
 * territory: none where the sections would be under two lines wide.
 */
const pillarCount = (from: number, to: number): number => {
  const sections = Math.max(SAFE_SECTIONS, Math.ceil((to - from) / SAFE_SECTION))
  return to - from < 2 * sections ? 0 : sections - 1
}

/** The line of pillar `k` of `count`, spaced evenly between `from` and `to`. */
const pillarLine = (from: number, to: number, k: number, count: number): number =>
  from + Math.round(((k + 1) * (to - from)) / (count + 1))

type Facing = 'left' | 'right' | 'top' | 'bottom'

/**
 * Where the team's solid territory starts along every row (left, right) and column (top, bottom):
 * the first or last cell of a run of at least `SOLID`. -1 where a row or column has none.
 */
const borderProfiles = (
  { size, owner }: TerritoryMap,
  team: TerritoryTeam,
): Record<Facing, Int32Array> => {
  const profiles = {
    left: new Int32Array(size).fill(-1),
    right: new Int32Array(size).fill(-1),
    top: new Int32Array(size).fill(-1),
    bottom: new Int32Array(size).fill(-1),
  }
  const scan = (line: number, at: (i: number) => number, first: Int32Array, last: Int32Array) => {
    let run = 0
    for (let i = 0; i < size; i++) {
      run = owner[at(i)] === team ? run + 1 : 0
      if (run < SOLID) continue
      if (first[line] === -1) first[line] = i - SOLID + 1
      last[line] = i
    }
  }
  for (let y = 0; y < size; y++) scan(y, (x) => y * size + x, profiles.left, profiles.right)
  for (let x = 0; x < size; x++) scan(x, (y) => y * size + x, profiles.top, profiles.bottom)
  return profiles
}

/**
 * One facing of the team's border, turned so the team lies deeper: lines run along the border (rows
 * facing left or right, columns facing up or down), and depth runs from the arena edge in front of
 * the border towards the team.
 */
interface Front {
  /** Per line, the depth where the team's solid territory starts; -1 where the line has none. */
  readonly border: Int32Array
  /** The arena pixel at a line and depth. */
  readonly cell: (line: number, depth: number) => ArenaPixel
  /** A pixel's line and depth. */
  readonly locate: (pixel: ArenaPixel) => readonly [number, number]
  /** Cells the team does not hold in lines `l0` to `l1` and depths `d0` to `d1`, ends excluded. */
  readonly need: (l0: number, l1: number, d0: number, d1: number) => number
}

/** The team's four fronts, sharing one prefix sum of the cells the team does not hold. */
const frontsOf = (map: TerritoryMap, team: TerritoryTeam): Front[] => {
  const { size, owner } = map
  const k = size + 1
  // `sums[y * k + x]` counts the cells above y and left of x that the team does not hold.
  const sums = new Int32Array(k * k)
  for (let y = 0; y < size; y++) {
    let run = 0
    for (let x = 0; x < size; x++) {
      run += owner[y * size + x] === team ? 0 : 1
      sums[(y + 1) * k + x + 1] = (sums[y * k + x + 1] as number) + run
    }
  }
  const rect = (x0: number, x1: number, y0: number, y1: number) =>
    (sums[y1 * k + x1] as number) -
    (sums[y0 * k + x1] as number) -
    (sums[y1 * k + x0] as number) +
    (sums[y0 * k + x0] as number)
  const profiles = borderProfiles(map, team)
  const last = size - 1
  const flip = (profile: Int32Array) => profile.map((at) => (at < 0 ? -1 : last - at))
  return [
    {
      border: profiles.left,
      cell: (line, depth) => ({ x: depth, y: line }),
      locate: ({ x, y }) => [y, x],
      need: (l0, l1, d0, d1) => rect(d0, d1, l0, l1),
    },
    {
      border: flip(profiles.right),
      cell: (line, depth) => ({ x: last - depth, y: line }),
      locate: ({ x, y }) => [y, last - x],
      need: (l0, l1, d0, d1) => rect(size - d1, size - d0, l0, l1),
    },
    {
      border: profiles.top,
      cell: (line, depth) => ({ x: line, y: depth }),
      locate: ({ x, y }) => [x, y],
      need: (l0, l1, d0, d1) => rect(l0, l1, d0, d1),
    },
    {
      border: flip(profiles.bottom),
      cell: (line, depth) => ({ x: line, y: last - depth }),
      locate: ({ x, y }) => [x, last - y],
      need: (l0, l1, d0, d1) => rect(l0, l1, size - d1, size - d0),
    },
  ]
}

/** A wall on one front: leg A on line `from`, leg B on line `to`, the far side at depth `far`. */
interface Candidate {
  readonly front: Front
  readonly from: number
  readonly to: number
  readonly far: number
  /** `contact` over its target, at most 1: the share of what it encloses a wall scores. */
  readonly reach: number
  readonly score: number
}

/**
 * Every wall the budget can pay for whose legs stand `spans` lines apart, inclusive, and that may
 * hold `focus` when set, best estimate first. `mode` decides whether contact scales the score and
 * corners are chamfered (both but in `max-capture`), and whether the budget also pays for pillars
 * (`safe`). `fronts` are the team's on a map of `size`, from `frontsOf`.
 */
const bestWalls = (
  fronts: readonly Front[],
  size: number,
  budget: number,
  mode: CapturePlanMode,
  spans: ReadonlySet<number>,
  focus?: ArenaPixel,
): Candidate[] => {
  const square = mode === 'max-capture'
  const pillared = mode === 'safe'
  const found: Candidate[] = []
  for (const front of fronts) {
    const { border, need } = front
    // Running counts per line: lines without a border, cells in front of the border, and how far
    // the border steps in depth from the line before.
    const gaps = new Int32Array(size + 1)
    const ahead = new Int32Array(size + 1)
    const steps = new Int32Array(size)
    for (let line = 0; line < size; line++) {
      const at = border[line] as number
      const before = line === 0 ? -1 : (border[line - 1] as number)
      gaps[line + 1] = (gaps[line] as number) + (at < 0 ? 1 : 0)
      ahead[line + 1] = (ahead[line] as number) + (at < 0 ? 0 : need(line, line + 1, 0, at))
      if (line > 0)
        steps[line] =
          (steps[line - 1] as number) + (at < 0 || before < 0 ? 0 : Math.abs(at - before))
    }
    const [focusLine, focusDepth] = focus === undefined ? [-1, -1] : front.locate(focus)
    /** Score one wall and keep it if it ranks; returns its cost, or -1 when it does not fit. */
    const consider = (from: number, to: number, far: number): number => {
      const a = border[from] as number
      const b = border[to] as number
      // A leg is empty where the far side meets the team's territory on that line itself.
      const fits = (line: number, depth: number) =>
        far < depth || need(line, line + 1, far, far + 1) === 0
      if (far >= Math.max(a, b) || !fits(from, a) || !fits(to, b)) return -1
      const legA = Math.max(0, a - far)
      const legB = Math.max(0, b - far)
      // The corners `chamferWall` will cut: away from the edge, with `CHAMFER` straight cells on
      // the leg and on the far side, past corner A's staircase for corner B. Neither may cut the
      // focus out.
      const cutA = !square && legA > CHAMFER && to - from >= CHAMFER && far > 0 && from > 0
      const cutB =
        !square &&
        legB > CHAMFER &&
        to - from >= (cutA ? 2 : 1) * CHAMFER &&
        far > 0 &&
        to < size - 1
      const near = (end: number) => Math.abs(focusLine - end) + focusDepth - far <= CHAMFER
      // The focus may lie on the wall itself; the fill after the search confirms it is held.
      if (
        focus !== undefined &&
        (focusLine < from ||
          focusLine > to ||
          focusDepth < far ||
          focusDepth >= (border[focusLine] as number) ||
          (cutA && near(from)) ||
          (cutB && near(to)))
      )
        return -1
      const walled =
        (legA > 0 ? need(from, from + 1, far, a) : 0) +
        (legB > 0 ? need(to, to + 1, far, b) : 0) +
        need(from + 1, to, far, far + 1)
      // A pillar runs from just past the far side to the border on its own line.
      let pillars = 0
      const count = pillared ? pillarCount(from, to) : 0
      for (let k = 0; k < count; k++) {
        const line = pillarLine(from, to, k, count)
        const end = border[line] as number
        if (end > far + 1) pillars += need(line, line + 1, far + 1, end)
      }
      const cost = walled + pillars
      if (cost <= 0 || cost > budget) return -1
      // On every line between the legs, what lies from the far side to the border, less what the
      // chamfered corners give up.
      const gain =
        (ahead[to] as number) -
        (ahead[from + 1] as number) -
        need(from + 1, to, 0, far + 1) -
        (Number(cutA) + Number(cutB)) * CHAMFER_CUT
      const length = legA + legB + to - from - 1
      const edge =
        (far === 0 ? to - from - 1 : 0) + (from === 0 ? legA : 0) + (to === size - 1 ? legB : 0)
      // The border's length from anchor A to anchor B, the wall's cells the team holds, the edge.
      const held = to - from + (steps[to] as number) - (steps[from] as number)
      const contact = held + length - walled + edge
      const reach = square ? 1 : Math.min(1, contact / (CONTACT_TARGET * budget))
      const score = gain * reach
      if (score > 0) found.push({ front, from, to, far, reach, score })
      return cost
    }
    for (const span of spans) {
      // With a focus, only legs either side of its line can hold it; `consider` refuses the rest.
      const first = focus === undefined ? 0 : Math.max(0, focusLine - span + 1)
      const last = focus === undefined ? size - span : Math.min(focusLine, size - span)
      for (let from = first; from <= last; from++) {
        const to = from + span - 1
        if (gaps[to + 1] !== gaps[from]) continue
        // The far side sits where legs that end on the border at their own lines spend the budget,
        // with any pillars, each a cell shorter than a leg. Past the nearer border that leg is
        // empty, and the other spends it all.
        const a = border[from] as number
        const b = border[to] as number
        const legs = budget - (span - 2)
        const count = pillared ? pillarCount(from, to) : 0
        let depths = a + b
        for (let k = 0; k < count; k++)
          depths += (border[pillarLine(from, to, k, count)] as number) - 1
        const even = Math.ceil((depths - legs) / (2 + count))
        const far = Math.max(0, even < Math.min(a, b) ? even : Math.max(a, b) - legs)
        const cost = consider(from, to, far)
        // The team's specks on the wall cost nothing; spend what they save on longer legs.
        const spare = Math.floor((budget - cost) / (2 + count))
        if (cost >= 0 && far > 0 && spare > 0) consider(from, to, Math.max(0, far - spare))
      }
    }
  }
  return found.sort((a, b) => b.score - a.score)
}

/**
 * A candidate's wall from anchor A to anchor B: out along leg A, the far side, back along leg B. An
 * empty leg leaves the team's own cell at that end of the far side, which is never painted.
 */
const wallOf = ({ front, from, to, far }: Candidate): ArenaPixel[] => {
  const { border, cell } = front
  const wall: ArenaPixel[] = []
  for (let depth = (border[from] as number) - 1; depth > far; depth--) wall.push(cell(from, depth))
  for (let line = from; line <= to; line++) wall.push(cell(line, far))
  for (let depth = far + 1; depth < (border[to] as number); depth++) wall.push(cell(to, depth))
  return wall
}

/**
 * A safe wall: pillars spaced along each open stretch of far side, where the cell inward of the
 * wall is not the team's, each from the wall's deepest cell on its line inward to the territory,
 * spliced in right after that cell. Painted from anchor A, each pillar cell touches the one before
 * it and the far side resumes beside the cell the pillar left from; painted from anchor B, the
 * pillar starts on the territory and climbs to the far side. Either way every cell touches the
 * team when its turn comes, so `pairLines` cuts it like any other wall. A line where the territory
 * does not come before the claim's deepest border gets no pillar.
 */
const withPillars = (
  map: TerritoryMap,
  team: TerritoryTeam,
  wall: readonly ArenaPixel[],
  { front, from, to }: Candidate,
): ArenaPixel[] => {
  const { border, cell, locate } = front
  // Pillars stay within `boundsOf`, which reaches the deepest border between the legs.
  let back = 0
  for (let line = from; line <= to; line++) back = Math.max(back, (border[line] as number) + 1)
  // Per line between the legs, the wall's deepest cell there and its index.
  const deepest = new Map<number, readonly [number, number]>()
  wall.forEach((pixel, index) => {
    const [line, depth] = locate(pixel)
    if (line > from && line < to && depth >= (deepest.get(line)?.[1] ?? -1))
      deepest.set(line, [index, depth])
  })
  // The team's solid territory on `line`, at or past its border: specks before it don't hold.
  const solid = (line: number, depth: number) =>
    depth >= (border[line] as number) && owns(map, team, cell(line, depth))
  const pillarFrom = (line: number): ArenaPixel[] => {
    const pillar: ArenaPixel[] = []
    let depth = (deepest.get(line)?.[1] ?? back) + 1
    for (; depth < back && !solid(line, depth); depth++) pillar.push(cell(line, depth))
    return depth < back ? pillar : []
  }
  const after = new Map<number, ArenaPixel[]>()
  // Each stretch runs between two closed lines: a leg's, or one where the far side meets the
  // team's solid territory. A speck of the team's inward of the wall leaves the stretch open.
  let closed = from
  for (let line = from + 1; line <= to; line++) {
    const depth = deepest.get(line)?.[1] ?? back
    if (line < to && depth + 1 < back && !solid(line, depth + 1)) continue
    const count = pillarCount(closed, line)
    for (let k = 0; k < count; k++) {
      const on = pillarLine(closed, line, k, count)
      const pillar = pillarFrom(on)
      const at = deepest.get(on)?.[0]
      if (at !== undefined && pillar.length > 0) after.set(at, pillar)
    }
    closed = line
  }
  return wall.flatMap((pixel, index) => [pixel, ...(after.get(index) ?? [])])
}

interface Box {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/** The box around a candidate's claim: its lines, from the far side to the deepest border. */
const boundsOf = ({ front, from, to, far }: Candidate): Box => {
  let deepest = 0
  for (let line = from; line <= to; line++)
    deepest = Math.max(deepest, front.border[line] as number)
  const a = front.cell(from, far)
  const b = front.cell(to, deepest)
  return {
    x0: Math.min(a.x, b.x),
    y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x),
    y1: Math.max(a.y, b.y),
  }
}

const owns = (map: TerritoryMap, team: TerritoryTeam, { x, y }: ArenaPixel): boolean =>
  map.owner[y * map.size + x] === team

const OPEN = 1
const WALL = 2
/** A cell of the team's own, which the fill never crosses. */
const HELD = 3

/**
 * What a wall encloses within `bounds`, which hold the wall and the border it closes against. A fill
 * from the bounds' rim, through cells neither the team's nor the wall's in all eight directions,
 * marks what stays open. Any way out of the bounds crosses the rim, so the rest is enclosed exactly.
 * Returns the cells the team would win, whether a pixel ends up the team's, and `claimUnderOneCut`.
 */
const enclosure = (
  map: TerritoryMap,
  team: TerritoryTeam,
  bounds: Box,
  wall: readonly ArenaPixel[],
): {
  readonly won: number
  readonly holds: (pixel: ArenaPixel) => boolean
  readonly claimUnderOneCut: (cells: readonly ArenaPixel[]) => {
    readonly claim: number
    readonly kept: number
  }
} => {
  const { x0, y0, x1, y1 } = bounds
  const width = x1 - x0 + 1
  const height = y1 - y0 + 1
  const index = (x: number, y: number) => (y - y0) * width + x - x0
  // Cells are 0 until marked: the team's, the wall's, then what the fill reaches. 0 is enclosed.
  const state = new Uint8Array(width * height)
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (map.owner[y * map.size + x] === team) state[index(x, y)] = HELD
  for (const { x, y } of wall) state[index(x, y)] = WALL
  /**
   * Floods `mark` over the unmarked cells eight-connected to those `stack` holds, which already
   * carry it, and returns how many cells it marked, those included.
   */
  const flood = (stack: number[], mark: Uint8Array | Int32Array, value: number): number => {
    let count = stack.length
    while (stack.length > 0) {
      const at = stack.pop() as number
      const cx = at % width
      const cy = (at - cx) / width
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(height - 1, cy + 1); ny++)
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(width - 1, cx + 1); nx++) {
          const next = ny * width + nx
          if (state[next] !== 0 || mark[next] !== 0) continue
          mark[next] = value
          stack.push(next)
          count++
        }
    }
    return count
  }
  const rim: number[] = []
  const seed = (at: number) => {
    if (state[at] !== 0) return
    state[at] = OPEN
    rim.push(at)
  }
  for (let x = 0; x < width; x++) {
    seed(x)
    seed((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    seed(y * width)
    seed(y * width + width - 1)
  }
  flood(rim, state, OPEN)
  let won = 0
  for (const cell of state) if (cell === 0) won++
  const holds = ({ x, y }: ArenaPixel) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1 && state[index(x, y)] !== OPEN
  /**
   * The whole claim the wall makes, as `simulateCapture` counts it, and the least of it that stays
   * enclosed whichever one of the wall's `cells` an enemy takes before the wall closes.
   *
   * The rim fill above takes all ground past the box for open, which also misses a pocket the wall
   * seals outside the box, through a channel the box's open ground leads into. So each stretch of
   * open ground on the rim is followed out of the box, nearest the arena edge first: one that
   * reaches the edge is open, and one that runs out of cells is a pocket, and part of the claim.
   * Open ground mostly reaches the edge in a straight run, and a pocket costs only its own size.
   *
   * Then each region of enclosed ground, pockets included, gets a label. Regions meet nowhere in
   * all eight directions, so they only join through a taken cell. A taken cell lets the open fill
   * in where it touches open ground or the arena edge, and then opens exactly the regions it
   * touches.
   */
  const claimUnderOneCut = (
    cells: readonly ArenaPixel[],
  ): { readonly claim: number; readonly kept: number } => {
    const { size, owner } = map
    // Per cell: a region's label from 1, `OPEN_GROUND`, `SEARCHING`, or 0 for neither yet. Inside
    // the box by its index; past the box, by arena index, only for cells a search reached.
    const OPEN_GROUND = -1
    const SEARCHING = -2
    const region = new Int32Array(state.length)
    const past = new Map<number, number>()
    const inBox = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1
    const labelOf = (x: number, y: number): number =>
      inBox(x, y) ? (region[index(x, y)] as number) : (past.get(y * size + x) ?? 0)
    const label = (x: number, y: number, value: number) => {
      if (inBox(x, y)) region[index(x, y)] = value
      else past.set(y * size + x, value)
    }
    // Ground the rim fill left open in the box, or ground of no team's past it; walls are boxed.
    const passable = (x: number, y: number) =>
      inBox(x, y) ? state[index(x, y)] === OPEN : owner[y * size + x] !== team
    const toEdge = (x: number, y: number) => Math.min(x, y, size - 1 - x, size - 1 - y)
    // Cells waiting to be searched, by their distance to the arena edge, and the distances used.
    const waiting: number[][] = []
    const used: number[] = []
    const wait = (at: number, distance: number) => {
      const queue = waiting[distance] ?? []
      waiting[distance] = queue
      if (queue.length === 0) used.push(distance)
      queue.push(at)
    }
    const sizes = [0]
    /** Follow the ground eight-connected to (`x`, `y`), and label it open or a new pocket. */
    const resolve = (x: number, y: number) => {
      const reached = [y * size + x]
      label(x, y, SEARCHING)
      let nearest = toEdge(x, y)
      wait(y * size + x, nearest)
      let pending = 1
      let open = false
      while (pending > 0 && !open) {
        while ((waiting[nearest]?.length ?? 0) === 0) nearest++
        const at = (waiting[nearest] as number[]).pop() as number
        pending--
        if (nearest === 0) open = true
        const cx = at % size
        const cy = (at - cx) / size
        for (let ny = Math.max(0, cy - 1); !open && ny <= Math.min(size - 1, cy + 1); ny++)
          for (let nx = Math.max(0, cx - 1); !open && nx <= Math.min(size - 1, cx + 1); nx++) {
            if (!passable(nx, ny)) continue
            const known = labelOf(nx, ny)
            if (known === OPEN_GROUND) open = true
            if (known !== 0) continue
            label(nx, ny, SEARCHING)
            reached.push(ny * size + nx)
            const distance = toEdge(nx, ny)
            wait(ny * size + nx, distance)
            pending++
            nearest = Math.min(nearest, distance)
          }
      }
      for (const distance of used) (waiting[distance] as number[]).length = 0
      used.length = 0
      const value = open ? OPEN_GROUND : sizes.length
      if (!open) sizes.push(reached.length)
      const inside: number[] = []
      for (const at of reached) {
        const cx = at % size
        const cy = (at - cx) / size
        label(cx, cy, value)
        if (open && inBox(cx, cy)) inside.push(index(cx, cy))
      }
      // Open ground is open throughout: label the rest of it in the box at once, so the rim's
      // other cells need no search of their own.
      while (inside.length > 0) {
        const at = inside.pop() as number
        const cx = at % width
        const cy = (at - cx) / width
        for (let ny = Math.max(0, cy - 1); ny <= Math.min(height - 1, cy + 1); ny++)
          for (let nx = Math.max(0, cx - 1); nx <= Math.min(width - 1, cx + 1); nx++) {
            const next = ny * width + nx
            if (state[next] !== OPEN || region[next] !== 0) continue
            region[next] = OPEN_GROUND
            inside.push(next)
          }
      }
    }
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        if ((x === x0 || x === x1 || y === y0 || y === y1) && state[index(x, y)] === OPEN)
          if (labelOf(x, y) === 0) resolve(x, y)
    for (let at = 0; at < state.length; at++) {
      if (state[at] !== 0 || region[at] !== 0) continue
      region[at] = sizes.length
      sizes.push(flood([at], region, sizes.length))
    }
    const claim = sizes.reduce((sum, cells) => sum + cells, 0)
    let kept = claim
    for (const { x, y } of cells) {
      let open = toEdge(x, y) === 0
      const opened = new Set<number>()
      for (let ny = Math.max(0, y - 1); ny <= Math.min(size - 1, y + 1); ny++)
        for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx++) {
          const enclosed = inBox(nx, ny) && state[index(nx, ny)] === 0
          if (!enclosed && !passable(nx, ny)) continue
          if (!enclosed && labelOf(nx, ny) === 0) {
            // Open ground in the box a search ended early in is open; past the box, find out.
            if (inBox(nx, ny)) {
              open = true
              continue
            }
            resolve(nx, ny)
          }
          const known = labelOf(nx, ny)
          if (known === OPEN_GROUND) open = true
          else if (known > 0) opened.add(known)
        }
      if (!open) continue
      let lost = 0
      for (const id of opened) lost += sizes[id] as number
      kept = Math.min(kept, claim - lost)
    }
    return { claim, kept }
  }
  return { won, holds, claimUnderOneCut }
}

/**
 * Turn every exposed corner of a wall into a 45° staircase. A corner qualifies with `CHAMFER`
 * straight cells on both sides and neither neighbour on the arena edge; from `CHAMFER` cells
 * before it, the staircase steps once in the new direction and once in the old, `CHAMFER` times,
 * ending where the straight wall did, so the pixel count stays the same.
 */
export const chamferWall = (wall: readonly ArenaPixel[], size: number): ArenaPixel[] => {
  const out = [...wall]
  const step = (j: number) => {
    const a = out[j - 1] as ArenaPixel
    const b = out[j] as ArenaPixel
    return { x: b.x - a.x, y: b.y - a.y }
  }
  const same = (a: ArenaPixel, b: ArenaPixel) => a.x === b.x && a.y === b.y
  const onEdge = ({ x, y }: ArenaPixel) => x === 0 || y === 0 || x === size - 1 || y === size - 1
  let i = CHAMFER
  while (i < out.length - CHAMFER) {
    const into = step(i)
    const away = step(i + 1)
    let straight =
      !same(into, away) && !onEdge(out[i - 1] as ArenaPixel) && !onEdge(out[i + 1] as ArenaPixel)
    for (let j = i - CHAMFER + 1; straight && j <= i; j++) straight = same(step(j), into)
    for (let j = i + 1; straight && j <= i + CHAMFER; j++) straight = same(step(j), away)
    if (!straight) {
      i++
      continue
    }
    let { x, y } = out[i - CHAMFER] as ArenaPixel
    const stairs: ArenaPixel[] = [{ x, y }]
    for (let k = 0; k < CHAMFER; k++) {
      x += away.x
      y += away.y
      stairs.push({ x, y })
      x += into.x
      y += into.y
      stairs.push({ x, y })
    }
    out.splice(i - CHAMFER, 2 * CHAMFER + 1, ...stairs)
    i += CHAMFER + 1
  }
  return out
}

/**
 * The wall as one line per painter, in pairs from both anchors: A-lines take the next cells inward
 * from A, B-lines the next from B, reversed so each starts beside the line before it. The wall is
 * shared evenly, at most `charges` each, so a short wall still gives every painter a part. Always
 * `painters` lines; only a wall shorter than the group leaves some empty.
 */
export const pairLines = <Pixel>(
  wall: readonly Pixel[],
  painters: number,
  charges: number,
): Pixel[][] => {
  // Every painter takes the even share, and the first few one pixel more for the remainder.
  const base = Math.floor(wall.length / painters)
  const extra = wall.length % painters
  const lines: Pixel[][] = []
  let lo = 0
  let hi = wall.length
  for (let k = 0; k < painters; k++) {
    const share = Math.min(charges, base + (k < extra ? 1 : 0))
    if (k % 2 === 0) {
      lines.push(wall.slice(lo, Math.min(lo + share, hi)))
      lo = Math.min(lo + share, hi)
    } else {
      lines.push(wall.slice(Math.max(hi - share, lo), hi).reverse())
      hi = Math.max(hi - share, lo)
    }
  }
  return lines
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1

/**
 * The default planner: the best few distinct walls against the team's border, each chamfered where
 * the budget allows and ranked by what it encloses, split into paired lines, with guard zones on
 * the team's cells beside each anchor. With a focus, a wall that does not hold it is skipped. In
 * `max-capture` corners stay square; in `safe` the wall also has pillars.
 */
export const borderBoxPlanner: CapturePlanner = ({
  map,
  team,
  painters,
  guards,
  charges,
  focus,
  mode = 'balanced',
}) => {
  const shaped = (wall: ArenaPixel[], candidate: Candidate) =>
    mode === 'safe' ? withPillars(map, team, wall, candidate) : wall
  // Both ends' recesses come out of what the wall itself may cost.
  const budget = Math.max(0, painters * charges - 2 * CAPTURE_RECESS)
  const unpainted = (wall: readonly ArenaPixel[]) => wall.filter((cell) => !owns(map, team, cell))
  const walls: { candidate: Candidate; wall: ArenaPixel[]; bounds: Box; score: number }[] = []
  const filled: Candidate[] = []
  // Closed walls that overlap no earlier one: the distinct proposals found so far.
  const distinct: Box[] = []
  const boxes = new Map<Candidate, Box>()
  const boxOf = (candidate: Candidate): Box => {
    const known = boxes.get(candidate)
    if (known !== undefined) return known
    const bounds = boundsOf(candidate)
    boxes.set(candidate, bounds)
    return bounds
  }
  const fill = (candidate: Candidate) => {
    filled.push(candidate)
    const bounds = boxOf(candidate)
    const square = shaped(wallOf(candidate), candidate)
    // A chamfer can trade the team's cells for ones to paint; keep the square wall past the budget.
    const chamfered =
      mode === 'max-capture' ? square : shaped(chamferWall(wallOf(candidate), map.size), candidate)
    const wall = unpainted(chamfered).length <= budget ? chamfered : square
    // A pillar that reaches past the border the search priced can take a safe wall over budget.
    if (mode === 'safe' && unpainted(wall).length > budget) return
    const { won, holds } = enclosure(map, team, bounds, wall)
    if (won === 0 || (focus !== undefined && !holds(focus))) return
    walls.push({ candidate, wall, bounds, score: won * candidate.reach })
    if (!distinct.some((other) => overlaps(other, bounds))) distinct.push(bounds)
  }
  /**
   * Fill `queue` round the stretches of border, best estimate first: each round, every stretch
   * gets one more, so near-copies of one wall cannot use the fills and a stretch that leaks keeps
   * its fallbacks. With `apart`, while proposal slots remain, a candidate that overlaps a closed
   * wall waits in the returned list, so every wall that could add a proposal gets its turn first.
   */
  const rounds = (queue: Candidate[], apart: boolean): Candidate[] => {
    const crowded: Candidate[] = []
    for (let round = 0; queue.length > 0 && filled.length < KEEP; round++) {
      const later: Candidate[] = []
      for (const candidate of queue) {
        if (filled.length === KEEP) break
        if (
          apart &&
          distinct.length < PROPOSALS &&
          walls.some((other) => overlaps(other.bounds, boxOf(candidate)))
        ) {
          crowded.push(candidate)
          continue
        }
        const shared = filled.filter(
          (other) =>
            other.front === candidate.front &&
            other.from <= candidate.to &&
            candidate.from <= other.to,
        ).length
        if (shared > round) later.push(candidate)
        else fill(candidate)
      }
      queue = later
    }
    // Waiting walls collect in round order; their turn comes best estimate first again.
    return crowded.sort((a, b) => b.score - a.score)
  }
  // The prefix sums and border profiles cover the whole arena, so both searches share them.
  const fronts = frontsOf(map, team)
  const search = (spans: ReadonlySet<number>) =>
    rounds(rounds(bestWalls(fronts, map.size, budget, mode, spans, focus), true), false)
  // A safe wall must keep `SAFE_KEEP` of its ground whichever pixel of it one cut takes. Checked,
  // not assumed: only for the few walls that would be proposed, against every pixel the team paints.
  const holdsUnderOneCut = ({ wall, bounds }: (typeof walls)[number]) => {
    const { claim, kept } = enclosure(map, team, bounds, wall).claimUnderOneCut(unpainted(wall))
    return claim > 0 && kept >= SAFE_KEEP * claim
  }
  /**
   * Best enclosure first, each wall kept unless it overlaps one already kept or, in `safe`, fails
   * its cut check. At most `SAFE_CHECKS` walls are checked, so walls that keep failing cost a
   * bounded time.
   */
  const choose = (): typeof walls => {
    walls.sort((a, b) => b.score - a.score)
    const chosen: typeof walls = []
    let checks = 0
    for (const wall of walls) {
      if (chosen.length === PROPOSALS) break
      if (chosen.some((other) => overlaps(other.bounds, wall.bounds))) continue
      if (mode === 'safe') {
        if (checks === SAFE_CHECKS) break
        checks++
        if (!holdsUnderOneCut(wall)) continue
      }
      chosen.push(wall)
    }
    return chosen
  }
  search(sideSpans(budget))
  let chosen = choose()
  // Nothing proposable at the usual widths, as on a frontage narrower than the shortest of them,
  // or where every such safe wall fails its cut check: try narrower walls, from fresh fills. A
  // search that found a proposal is never changed by this.
  if (chosen.length === 0) {
    walls.length = 0
    filled.length = 0
    distinct.length = 0
    search(shortSpans(budget))
    chosen = choose()
  }
  return chosen.map(({ candidate, wall }) => {
    const { front, from, to, far } = candidate
    const { border, cell } = front
    // The border along the first lines from the anchor; past an empty leg, the territory the far
    // side meets, deeper along that line.
    const along = (end: number, inward: number, cells: number) =>
      far >= (border[end] as number)
        ? Array.from({ length: Math.min(cells, map.size - far) }, (_, k) =>
            cell(end, far + k),
          ).filter((pixel) => owns(map, team, pixel))
        : Array.from({ length: Math.min(cells, to - from + 1) }, (_, k) => {
            const line = end + inward * k
            return cell(line, border[line] as number)
          })
    // Where the wall's end crosses the team's cells, the painter starts past them: the anchor's
    // cells start on the owned cell beside that first pixel and run back over them to the end.
    // `held` guards share the anchor, nearest first, `GUARD_MARGIN` cells each.
    const anchor = (end: readonly ArenaPixel[], inward: number, held: number) => {
      const cells = GUARD_MARGIN * held
      const first = end.findIndex((pixel) => !owns(map, team, pixel))
      const crossed = end.slice(0, Math.max(0, first)).reverse()
      const near = [...crossed, ...along(inward > 0 ? from : to, inward, cells)]
      return { held, cells, near, next: 0, strip: [] as ArenaPixel[] }
    }
    const anchors = [
      anchor(wall, 1, Math.max(1, Math.ceil(guards / 2))),
      anchor([...wall].reverse(), -1, Math.max(1, Math.floor(guards / 2))),
    ] as const
    // The `CAPTURE_RECESS` team cells nearest the first pixel painted from an end, deepest first:
    // the cells the wall crosses before it, and the team's cells deeper along the end's own line,
    // from the border, or past the far side where that leg is empty.
    const recess = (end: readonly ArenaPixel[], line: number): ArenaPixel[] => {
      const first = end.findIndex((pixel) => !owns(map, team, pixel))
      const deeper: ArenaPixel[] = []
      for (let depth = Math.max(border[line] as number, far + 1); depth < map.size; depth++) {
        const pixel = cell(line, depth)
        if (deeper.length === CAPTURE_RECESS || !owns(map, team, pixel)) break
        deeper.push(pixel)
      }
      return [...deeper.reverse(), ...end.slice(0, Math.max(0, first))].slice(-CAPTURE_RECESS)
    }
    const key = ({ x, y }: ArenaPixel) => y * map.size + x
    const recessA = recess(wall, from)
    const inA = new Set(recessA.map(key))
    const recessB = recess([...wall].reverse(), to)
      .filter((pixel) => !inA.has(key(pixel)))
      .reverse()
    const open = [...recessA, ...unpainted(wall), ...recessB]
    // A guard's cells are never another's. The anchors claim their nearest cells in turn, so where
    // their strips meet, neither takes every cell the other's guards need.
    const taken = new Set<number>()
    for (let claimed = true; claimed; ) {
      claimed = false
      for (const end of anchors) {
        while (end.strip.length < end.cells && end.next < end.near.length) {
          const pixel = end.near[end.next++] as ArenaPixel
          if (taken.has(key(pixel))) continue
          taken.add(key(pixel))
          end.strip.push(pixel)
          claimed = true
          break
        }
      }
    }
    const [atA, atB] = anchors.map(({ strip, held }) =>
      Array.from({ length: held }, (_, k) =>
        strip.slice(
          Math.floor((k * strip.length) / held),
          Math.floor(((k + 1) * strip.length) / held),
        ),
      ),
    ) as [ArenaPixel[][], ArenaPixel[][]]
    // Guards alternate A, B, A, B; a lone guard holds both anchors.
    const guardZones =
      guards === 1
        ? [[...(atA[0] ?? []), ...(atB[0] ?? [])]]
        : Array.from({ length: guards }, (_, k) => (k % 2 === 0 ? atA : atB)[k >> 1] ?? [])
    return { lines: pairLines(open, painters, charges), wall: open, guardZones }
  })
}
