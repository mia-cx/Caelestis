import {
  type ArenaPixel,
  arenaToWorld,
  borderBoxPlanner,
  type CaptureDistribution,
  type CapturePlanMode,
  decodePng,
  drawnWall,
  MAX_CAPTURE_LINE_PIXELS,
  NO_TEAM,
  PALETTE_RGB,
  type RegionShapePixels,
  simulateCapture,
  TERRITORY_CHARGES,
  TERRITORY_TEAMS,
  type TerritoryMap,
  type TerritoryTeam,
  territoryMapFromImage,
  worldToArena,
} from '@caelestis/shared'
import { enclosedArea } from './capture-scene.js'

/**
 * One planning pass, from Wplace's snapshot bytes to proposals an administrator can publish. It
 * imports nothing from the page, so the planner worker and the inline fallback run the same code.
 */

export interface PlanRequest {
  /** `/territory/snapshot`, as Wplace served it. */
  readonly snapshot: Uint8Array
  readonly team: TerritoryTeam
  readonly painters: number
  readonly guards: number
  /**
   * The arena pixel every planned proposal must hold: where the host centres the map. Without one,
   * as with the map centred off the arena, only the drawn wall is planned.
   */
  readonly focus?: ArenaPixel
  readonly mode: CapturePlanMode
  /** Cells each wall end reaches into the team's territory: the lobby's `captureAnchorInset`. */
  readonly inset: number
  /** A wall the host drew, as flat world coordinates, and how the lobby would cut it now. */
  readonly drawn?: {
    readonly pixels: readonly number[]
    /** Members who paint the wall or stand by: `capturePainterCount`. */
    readonly painters: number
    readonly distribution: CaptureDistribution
  }
}

export interface PlannedProposal {
  /** What it reads as, e.g. "Into purple, on the canvas edge". */
  readonly label: string
  readonly gained: number
  readonly pixels: number
  /** The wall's pixels to paint from anchor A to anchor B, or out from A, as flat world coordinates. */
  readonly wall: readonly number[]
  /**
   * The wall's ends that reach the team's territory: 2 for the planner's, and for a drawn wall
   * as `DrawnWall` counts them. A wall with 1 locks in as a spur.
   */
  readonly anchors: 0 | 1 | 2
  /** How many of `wall`'s cells each end's recess holds, A then B. */
  readonly recess: readonly [number, number]
  /** Each guard's zone, likewise. */
  readonly guardZones: readonly (readonly number[])[]
  readonly area: RegionShapePixels | null
  /** The host drew it. */
  readonly own: boolean
  /** Pixels Wplace would refuse in slot order; always 0 for the planner's own walls. */
  readonly refused: number
}

const toWorld = (line: readonly ArenaPixel[]): number[] =>
  line.flatMap((pixel) => {
    const world = arenaToWorld(pixel)
    return [world.x, world.y]
  })

/**
 * The team a wall mostly cuts into, and whether it runs along the canvas edge, after `lead`. The
 * team's own pixels on it, its anchors' recesses, cut into nobody.
 */
export const proposalLabel = (
  map: TerritoryMap,
  team: TerritoryTeam,
  wall: readonly ArenaPixel[],
  lead = 'Into',
): string => {
  const counts = new Map<number, number>()
  let edge = false
  const last = map.size - 1
  for (const { x, y } of wall) {
    const owner = map.owner[y * map.size + x] as number
    if (owner !== team) counts.set(owner, (counts.get(owner) ?? 0) + 1)
    edge ||= x === 0 || y === 0 || x === last || y === last
  }
  const [enemy] =
    [...counts].filter(([owner]) => owner !== NO_TEAM).sort((a, b) => b[1] - a[1])[0] ?? []
  const name =
    enemy === undefined
      ? 'open ground'
      : (TERRITORY_TEAMS[enemy as TerritoryTeam]?.key ?? 'open ground')
  return `${lead} ${name}${edge ? ', on the canvas edge' : ''}`
}

/**
 * The host's drawn wall as a proposal, refused pixels and all, so the card can say why it can't
 * be locked in.
 */
const drawnProposal = (
  map: TerritoryMap,
  team: TerritoryTeam,
  guards: number,
  inset: number,
  { pixels, painters, distribution }: NonNullable<PlanRequest['drawn']>,
): PlannedProposal => {
  const drawn: ArenaPixel[] = []
  for (let at = 0; at + 1 < pixels.length; at += 2) {
    const local = worldToArena({ x: pixels[at] as number, y: pixels[at + 1] as number })
    if (local !== null) drawn.push(local)
  }
  const charges = MAX_CAPTURE_LINE_PIXELS
  const plan = drawnWall({ map, team, drawn, painters, guards, distribution, charges, inset })
  const { outcome } = plan
  const wall = toWorld(plan.wall)
  return {
    label: proposalLabel(map, team, plan.wall, 'Your wall into'),
    gained: outcome.gained,
    pixels: outcome.painted + outcome.refused,
    wall,
    anchors: plan.anchors,
    recess: plan.recess,
    guardZones: plan.guardZones.map(toWorld),
    area: enclosedArea(map, team, [wall], outcome.map),
    own: true,
    refused: outcome.refused,
  }
}

/**
 * Plan from a snapshot: the host's drawn wall first, when there is one, then the planner's. The
 * planner's shape is its defence; one simulation per plan only confirms that it closes, and serves
 * its score and hatched area.
 */
export const planProposals = async ({
  snapshot,
  team,
  painters,
  guards,
  focus,
  mode,
  inset,
  drawn,
}: PlanRequest): Promise<PlannedProposal[]> => {
  const map = territoryMapFromImage(await decodePng(snapshot), PALETTE_RGB)
  const charges = TERRITORY_CHARGES
  const plans =
    focus === undefined
      ? []
      : borderBoxPlanner({ map, team, painters, guards, charges, focus, mode, inset })
  const own = drawn === undefined ? [] : [drawnProposal(map, team, guards, inset, drawn)]
  return [
    ...own,
    ...plans.flatMap((plan) => {
      const outcome = simulateCapture(map, team, plan)
      if (outcome.refused > 0 || outcome.gained <= 0) return []
      const wall = toWorld(plan.wall)
      return [
        {
          label: proposalLabel(map, team, plan.wall),
          gained: outcome.gained,
          pixels: outcome.painted,
          wall,
          anchors: 2 as const,
          recess: plan.recess,
          guardZones: plan.guardZones.map(toWorld),
          area: enclosedArea(map, team, [wall], outcome.map),
          own: false,
          refused: 0,
        },
      ]
    }),
  ]
}

/** A locked wall measured against one of Wplace's snapshots, off the page's thread. */
export interface WallRequest {
  /** `/territory/snapshot`, as Wplace served it. */
  readonly snapshot: Uint8Array
  readonly team: TerritoryTeam
  /** The wall's pixels, as flat world coordinates. */
  readonly wall: readonly number[]
}

/** What a wall closes on a snapshot: see `wallCentre`. */
export interface WallCentre {
  /**
   * Arena pixels, as `y * size + x`, that the team doesn't hold and holds once the wall is
   * painted and filled, past what Wplace fills without it; the wall's own left out.
   */
  readonly centre: Uint32Array
  /** The wall's pixels the team doesn't hold yet. */
  readonly unheld: number
}

const arenaWall = (wall: readonly number[]): ArenaPixel[] =>
  Array.from({ length: wall.length / 2 }, (_, at) =>
    worldToArena({ x: wall[2 * at] as number, y: wall[2 * at + 1] as number }),
  ).filter((pixel): pixel is ArenaPixel => pixel !== null)

/** Who holds each arena pixel once `wall` is painted on `map` and Wplace fills what it closes. */
const paintedOn = (map: TerritoryMap, team: TerritoryTeam, wall: readonly ArenaPixel[]) =>
  simulateCapture(map, team, { lines: [wall] }).map.owner

/**
 * The ground a wall itself closes on a snapshot, so a lobby's result counts its own claim alone,
 * and still knows it once the team holds it.
 */
export const wallCentre = async ({ snapshot, team, wall }: WallRequest): Promise<WallCentre> => {
  const map = territoryMapFromImage(await decodePng(snapshot), PALETTE_RGB)
  const pixels = arenaWall(wall)
  const own = new Set(pixels.map(({ x, y }) => y * map.size + x))
  const after = paintedOn(map, team, pixels)
  const anyway = paintedOn(map, team, [])
  const centre: number[] = []
  for (let at = 0; at < after.length; at++)
    if (after[at] === team && map.owner[at] !== team && anyway[at] !== team && !own.has(at))
      centre.push(at)
  const unheld = pixels.filter(({ x, y }) => map.owner[y * map.size + x] !== team).length
  return { centre: Uint32Array.from(centre), unheld }
}

/**
 * Whether Wplace would fill every one of `open`, arena pixels as in `WallCentre`, with the wall
 * as the snapshot has it: false when a gap past the wall's ends lets them out.
 */
export const wallFills = async ({
  open,
  ...request
}: WallRequest & { readonly open: Uint32Array }): Promise<boolean> => {
  const map = territoryMapFromImage(await decodePng(request.snapshot), PALETTE_RGB)
  const after = paintedOn(map, request.team, arenaWall(request.wall))
  return open.every((at) => after[at] === request.team)
}

/** A job for the planner worker: a plan, or a measure of a locked wall. */
export type PlannerJob =
  | ({ readonly kind: 'plan' } & PlanRequest)
  | ({ readonly kind: 'centre' } & WallRequest)
  | ({ readonly kind: 'fills'; readonly open: Uint32Array } & WallRequest)

/** What each job answers. */
export interface PlannerResults {
  readonly plan: PlannedProposal[]
  readonly centre: WallCentre
  readonly fills: boolean
}

/** A job run here, as the worker would run it: where the page allows no worker. */
export const runPlannerJob = <Job extends PlannerJob>(
  job: Job,
): Promise<PlannerResults[Job['kind']]> =>
  (job.kind === 'plan'
    ? planProposals(job)
    : job.kind === 'centre'
      ? wallCentre(job)
      : wallFills(job)) as Promise<PlannerResults[Job['kind']]>
