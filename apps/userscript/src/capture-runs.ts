import plannerSource from 'worker:capture-planner'
import {
  type ArenaPixel,
  CAPTURE_BOUNDS,
  CAPTURE_PLAN_MODES,
  type CaptureBounds,
  type CaptureMember,
  type CapturePlanMode,
  type CaptureRun,
  type CaptureSettings,
  captureAnchorInset,
  captureCoordinatorIndex,
  captureCoverage,
  captureEndsAt,
  captureEveryone,
  captureGuardCount,
  captureHostIndex,
  captureLead,
  captureLines,
  captureLinesDrafted,
  captureLockLimit,
  capturePainterCount,
  capturePaints,
  captureReady,
  captureShortfall,
  captureSlot,
  captureStep,
  captureSteps,
  captureWall,
  captureWatching,
  DEFAULT_CAPTURE_SETTINGS,
  decodePng,
  decodePresenceDraftMask,
  GUARD_MARGIN,
  isCaptureGuard,
  isCaptureReserve,
  isEventServer,
  latLngToCanvasPixel,
  MAX_CAPTURE_PAINTERS,
  maxCaptureGuards,
  NARROW_CAPTURE_BOUNDS,
  normaliseCaptureCode,
  normaliseCaptureSettings,
  PALETTE_RGB,
  packBits,
  type RegionDocument,
  type RegionShapePixels,
  TERRITORY_ARENA,
  TERRITORY_TEAMS,
  type TerritoryMap,
  type TerritoryTeam,
  TILE_SIZE,
  territoryEventLive,
  territoryMapFromImage,
  worldToArena,
} from '@caelestis/shared'
import type { CaelestisElement, CaptureRunIntent, CaptureRunModel } from '@caelestis/ui/elements'
import { type CaptureCue, primeCaptureAudio, scheduleCaptureCues } from './capture-cues.js'
import { reachGroups } from './capture-groups.js'
import {
  type PlannedProposal,
  type PlannerJob,
  type PlannerResults,
  runPlannerJob,
} from './capture-planning.js'
import { shareRtt } from './capture-rtt.js'
import {
  anchorRects,
  anchorWatch,
  approachPath,
  type CaptureItem,
  type CaptureItemKind,
  caterpillarFrames,
  enclosedArea,
  linePixels,
  pixelMask,
} from './capture-scene.js'
import { observeWplaceTiming } from './capture-timing.js'
import {
  isCaptureModeActive,
  onClaimEditorChange,
  startCaptureMode,
  stopClaimMode,
} from './claim-editor.js'
import { log, warn } from './debug.js'
import { comparisonDraftPixelAt } from './draft-pixels.js'
import { eventTeam, eventTeamUnjoined, readEventTeam } from './event-team.js'
import type { Stop } from './listeners.js'
import { getMap, type MapLike, mapCaptureMissed, onMapAttached } from './map-handle.js'
import { requestMapFrame, viewportCentre } from './map-view.js'
import {
  type CaptureView,
  captureViews,
  localClock,
  onPresenceChange,
  sendCapture,
  sessionDrafts,
  setPresenceTeam,
  syncCaptureClock,
  useLobbyServer,
} from './presence-client.js'
import { presenceCss } from './presence-colour.js'
import { hasServerAdminToken, serverLabel } from './server-connections.js'
import { getState, onStateChange, type ServerConnection } from './settings.js'
import { LOCAL_KEY_PREFIX, storedValue, storeValue } from './stored-values.js'
import { navigateTo } from './templates/navigate.js'
import { applyWplaceTheme } from './ui/theme.js'
import { accountIdentity } from './wplace-account.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/**
 * Capture lobbies in Wplace's territory event, from this tab's side.
 *
 * Lobbies live in a server's presence room (`presence-client` holds them). This module lists the
 * team's lobbies, shows the one this painter is in, plans walls live from Wplace's territory map
 * for the lobby's host until one is locked in, reports how much of this painter's leg is
 * drafted, draws every leg on the map, and counts down to this painter's slot, where they press
 * Paint themselves.
 *
 * Slots are on the server's clock. Joining and starting each sync this tab's clock against the
 * server's, so a slot lands at the same instant in every browser whatever its latency or skew.
 */

const ELEMENT_ID = 'caelestis-capture-run'
/** How often Wplace refreshes its territory map; guards and planning read it no more often. */
const SNAPSHOT_MS = 5_000
/** How long a painter's read of the map counts toward their leg when it can't be read again. */
const HELD_MAP_MS = 30_000
/** How long after a guard's slot their anchor is first checked, so the start can land. */
const WATCH_GRACE_MS = 3_000
/** How often a member's drafted count is re-read and the countdown redrawn. */
const TICK_MS = 100
/** How long a code typed to join a private lobby has for its lobby to arrive. */
const CODE_ANSWER_MS = 4_000
/** Counts code joins, so only the latest says it failed. */
let codeAttempts = 0
/** How long the card stays on "done" after the last slot before it may be closed. */
const DONE_AFTER_MS = 3_000
/** Room to schedule a cue that is due now, so Web Audio does not drop it as already past. */
const CUE_LEAD_MS = 20
/** How far a better clock sample must move an armed slot before its beeps move with it. */
const CUE_RETIME_MS = 20
/** The most often a member reports their drafted count; the latest count goes each time. */
const DRAFTED_REPORT_MS = 1_000
/** How long a failed team lookup waits before trying again. */
const TEAM_RETRY_MS = 5_000
/** How long a failed plan map load waits before trying again. */
const PLAN_RETRY_MS = 5_000
/** The share of the view the arena must fill for the card to show. */
const ARENA_VIEW_SHARE = 0.25

interface Proposal extends PlannedProposal {
  /** The wall's two anchors, so it names the same shape across passes. */
  readonly id: string
  /** The drawing and leg split it was planned for: see `drawnCut`. */
  readonly cut: string
  /** The anchor inset it was planned for. */
  readonly inset: number
}

let proposals: readonly Proposal[] = []
let message: string | undefined
/** Whether the capture lobby card is switched on and started. */
let running = false
let element: CaelestisElement<'caelestis-capture-run'> | null = null
let timer: ReturnType<typeof setInterval> | null = null
/**
 * An armed slot: its server, the run, place and start it was armed for, when it comes on this
 * tab's clock, and what cancels it.
 */
interface Armed {
  readonly server: string
  readonly key: string
  readonly at: number
  readonly disarm: () => void
}

/**
 * The one slot this tab is armed for. A tab has one native draft, and Paint submits all of it, so
 * it serves one wall at a time: the first slot armed keeps the tab, whichever lobby the card shows,
 * until it fires or the tab no longer holds its place. Only then may the next slot arm.
 */
let armed: Armed | null = null
/** When this tab last reported its drafted count, so drafting never floods the socket. */
let draftedSentAt = Number.NEGATIVE_INFINITY
/** The place, as server, lobby, session, cut and seat, this tab last said has a Ready button. */
let readySaid: string | null = null
let teamTriedAt = Number.NEGATIVE_INFINITY
let joinedRun: string | null = null

/** An event server's lobbies, with the one this tab's session paints in or watches. */
interface Shown extends CaptureView {
  readonly run: CaptureRun | null
}

/** Every event server's lobbies as this tab sees them. */
const eventViews = (): Shown[] =>
  captureViews()
    .filter((view) => isEventServer(view.server.info))
    .map((view) => ({
      ...view,
      run:
        // A member who left a finished lobby keeps their place in it but is no longer in it.
        view.runs.find(
          (run) =>
            captureEveryone(run).some(
              ({ sessionId, left }) => sessionId === view.sessionId && !left,
            ) || captureWatching(run).some(({ sessionId }) => sessionId === view.sessionId),
        ) ?? null,
    }))

/** The server whose lobby this tab shows, so a lobby on another server never takes the card over. */
let lobbyServer: string | null = null

/**
 * This painter's part in a started lobby: `ahead` while their own slot is ahead on the server's
 * clock or they guard an anchor, which is watched for as long as the lobby lasts; `over` once their
 * slot has passed, or when they have none; `unknown` while the server's clock is not yet synced,
 * since this tab's own clock can be seconds off it.
 */
const partIn = (view: Shown): 'ahead' | 'over' | 'unknown' => {
  const { run, clockOffset } = view
  const mine = memberIndex(view)
  if (run?.startsAt == null || mine < 0) return 'over'
  if (isCaptureGuard(run, mine)) return 'ahead'
  // An empty leg or a reserve place has no slot.
  const slot = idle(run, mine) ? null : captureSlot(run, mine)
  if (slot === null) return 'over'
  if (clockOffset === null) return 'unknown'
  return slot > localClock() + clockOffset ? 'ahead' : 'over'
}

/**
 * The event server this tab coordinates on: the one whose lobby it is in, else one it can open a
 * lobby on, else the first. A tab is in one lobby at a time, and everything about it goes to that
 * lobby's server; outside one, the card lists the lobbies of every event server.
 *
 * A lobby where this painter still has a slot ahead or an anchor to guard wins over the lobby this
 * tab showed, so a server that reconnects and hands back a started place still gets its slot
 * painted; otherwise the one already shown stays. Until that server's clock is synced, its lobby
 * is shown, so its clock is synced and a slot that is still ahead can be armed, but only for now:
 * the lobby this tab remembers showing stays its choice until the sync settles it.
 */
const active = (): Shown | null => {
  const views = eventViews()
  const inLobby = views.filter((view) => view.run !== null)
  const parts = new Map(inLobby.map((view) => [view, partIn(view)]))
  const ahead = inLobby.filter((view) => parts.get(view) === 'ahead')
  const unknown = inLobby.filter((view) => parts.get(view) === 'unknown')
  const pool = ahead.length > 0 ? ahead : unknown.length > 0 ? unknown : inLobby
  // The card counts down to the slot the tab beeps for, whichever lobby it showed before.
  const shown =
    pool.find((view) => view.server.url === armed?.server) ??
    pool.find((view) => view.server.url === lobbyServer) ??
    pool[0]
  if (shown === undefined || parts.get(shown) !== 'unknown') lobbyServer = shown?.server.url ?? null
  return shown ?? views.find((view) => view.canWrite) ?? views[0] ?? null
}

/** The lobbies this tab has left for being in another, so each leave goes once. */
const leftForAnother = new Set<string>()

/**
 * Leave every lobby but the one this tab shows, should it be in two: a server it reconnects to
 * can give back a place it held there after it joined a lobby elsewhere. A started lobby holds
 * its members, so only one still gathering is left: a countdown handed back this way, while this
 * painter's slot or anchor is still ahead of them, is shown, and the lobby this tab joined
 * meanwhile is the one it leaves. One whose part for them is over leaves the shown lobby be. While
 * a started lobby's clock is not yet synced, whether their part is over is unknown, so nothing is
 * left until the sync answers.
 */
const leaveOtherLobbies = (shown: Shown | null): void => {
  const views = eventViews()
  if (views.some((view) => partIn(view) === 'unknown')) return
  for (const view of views) {
    const { run } = view
    if (run === null || run.startsAt !== null || view.server.url === shown?.server.url) continue
    const key = `${view.server.url}:${run.id}:${view.sessionId}`
    if (leftForAnother.has(key)) continue
    leftForAnother.add(key)
    sendCapture(view.server, { type: 'capture-leave' })
  }
}

/**
 * A server's name as the panel shows it now. A presence socket keeps the server it opened with, so
 * a rename since then is read from the settings.
 */
const currentLabel = ({ server }: Shown): string =>
  serverLabel(getState().servers.find(({ url }) => url === server.url) ?? server)

/** Whether this tab runs the lobby it is in: as its host, or as an administrator. */
const runsLobby = (view: Shown): boolean =>
  view.run !== null &&
  (hasServerAdminToken(view.server) ||
    captureEveryone(view.run)[captureHostIndex(view.run)]?.sessionId === view.sessionId)

/**
 * This tab's place in its lobby, or -1 outside one, while it waits for the next lock-in, and while
 * it watches: it then sees every leg as someone else's.
 */
const memberIndex = (view: Shown): number =>
  view.run?.members.findIndex((member) => ownSeat(view, member)) ?? -1

/** This tab's entry in its lobby, placed or waiting; none outside one and while it watches. */
const ownEntry = (view: Shown): CaptureMember | undefined =>
  view.run === null ? undefined : captureEveryone(view.run).find((member) => ownSeat(view, member))

/**
 * Whether a place is this tab's own: its session holds it and hasn't left it. A place left behind,
 * as by stepping back to watch after a lock-in, is nobody's until someone joins into it.
 */
const ownSeat = (view: Shown, member: { sessionId: string; left?: true }): boolean =>
  member.sessionId === view.sessionId && member.left !== true

/** Local `localClock()` time of a server time, once this tab's clock is synced. */
const localTime = (view: Shown, serverTime: number): number | null =>
  view.clockOffset === null ? null : serverTime - view.clockOffset

/**
 * Read this painter's team, until it is known. It decides which run this tab sees; everything
 * about a run itself uses the run's own team.
 */
const refreshTeam = async (): Promise<TerritoryTeam | null> => {
  if (eventTeam() === null) teamTriedAt = localClock()
  return readEventTeam()
}

/** Keep event servers told this painter's team, reading it until it is known. */
const syncTeam = (): void => {
  setPresenceTeam(eventTeam())
  if (eventTeam() !== null || accountIdentity() === null) return
  if (localClock() - teamTriedAt < TEAM_RETRY_MS) return
  if (!captureViews().some((view) => isEventServer(view.server.info))) return
  void refreshTeam()
    .then(setPresenceTeam)
    .catch(() => undefined)
}

/**
 * Wplace's territory map as a painter last read it, so a leg's pixels the team already holds count
 * as done: they are painted in its colour already, and Wplace has nothing left to draft there.
 */
let heldMap: { readonly hash: number; readonly map: TerritoryMap; readonly at: number } | null =
  null
let heldLoading = false

/** Read the map again once Wplace has refreshed it. */
const loadHeldMap = async (): Promise<void> => {
  const snapshot = await plannedSnapshot()
  if (snapshot === null) return
  if (heldMap?.hash === snapshot.hash) {
    heldMap = { ...heldMap, at: snapshot.at }
    return
  }
  const image = await decodePng(snapshot.bytes.slice())
  const map = territoryMapFromImage(image, PALETTE_RGB)
  heldMap = { hash: snapshot.hash, map, at: snapshot.at }
}

/** `loadHeldMap`, one read at a time; called while a painter drafts their leg. */
const refreshHeldMap = (): void => {
  if (heldLoading) return
  heldLoading = true
  void loadHeldMap()
    .catch(() => undefined)
    .finally(() => {
      heldLoading = false
    })
}

/** Whether this tab has drafted a pixel in a colour that claims for `team`. */
const draftedPixel = (team: TerritoryTeam, { x, y }: { x: number; y: number }): boolean => {
  const { colour, dark } = TERRITORY_TEAMS[team]
  const tile = { x: Math.floor(x / TILE_SIZE), y: Math.floor(y / TILE_SIZE) }
  const offset = (y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)
  const drafted = comparisonDraftPixelAt(tile, offset)
  return drafted === colour || drafted === dark
}

/**
 * Whether a leg pixel is done for `team`: this tab has drafted it, or the team already holds it on
 * Wplace's map.
 */
const donePixel = (team: TerritoryTeam, pixel: { x: number; y: number }): boolean =>
  draftedPixel(team, pixel) || heldPixel(team, pixel)

/**
 * The map as this tab last read it, while that read is recent: a map that could not be read again
 * for a while may no longer be true.
 */
const freshHeldMap = (): TerritoryMap | null =>
  heldMap !== null && localClock() - heldMap.at < HELD_MAP_MS ? heldMap.map : null

/** Whether `team` holds a pixel on Wplace's map, as this tab last read it. */
const heldPixel = (team: TerritoryTeam, pixel: { x: number; y: number }): boolean => {
  const map = freshHeldMap()
  const local = map === null ? null : worldToArena(pixel)
  return map !== null && local !== null && map.owner[local.y * map.size + local.x] === team
}

/** A lobby's wall, by lobby and cut, as arena pixels. */
const lobbyKey = (run: CaptureRun): string => `${run.id}:${run.cut}`
const arenaWall = (wall: readonly number[]): ArenaPixel[] =>
  linePixels(wall).flatMap((pixel) => worldToArena(pixel) ?? [])

/**
 * The lobby's centre: what its wall closes on a map this tab read before the first slot
 * (`wallCentre`), so a result counts this claim alone, and still knows it once the team holds it.
 * Null while unknown: a wall that closes nothing on a read, as behind a border already cut, tells
 * nothing unless its plan closes nothing either (`CaptureRun.centre`), as a spur's may, and the
 * next read before the first slot tries again. `hash` is the read it last tried.
 */
let claim: {
  readonly key: string
  readonly hash: number
  readonly centre: Uint32Array | null
} | null = null
/** The lobby and read the planner worker is measuring the centre on. */
let claiming: string | null = null

/** Whether this tab knows the lobby's centre. */
const claimKnown = (run: CaptureRun): boolean =>
  claim?.key === lobbyKey(run) && claim.centre !== null

/**
 * Measure the lobby's centre on the planner worker from the latest map read, while it arrived
 * before the first slot, so none of the wall is painted on it yet.
 */
const noteClaim = (view: Shown, run: CaptureRun): void => {
  const wall = captureWall(run)
  const read = snapshotRead
  const key = lobbyKey(run)
  if (wall === null || read === null || claimKnown(run)) return
  if (claim?.key === key && claim.hash === read.hash) return
  const start = run.startsAt === null ? null : localTime(view, run.startsAt)
  if (run.startsAt !== null && (start === null || read.arrived >= start)) return
  const job = `${key}:${read.hash}`
  if (claiming === job) return
  claiming = job
  const planned = run.centre
  void onPlanner({ kind: 'centre', snapshot: read.bytes.slice(), team: run.team, wall })
    .then((centre) => {
      // An answer for a lobby or cut the card has moved on from, or one it already knows.
      const shown = active()?.run
      if (shown == null || lobbyKey(shown) !== key || claimKnown(shown)) return
      const known = centre.length > 0 || planned === 0
      claim = { key, hash: read.hash, centre: known ? centre : null }
      render()
    })
    .catch((error) => warn('capture centre failed', String(error)))
    .finally(() => {
      if (claiming === job) claiming = null
    })
}

/** The wall and centre as the last map read has them, for the lobby and centre it counted. */
let counted: {
  readonly key: string
  readonly missing: number
  readonly open: Uint32Array | null
} | null = null
/**
 * Whether a gap lets the open centre out, as the planner worker last measured it (`wallFills`):
 * for a lobby and its centre, on one read. `checking` is the read it is measuring now.
 */
let leaking: { readonly lobby: string; readonly key: string; readonly leaks: boolean } | null = null
let checking: string | null = null

/**
 * How a lobby's wall stands on Wplace's map as this tab last read it: its pixels the team doesn't
 * hold, and once it holds them all, how much of its centre the team doesn't hold yet, and whether
 * a gap lets that out rather than Wplace filling it on its next refresh. A tab that never learnt
 * the centre before the first slot doesn't know it. Null with no wall, or before a fresh read.
 */
const captureResult = (run: CaptureRun): CaptureRunModel['result'] => {
  const wall = captureWall(run)
  const map = freshHeldMap()
  if (wall === null || map === null || heldMap === null) return null
  const centre = claim?.key === lobbyKey(run) ? claim.centre : null
  const lobby = `${lobbyKey(run)}:${centre === null ? 'unknown' : (claim?.hash ?? 0)}`
  const key = `${heldMap.hash}:${lobby}`
  if (counted?.key !== key) {
    const missing = arenaWall(wall).filter(
      ({ x, y }) => map.owner[y * map.size + x] !== run.team,
    ).length
    counted = { key, missing, open: centre?.filter((at) => map.owner[at] !== run.team) ?? null }
  }
  const { missing, open } = counted
  // A whole wall whose centre the map would still not fill has a gap past its ends. Until the
  // worker answers for this read, the last answer for this lobby stands.
  const whole = missing === 0 && open !== null && open.length > 0
  const snapshot = snapshotRead
  if (whole && leaking?.key !== key && checking !== key && snapshot?.hash === heldMap.hash) {
    checking = key
    const { team } = run
    void onPlanner({ kind: 'fills', snapshot: snapshot.bytes.slice(), team, wall, open })
      .then((fills) => {
        leaking = { lobby, key, leaks: !fills }
        render()
      })
      .catch((error) => warn('capture result failed', String(error)))
      .finally(() => {
        if (checking === key) checking = null
      })
  }
  return {
    missing,
    unfilled: open === null ? null : open.length,
    leaks: whole && leaking?.lobby === lobby && leaking.leaks,
  }
}

/**
 * The lobby's members in the steps of a countdown with no wall: grouped by how far what each
 * drafted is from the team's territory (`reachGroups`). Otherwise why this tab can't group them:
 * it can't see some members' drafts, or a draft spreads too wide to carry its pixels.
 */
const freeGroups = (
  run: CaptureRun,
  server: ServerConnection,
): { readonly groups: string[][] } | { readonly unread: string } => {
  const drafts = sessionDrafts(server)
  const unseen = run.members.filter(({ sessionId }) => !drafts.has(sessionId))
  if (unseen.length > 0)
    return { unread: `Can't see the drafts of ${names(unseen)}. Centre the map on them to start.` }
  const pixels = new Map(
    run.members.map(({ sessionId }) => {
      const draft = drafts.get(sessionId) ?? null
      const bits = draft === null ? null : decodePresenceDraftMask(draft)
      if (draft === null || bits === null) return [sessionId, draft === null ? [] : null]
      const { x, y, w } = draft.rect
      const cells = Array.from(bits).flatMap((bit, at) => (bit === 0 ? [] : [at]))
      return [sessionId, cells.map((at) => ({ x: x + (at % w), y: y + Math.floor(at / w) }))]
    }),
  )
  const wide = run.members.filter(({ sessionId }) => pixels.get(sessionId) === null)
  if (wide.length > 0)
    return { unread: `Can't read the drafts of ${names(wide)}: they spread too wide.` }
  const read = new Map([...pixels].flatMap(([id, cells]) => (cells === null ? [] : [[id, cells]])))
  return { groups: reachGroups(read, (x, y) => heldPixel(run.team, { x, y })) }
}

/** Members' names for a sentence: "Wren", "Wren and Lark", "Wren, Lark and Finch". */
const names = (members: readonly CaptureMember[]): string => {
  const all = members.map(({ painter }) => painter.displayName)
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

const draftedOn = (team: TerritoryTeam, line: readonly number[]): number =>
  linePixels(line).filter((pixel) => donePixel(team, pixel)).length

/** The wall's pixels that are done for `team`, as the packed bits a draft report carries. */
const coveredOn = (team: TerritoryTeam, wall: readonly number[]): string =>
  packBits(Uint8Array.from(linePixels(wall), (pixel) => (donePixel(team, pixel) ? 1 : 0)))

const lobbyCovered = new WeakMap<CaptureRun, ReadonlySet<string>>()

/** The wall's pixels, as `x,y`, that the lobby counts as drafted by anyone. */
const coveredPixels = (run: CaptureRun): ReadonlySet<string> => {
  const known = lobbyCovered.get(run)
  if (known !== undefined) return known
  const coverage = captureCoverage(run)
  const pixels = linePixels(captureWall(run) ?? []).filter((_, at) => coverage[at] !== 0)
  const covered = new Set(pixels.map(({ x, y }) => `${x},${y}`))
  lobbyCovered.set(run, covered)
  return covered
}

/**
 * This painter's own line, split into what is drafted, by this tab or by anyone the lobby counts,
 * and what is left to draft.
 */
const mineCache = new Map<string, readonly CaptureItem[]>()
const mineItems = (
  run: CaptureRun,
  line: readonly number[],
  colour: Rgb,
): readonly CaptureItem[] => {
  const { team } = run
  const pixels = linePixels(line)
  const covered = coveredPixels(run)
  const done = pixels.map((pixel) => covered.has(`${pixel.x},${pixel.y}`) || donePixel(team, pixel))
  const key = `${team}|${line.join(',')}|${done.map(Number).join('')}`
  const cached = mineCache.get(key)
  if (cached !== undefined) return cached
  const drafted = pixelMask(pixels.filter((_, index) => done[index]))
  const left = pixelMask(pixels.filter((_, index) => !done[index]))
  const items = [
    ...(drafted === null ? [] : [masked('mine', drafted, colour)]),
    ...(left === null ? [] : [masked('todo', left, colour)]),
  ]
  // One line at a time: the previous split is never drawn again.
  mineCache.clear()
  mineCache.set(key, items)
  return items
}

/** Wplace's map and the team, read for the plan on screen, with what the map shows from them. */
interface PlanView {
  readonly key: string
  readonly area: RegionShapePixels | null
  /** This painter's caterpillar demo, frame by frame; empty when they are not drafting a line. */
  readonly demo: readonly (readonly { x: number; y: number }[])[]
}
let planView: PlanView | null = null
let planLoading: string | null = null
let planFailed: { readonly key: string; readonly at: number } | null = null
let demoStep = 0

const planKey = (run: CaptureRun, mine: number): string =>
  `${run.id}:${(captureLines(run)[mine] ?? []).join(',')}:${captureWall(run)?.join(',')}`

/** Read the map for a locked wall once, for its enclosed area and this painter's demo. */
const loadPlanView = (run: CaptureRun, mine: number): void => {
  const key = planKey(run, mine)
  if (planView?.key === key || planLoading === key) return
  // A new plan or a new place in it: the old guide and area point at the wrong pixels.
  planView = null
  // A failed load waits before trying again rather than refetching on every tick.
  if (planFailed?.key === key && localClock() - planFailed.at < PLAN_RETRY_MS) return
  planLoading = key
  const { team } = run
  void loadTerritory()
    .then((map) => {
      if (planLoading !== key) return
      if (map === null) {
        planFailed = { key, at: localClock() }
        return
      }
      const line = mine >= 0 ? linePixels(captureLines(run)[mine] ?? []) : []
      const first = line[0]
      planView = {
        key,
        area: enclosedArea(map, team, [captureWall(run) ?? []]),
        demo: first === undefined ? [] : caterpillarFrames(approachPath(map, team, first), line),
      }
      demoStep = 0
      requestMapFrame()
    })
    .catch((error) => {
      planFailed = { key, at: localClock() }
      warn('capture plan view failed', String(error))
    })
    .finally(() => {
      if (planLoading === key) planLoading = null
    })
}

/** Whether every pixel of member `index`'s line is drafted; see `captureLinesDrafted`. */
const lineDrafted = (run: CaptureRun, index: number): boolean => {
  const length = (captureLines(run)[index]?.length ?? 0) / 2
  return length > 0 && (captureLinesDrafted(run)[index] ?? 0) >= length
}

const kindOf = (run: CaptureRun, index: number, mine: number): CaptureItemKind =>
  index === mine ? 'mine' : lineDrafted(run, index) ? 'ready' : 'pending'

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Whether this painter's demo shows: while gathering, until their leg is drafted. */
const demoPlaying = (view: Shown): boolean => {
  const run = view.run
  const mine = memberIndex(view)
  if (run === null || run.startsAt !== null || mine < 0 || planView === null) return false
  return planView.demo.length > 0 && !lineDrafted(run, mine)
}

const itemsCache = new WeakMap<
  CaptureRun,
  { readonly key: string; readonly items: CaptureItem[] }
>()

type Rgb = readonly [number, number, number]

/** A team's colour and its dark shade as unit RGB. */
const teamShades = (team: TerritoryTeam): { readonly colour: Rgb; readonly dark: Rgb } => {
  const { colour, dark } = TERRITORY_TEAMS[team]
  const unit = (index: number): Rgb => {
    const [r, g, b] = PALETTE_RGB[index] ?? [255, 255, 255]
    return [r / 255, g / 255, b / 255]
  }
  return { colour: unit(colour), dark: unit(dark) }
}

const masked = (kind: CaptureItemKind, pixels: RegionShapePixels, colour: Rgb): CaptureItem => ({
  kind,
  rect: pixels.rect,
  pixels,
  colour,
})

const NO_ITEMS: readonly CaptureItem[] = []

/**
 * Remembers the value last built from the same parts, compared by identity. The map asks for the
 * capture items every frame; handing back the same masks lets it skip rebuilding the scene and
 * re-uploading their textures until something they come from changes.
 */
const lastBuilt = <T>(): ((parts: readonly unknown[], build: () => T) => T) => {
  let held: { readonly parts: readonly unknown[]; readonly value: T } | null = null
  return (parts, build) => {
    if (
      held === null ||
      held.parts.length !== parts.length ||
      held.parts.some((part, index) => part !== parts[index])
    )
      held = { parts, value: build() }
    return held.value
  }
}
const candidatesBuilt = lastBuilt<readonly CaptureItem[]>()
const demoBuilt = lastBuilt<CaptureItem | null>()
const shownBuilt = lastBuilt<readonly CaptureItem[]>()

/** Each candidate plan's masks and the team they are coloured for, kept as long as the plan is. */
const proposalItems = new WeakMap<
  Proposal,
  { readonly team: TerritoryTeam; readonly items: readonly CaptureItem[] }
>()

/** A candidate's area, wall and guard zones in its team's colour, built once per plan and team. */
const itemsOf = (proposal: Proposal, team: TerritoryTeam, colour: Rgb): readonly CaptureItem[] => {
  const held = proposalItems.get(proposal)
  if (held?.team === team) return held.items
  const items = [
    ...(proposal.area === null ? [] : [masked('area', proposal.area, colour)]),
    ...[proposal.wall, ...proposal.guardZones].flatMap((line) => {
      const pixels = pixelMask(linePixels(line))
      return pixels === null ? [] : [masked('pending', pixels, colour)]
    }),
  ]
  proposalItems.set(proposal, { team, items })
  return items
}

/**
 * The walls the host is choosing between, while the lobby they were planned for has none locked
 * in. A teammate joining arrives as a new lobby with the same plans, so the same masks come back
 * and the map uploads nothing again. Once the previews hide, the last ones are let go rather than
 * held until the next time plans show.
 */
const candidateItems = (run: CaptureRun, colour: Rgb): readonly CaptureItem[] => {
  if (run.startsAt !== null || captureWall(run) !== null)
    return candidatesBuilt(NO_ITEMS, () => NO_ITEMS)
  // A drawn wall planned for an earlier drawing or leg split shows nothing until its next plan.
  const shown = proposalsFor(run)
    .filter((proposal) => current(run, proposal))
    .map((proposal) => itemsOf(proposal, run.team, colour))
  return candidatesBuilt(shown, () => shown.flat())
}

/**
 * The proposals this lobby can lock in: planned for it, with a zone for each guard it has now and
 * its anchor inset. A join or departure that changes that count, or a new inset, hides them until
 * the next planning pass.
 */
const proposalsFor = (run: CaptureRun): typeof proposals =>
  proposalsRun === run.id
    ? proposals.filter(
        ({ guardZones, inset }) =>
          guardZones.length === captureGuardCount(run) && inset === captureAnchorInset(run),
      )
    : []

/**
 * What this painter's lobby, or the walls the host is choosing between, puts on the map, all in
 * the lobby's team colours: the colour painters paint in for this painter's own leg, their anchor
 * and the shape, and the team's dark shade for everyone else's legs.
 */
export const captureItems = (): readonly CaptureItem[] => {
  if (!running) return NO_ITEMS
  const view = active()
  const run = view?.run ?? null
  if (view === null || run === null) return NO_ITEMS
  const { colour, dark } = teamShades(run.team)
  // A locked wall hides the candidates, and this lets their masks go.
  const candidates = candidateItems(run, colour)
  if (captureWall(run) === null) return candidates
  const mine = memberIndex(view)
  const lines = captureLines(run)
  const key = `${planView?.key ?? ''}|${captureLinesDrafted(run).join(',')}`
  let held = itemsCache.get(run)
  if (held?.key !== key) {
    const items: CaptureItem[] = []
    if (planView?.area) items.push(masked('area', planView.area, colour))
    lines.forEach((line, index) => {
      const pixels = pixelMask(linePixels(line))
      if (pixels !== null) {
        const kind = kindOf(run, index, mine)
        // This painter's own leg is added per frame below, split by what they have drafted.
        if (kind !== 'mine') items.push(masked(kind, pixels, dark))
      }
    })
    for (let index = capturePainterCount(run); index < lines.length; index++)
      for (const rect of anchorRects(run, index, GUARD_MARGIN))
        items.push({ kind: 'anchor', rect, pixels: null, colour: index === mine ? colour : dark })
    held = { key, items }
    itemsCache.set(run, held)
  }
  const myLine = mine < 0 ? undefined : lines[mine]
  const own = myLine === undefined ? NO_ITEMS : mineItems(run, myLine, colour)
  const plan = planView
  // Under reduced motion the guide holds still on the whole route instead of crawling.
  const step =
    plan === null || !demoPlaying(view) ? null : reducedMotion() ? -1 : demoStep % plan.demo.length
  const demo =
    plan === null || step === null
      ? null
      : demoBuilt([plan, step, run.team], () => {
          const frame = pixelMask(step < 0 ? plan.demo.flat() : (plan.demo[step] ?? []))
          return frame === null ? null : masked('demo', frame, colour)
        })
  return shownBuilt([held.items, own, demo], () => [
    ...held.items,
    ...own,
    ...(demo === null ? [] : [demo]),
  ])
}

/**
 * Fly the map to a box of world pixels, with room around a thin line. Never by reloading: that
 * would close this tab's sockets and could drop its place in a lobby.
 */
const flyTo = (rect: { x: number; y: number; w: number; h: number }): void => {
  navigateTo(
    {
      x: rect.x + rect.w / 2,
      y: rect.y + rect.h / 2,
      width: Math.max(rect.w, 40),
      height: Math.max(rect.h, 40),
    },
    { reload: false },
  )
}

/** Wplace's live territory map. */
const loadTerritory = async (): Promise<TerritoryMap | null> => {
  const response = await fetch(`${BACKEND_ORIGIN}/territory/snapshot`)
  if (!response.ok) return null
  const image = await decodePng(new Uint8Array(await response.arrayBuffer()))
  return territoryMapFromImage(image, PALETTE_RGB)
}

/** For a guard: whether their anchor still belongs to the team, as last read. */
let anchor: 'intact' | 'cut' = 'intact'
let watcher: ReturnType<typeof setInterval> | null = null
let watching: string | null = null

/** The pixels a guard holds: their strip and the end of the wall it thickens. */
/** Read the map once and sound the alarm when any anchor pixel has left the team. */
const checkAnchor = async (run: CaptureRun, index: number, key: string): Promise<void> => {
  const { team } = run
  const map = await loadTerritory()
  // The run may have closed or moved on while the map was on its way.
  if (map === null || watching !== key) return
  const cut = anchorWatch(run, index, GUARD_MARGIN).some((pixel) => {
    const local = worldToArena(pixel)
    return local !== null && map.owner[local.y * map.size + local.x] !== team
  })
  if (cut && anchor === 'intact') {
    const now = localClock()
    scheduleCaptureCues([0, 250, 500].map((after) => ({ at: now + 20 + after, tone: 'go' })))
  }
  anchor = cut ? 'cut' : 'intact'
  render()
}

/** Watch this guard's anchor from just after the wall's last slot until the run ends. */
const watchAnchor = (view: Shown | null, run: CaptureRun | null, index: number): void => {
  const key =
    view !== null &&
    run !== null &&
    run.startsAt !== null &&
    index >= 0 &&
    isCaptureGuard(run, index)
      ? `${run.id}:${index}:${run.startsAt}`
      : null
  if (key === watching) return
  if (watcher !== null) clearInterval(watcher)
  watcher = null
  watching = key
  anchor = 'intact'
  if (key === null || run === null || view === null) return
  const last = captureEndsAt(run)
  const from = last === null ? null : localTime(view, last + WATCH_GRACE_MS)
  const check = () =>
    void checkAnchor(run, index, key).catch((error) => warn('anchor check failed', String(error)))
  setTimeout(
    () => {
      if (watching !== key) return
      check()
      watcher = setInterval(check, SNAPSHOT_MS)
    },
    Math.max(0, (from ?? localClock()) - localClock()),
  )
}

/** How often live planning checks where the map is centred; it re-plans only when that moved. */
const PLAN_INTERVAL_MS = 500

/**
 * The wall this tab's host drew for a lobby, as flat world coordinates, and its shapes to open
 * again. Planning offers it beside its own walls while that lobby plans; `version` numbers it
 * among the drawings this tab saved.
 */
let drawn: {
  readonly run: string
  readonly pixels: readonly number[]
  readonly document: RegionDocument
  readonly version: number
} | null = null
/**
 * The drawings this tab saved, removed ones included, so a plan for a removed drawing never
 * passes for its replacement's.
 */
let drawings = 0

/** A selection mask's pixels as flat world coordinates. */
const maskPixels = ({ rect, mask }: RegionShapePixels): number[] => {
  const pixels: number[] = []
  for (let at = 0; at < mask.length; at++)
    if (mask[at] === 1) pixels.push(rect.x + (at % rect.w), rect.y + Math.floor(at / rect.w))
  return pixels
}

/** The lobby's drawn wall, or null when its host drew none. */
const drawnFor = (run: CaptureRun): typeof drawn => (drawn?.run === run.id ? drawn : null)

/**
 * What a drawn wall's plan holds for: the drawing `own`, and how the lobby would cut it into legs.
 * A redraw, a join or a new Legs choice changes it, and the plan on screen is stale until the
 * next. A pass takes `own` once and plans and publishes under the cut of that same drawing.
 */
const drawnCut = (run: CaptureRun, own: typeof drawn): string =>
  `${capturePainterCount(run)}|${run.distribution}|${own?.version ?? 0}`

/** Whether a proposal was planned for the lobby as it is: always, but for a stale drawn wall. */
const current = (run: CaptureRun, { own, cut }: Proposal): boolean =>
  !own || cut === drawnCut(run, drawnFor(run))

/** While the host draws a wall, the editor has the map and the card steps aside. */
let drawing = false

/** Bring the card back once the wall editor closes, by Use wall or Cancel. */
const syncDrawing = (): void => {
  if (!drawing || isCaptureModeActive()) return
  drawing = false
  render()
}

/**
 * Remove wall: forget the lobby's drawing and its proposal. It only ever changes this tab; a wall
 * already locked in stays until Cancel proposed shape.
 */
const removeWall = (run: CaptureRun): void => {
  if (drawnFor(run) === null) return
  drawn = null
  proposals = proposals.filter(({ own }) => !own)
  // The next pass plans without it rather than waiting for the map or the view to change.
  planInputs = ''
}

/** Open the editor on the lobby's drawn wall, or a blank one; Use wall offers what was drawn. */
const drawWall = (run: CaptureRun): void => {
  const lobby = run.id
  const opened = startCaptureMode(
    {
      purpose: 'wall',
      remove: () => removeWall(run),
      capture: async (selection, _action, _signal, document) => {
        drawn = {
          run: lobby,
          pixels: maskPixels(selection),
          document,
          version: ++drawings,
        }
        // The next pass plans with it rather than waiting for the map or the view to change.
        planInputs = ''
        return null
      },
    },
    drawn?.run === lobby ? drawn.document : undefined,
  )
  if (opened) drawing = true
  else message = 'Finish or cancel the open editor first.'
}

/** The server and run live planning works for, or null when it is not planning. */
type Planning = { readonly server: string; readonly run: string }
let planningFor: Planning | null = null
/** The run the shown proposals were planned for; they show only while it gathers. */
let proposalsRun: string | null = null
let planBusy = false
/** Group, focus and snapshot of the last plan, so nothing is planned twice. */
let planInputs = ''
let planTimer: ReturnType<typeof setInterval> | null = null
/** Wplace's map as planning last read it, reused until Wplace refreshes it. */
let snapshotRead: {
  readonly bytes: Uint8Array
  readonly hash: number
  /** When it was asked for, which paces the next request. */
  readonly at: number
  /** When it arrived: Wplace drew it no later, so none of what was painted after is on it. */
  readonly arrived: number
} | null = null
let snapshotFailedAt = Number.NEGATIVE_INFINITY

/** FNV-1a over the snapshot: enough to tell one five-second map from the next. */
const hashBytes = (bytes: Uint8Array): number => {
  let hash = 0x811c9dc5
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193)
  return hash >>> 0
}

let plannerWorker: Worker | null = null
let plannerFailed = false
let plannerJob = 0
const plannerWaiting = new Map<number, (reply: { result?: unknown; error?: string }) => void>()

/**
 * Run a job on the planner worker, or inline where the page allows no worker. The job's snapshot
 * moves to the worker, so pass a copy.
 */
const onPlanner = async <Job extends PlannerJob>(
  job: Job,
): Promise<PlannerResults[Job['kind']]> => {
  if (plannerWorker === null && !plannerFailed && plannerSource !== '') {
    try {
      const url = URL.createObjectURL(new Blob([plannerSource], { type: 'text/javascript' }))
      plannerWorker = new Worker(url)
      URL.revokeObjectURL(url)
      plannerWorker.onmessage = ({ data }) => {
        plannerWaiting.get(data.id)?.(data)
        plannerWaiting.delete(data.id)
      }
      plannerWorker.onerror = () => {
        plannerFailed = true
        plannerWorker?.terminate()
        plannerWorker = null
        for (const settle of plannerWaiting.values()) settle({ error: 'planner worker failed' })
        plannerWaiting.clear()
      }
    } catch (error) {
      plannerFailed = true
      warn('capture planner runs on the page', String(error))
    }
  }
  const worker = plannerWorker
  if (worker === null) return runPlannerJob(job)
  const id = ++plannerJob
  const reply = await new Promise<{ result?: unknown; error?: string }>((settle) => {
    plannerWaiting.set(id, settle)
    worker.postMessage({ id, ...job }, [job.snapshot.buffer])
  })
  if (!('result' in reply)) throw new Error(reply.error ?? 'planner failed')
  // The worker answers each kind of job with that kind's result.
  return reply.result as PlannerResults[Job['kind']]
}

/**
 * A proposal's id: its wall's two anchors, so it names the same shape across passes. The drawn
 * wall is one shape however it is redrawn.
 */
const proposalId = ({ wall, own }: PlannedProposal): string =>
  own ? 'drawn' : `${wall[0]},${wall[1]}:${wall.at(-2)},${wall.at(-1)}`

/** Wplace's map, read again only once Wplace has refreshed it, and not soon after a failure. */
const plannedSnapshot = async (): Promise<typeof snapshotRead> => {
  const now = localClock()
  if (snapshotRead !== null && now - snapshotRead.at < SNAPSHOT_MS) return snapshotRead
  if (now - snapshotFailedAt < PLAN_RETRY_MS) return null
  try {
    const response = await fetch(`${BACKEND_ORIGIN}/territory/snapshot`)
    if (!response.ok) throw new Error(`territory snapshot ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    snapshotRead = { bytes, hash: hashBytes(bytes), at: now, arrived: localClock() }
    return snapshotRead
  } catch (error) {
    // A refused request and an unreachable one wait the same before the next try; planning
    // still says it failed.
    snapshotFailedAt = now
    throw error
  }
}

const PLANNING_FAILED = 'Planning failed. It tries again shortly.'

/** What the card says about the proposals planning last made. */
const planMessage = (): string | undefined =>
  proposals.length === 0
    ? 'No wall fits here. Centre the map just outside your border, or draw one.'
    : undefined

/** One pass: re-plan the run if the map or where it is centred changed since the last plan. */
const planPass = async (run: CaptureRun, bound: Planning): Promise<void> => {
  if (planBusy) return
  planBusy = true
  try {
    // Plans hold the pixel at the middle of the view, so panning picks the stretch of border. The
    // drawn wall holds its own pixels, so it plans wherever the map is centred.
    const centre = viewportCentre()
    const focus = centre === null ? null : worldToArena(centre)
    const own = drawnFor(run)
    if (focus === null && own === null) {
      proposals = []
      planInputs = ''
      message = 'Centre the map on the arena where you want a wall.'
      render()
      return
    }
    const snapshot = await plannedSnapshot()
    if (snapshot === null || planningFor !== bound) return
    // Plans hold a zone for each guard the lobby has now, which can be fewer than its setting.
    const guards = captureGuardCount(run)
    const mode = savedPlanMode()
    // The drawn wall is cut as the lobby would cut it, so a join or a new Legs choice re-plans. The
    // cut is the drawing this pass read, so a redraw while it waits for the map leaves it stale.
    const cut = drawnCut(run, own)
    const at = focus === null ? 'off' : `${focus.x},${focus.y}`
    const inset = captureAnchorInset(run)
    const inputs = `${run.painters}|${guards}|${mode}|${inset}|${at}|${snapshot.hash}|${cut}`
    if (inputs === planInputs) {
      // The map came back unchanged after a failed read: the plan on screen stands again.
      if (message === PLANNING_FAILED) {
        message = planMessage()
        render()
      }
      return
    }
    const planned = await onPlanner({
      kind: 'plan',
      // The worker takes the bytes it is sent; later passes reuse the original.
      snapshot: snapshot.bytes.slice(),
      team: run.team,
      painters: run.painters,
      guards,
      ...(focus === null ? {} : { focus }),
      mode,
      inset,
      ...(own === null
        ? {}
        : {
            drawn: {
              pixels: own.pixels,
              painters: capturePainterCount(run),
              distribution: run.distribution,
            },
          }),
    })
    // A plan for a mode the host has since left is stale: the next pass plans the new one.
    if (planningFor !== bound || mode !== savedPlanMode()) return
    // Only a finished plan counts as done, so a failed one runs again on the next pass.
    planInputs = inputs
    proposalsRun = run.id
    proposals = planned.map((proposal) => ({ ...proposal, id: proposalId(proposal), cut, inset }))
    // Off the arena only the drawn wall is planned, and it is on screen.
    message = focus === null ? undefined : planMessage()
    log(
      'capture proposals',
      proposals.map(({ label, gained, pixels }) => ({ label, gained, pixels })),
    )
    render()
    requestMapFrame()
  } catch (error) {
    warn('capture planning failed', String(error))
    message = PLANNING_FAILED
  } finally {
    planBusy = false
  }
}

/** Whether this tab plans for the lobby it is in: one it runs, with no wall locked in yet. */
const plansFor = (view: Shown | null): view is Shown & { readonly run: CaptureRun } =>
  view !== null &&
  view.run !== null &&
  view.run.startsAt === null &&
  captureWall(view.run) === null &&
  runsLobby(view)

/**
 * Plan live while this tab runs a lobby with no wall locked in, and stop otherwise.
 * Planning belongs to the lobby it started for; locking in stops it and cancelling resumes it.
 */
const syncPlanning = (): void => {
  const view = active()
  if (!plansFor(view)) {
    if (planningFor === null) return
    // Its proposals and message, such as "No wall fits here", are stale once planning stops; a
    // cancelled lock plans afresh.
    stopPlanning()
    proposals = []
    message = undefined
    return
  }
  if (planningFor?.server === view.server.url && planningFor.run === view.run.id) return
  stopPlanning()
  const bound: Planning = { server: view.server.url, run: view.run.id }
  planningFor = bound
  planInputs = ''
  message = undefined
  const pass = () => {
    const now = active()
    if (!plansFor(now) || now.server.url !== bound.server || now.run.id !== bound.run) {
      syncPlanning()
      render()
      return
    }
    void planPass(now.run, bound)
  }
  pass()
  planTimer = setInterval(pass, PLAN_INTERVAL_MS)
}

const stopPlanning = (): void => {
  planningFor = null
  if (planTimer !== null) clearInterval(planTimer)
  planTimer = null
}

/** Seconds before a slot that tick, after the cue that starts everyone's countdown. */
const TICK_SECONDS = [5, 3, 2, 1] as const
/** The least time between the opening cue and the first tick, so a short countdown never doubles a beep. */
const CUE_GAP_MS = 1_000
/** Two cues closer than this run together: a late opening cue this close to the next is left out. */
const CUE_CROWDED_MS = 400

/**
 * One painter's beeps: when Go starts the countdown, then 5, 3, 2 and 1 seconds before their own
 * slot, then the tone to paint. A tick within a second of Go is left out: with a three-second
 * countdown, the first painter's opening cue is their 3. Without `opening`, as when a slot is armed
 * again on a better clock, the cue that starts the countdown has already played.
 */
const slotCues = (slot: number, go: number, opening = true): CaptureCue[] => {
  const now = localClock()
  // Go reaches this tab a moment after the server stamped it; the opening cue plays on arrival,
  // unless the tab woke too late for it to come before the slot.
  const start = Math.max(go, now + CUE_LEAD_MS)
  const later = [
    ...TICK_SECONDS.map((seconds) => ({
      at: slot - seconds * 1_000,
      tone: 'tick' as const,
      // Spaced from when Go was stamped, so a tab Go reached late still hears its later ticks.
    })).filter(({ at }) => at > start && at >= go + CUE_GAP_MS),
    ...(slot > now ? [{ at: slot, tone: 'go' as const }] : []),
  ]
  // An opening cue that arrives so late it would run into the next cue is left out: the next cue
  // starts the count instead.
  const crowded = later.some(({ at }) => at - start < CUE_CROWDED_MS)
  const cue = opening && start < slot && !crowded
  return [...(cue ? [{ at: start, tone: 'tick' as const }] : []), ...later]
}

/**
 * Whether member `index` has nothing to paint at a slot: a wall shorter than the group leaves
 * their leg empty. With no wall, everyone paints whatever they drafted.
 */
const idle = (run: CaptureRun, index: number): boolean =>
  captureWall(run) !== null && (captureLines(run)[index]?.length ?? 0) === 0

/** The slot a view holds: its server, lobby, cut, place and start, or null with none to paint. */
const slotKey = (view: Shown): string | null => {
  const { run } = view
  const mine = memberIndex(view)
  if (run?.startsAt == null || mine < 0 || idle(run, mine)) return null
  return `${view.server.url}:${run.id}:${run.cut}:${mine}:${run.startsAt}`
}

/**
 * Slots, by `slotKey`, whose timer has fired: each is armed once, whatever a later clock sample
 * says, since a quicker round trip can move a server's clock and put a slot back in the future. A
 * slot never armed stays eligible and is judged again on every sample, as a slow first reply
 * from a reconnecting server can make a slot still ahead look past.
 */
const spent = new Set<string>()
/** Slots, by `slotKey`, whose countdown has had its opening cue, so arming one again never repeats it. */
const opened = new Set<string>()

/**
 * When this painter's slot in a view's lobby comes, on this tab's clock; null without a slot or a
 * server clock this tab knows.
 */
const slotAt = (view: Shown): number | null => {
  const { run } = view
  if (run === null || slotKey(view) === null) return null
  const slot = captureSlot(run, memberIndex(view))
  return slot === null ? null : localTime(view, slot)
}

/** `slotAt`, while that slot is still ahead; null otherwise. */
const slotAhead = (view: Shown): number | null => {
  const at = slotAt(view)
  return at !== null && at > localClock() ? at : null
}

/**
 * Cancel the armed slot if this tab no longer holds its place, and hand the tab to the next slot
 * at once; with `all`, as the event ends, cancel it in any case.
 */
const disarmLeft = (all = false): void => {
  if (armed === null) return
  const { server, key, disarm } = armed
  const view = eventViews().find((shown) => shown.server.url === server)
  if (all) disarm()
  else if (view === undefined || slotKey(view) !== key) {
    disarm()
    armNextSlot()
  }
}

/**
 * Arm this painter's slot: schedule its beeps, and at the slot hand the tab to the next slot still
 * ahead, so a later countdown on another server beeps in turn. A better clock sample that moves the
 * slot arms it again, so the beeps keep to the card's countdown.
 */
const armSlot = (view: Shown): void => {
  const server = view.server.url
  const key = slotKey(view)
  const { run } = view
  if (key === null || run === null || armed !== null) return
  const slot = captureSlot(run, memberIndex(view))
  const at = slot === null ? null : localTime(view, slot)
  if (slot === null || at === null) return
  const lead = captureLead(run)
  const go = run.startsAt === null ? null : localTime(view, run.startsAt - lead)
  const silenceCues = scheduleCaptureCues(slotCues(at, go ?? at - lead, !opened.has(key)))
  opened.add(key)
  const fire = () => {
    spent.add(key)
    // This slot is behind the tab now; its beeps have played out, and the next slot may arm.
    if (armed === entry) armed = null
    armNextSlot()
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  const entry: Armed = {
    server,
    key,
    at,
    disarm: () => {
      clearTimeout(timeout)
      silenceCues()
      if (armed === entry) armed = null
    },
  }
  armed = entry
  timeout = setTimeout(fire, Math.max(0, at - localClock()))
}

const phaseOf = (view: Shown | null): CaptureRunModel['phase'] => {
  const run = view?.run ?? null
  if (view === null || run === null) return 'list'
  if (run.startsAt === null) return 'gathering'
  const last = captureEndsAt(run) ?? run.startsAt
  const end = localTime(view, last + DONE_AFTER_MS)
  return end !== null && localClock() > end ? 'done' : 'countdown'
}

/**
 * The card for the active server: this painter's lobby, or else every event server's lobbies to
 * join and New lobby on each they can write to. A painter who can't write sees the card only while
 * there is a lobby to see.
 */
const model = (view: Shown | null): CaptureRunModel | null => {
  if (view === null) return null
  const run = view.run
  const canRun = runsLobby(view)
  const views = eventViews()
  const servers = run === null ? serversOf(views) : []
  if (run === null && servers.length === 0) return null
  const mine = memberIndex(view)
  const phase = phaseOf(view)
  const lines = run === null ? [] : captureLines(run)
  const wall = run === null ? null : captureWall(run)
  const resting = run !== null && idle(run, mine)
  const slot = run !== null && mine >= 0 && !resting ? captureSlot(run, mine) : null
  const slotAt = slot === null ? null : localTime(view, slot)
  const startAt = run?.startsAt == null ? null : localTime(view, run.startsAt)
  const closer = run === null ? -1 : captureCoordinatorIndex(run)
  const host = run === null ? -1 : captureHostIndex(run)
  const saved = savedLobbySettings()
  const status = message
  const linesDrafted = run === null ? [] : captureLinesDrafted(run)
  const result = run !== null && phase === 'done' ? captureResult(run) : null
  const ends = run === null ? null : captureEndsAt(run)
  const stopsBy = ends === null ? null : localTime(view, ends)
  return {
    phase,
    collapsed: cardCollapsed(),
    canRun,
    // Watchers never host, so only from a place or a spot among those waiting.
    canTakeHost:
      run !== null &&
      hasServerAdminToken(view.server) &&
      captureEveryone(run)[host]?.sessionId !== view.sessionId &&
      captureEveryone(run).some((member) => ownSeat(view, member)),
    // Without the map, flying to the line would reload the page and drop this tab's place.
    canShowLine: getMap() !== null,
    servers,
    named: views.length > 1,
    server: run === null ? null : currentLabel(view),
    painters: run?.painters ?? saved.painters,
    maxPainters: boundsOn(view.server).painters,
    guards: run === null ? 0 : captureGuardCount(run),
    maxGuards: run === null ? 0 : Math.min(boundsOn(view.server).painters, maxCaptureGuards(run)),
    staggerMs: run?.staggerMs ?? saved.staggerMs,
    leadMs: run === null ? saved.leadMs : captureLead(run),
    distribution: run?.distribution ?? saved.distribution,
    waitForReady: run === null ? saved.waitForReady : run.waitForReady === true,
    anchorInset: run === null ? saved.anchorInset : captureAnchorInset(run),
    planMode: savedPlanMode(),
    anchor:
      run !== null && run.startsAt !== null && mine >= 0 && isCaptureGuard(run, mine)
        ? anchor
        : null,
    members: (run === null ? [] : captureEveryone(run)).map((member, index) => {
      // Past the places, those waiting for the next lock-in: no leg, role or slot yet.
      const placed = run !== null && index < run.members.length
      // Only someone who paints at a slot has a Ready to give, and only until the countdown.
      const readies = placed && run.startsAt === null && capturePaints(run, index)
      const leg = lines[index]
      return {
        id: member.sessionId,
        name: member.painter.displayName,
        colour: presenceCss(member.painter.wplaceUserId),
        // A leg's by anyone: the lobby counts each pixel of the wall once, whoever drafted it.
        drafted: placed ? (linesDrafted[index] ?? 0) : 0,
        painted:
          result === null || !placed || leg === undefined
            ? null
            : linePixels(leg).filter((pixel) => heldPixel(run.team, pixel)).length,
        ready: !readies
          ? null
          : member.ready === undefined
            ? 'no-button'
            : member.ready
              ? 'ready'
              : 'unready',
        length: (lines[index]?.length ?? 0) / 2,
        me: ownSeat(view, member),
        guard: placed && isCaptureGuard(run, index),
        reserve: placed && isCaptureReserve(run, index),
        closes: index === closer,
        hosts: index === host,
        // Also once the countdown has started: nobody acts on a place its painter left.
        vacant: member.left === true,
        waiting: !placed,
        latencyMs: placed ? (member.wplaceRttMs ?? null) : null,
      }
    }),
    watchers: (run === null ? [] : captureWatching(run)).map(({ sessionId, painter }) => ({
      id: sessionId,
      name: painter.displayName,
      colour: presenceCss(painter.wplaceUserId),
      me: sessionId === view.sessionId,
    })),
    role:
      run === null || mine < 0
        ? null
        : isCaptureGuard(run, mine)
          ? 'guard'
          : isCaptureReserve(run, mine)
            ? 'reserve'
            : 'painter',
    proposals:
      run === null || wall !== null
        ? []
        : proposalsFor(run).map((proposal) => {
            const { id, label, gained, pixels, wall, guardZones, own, refused } = proposal
            return {
              id,
              label,
              gained,
              pixels,
              needs: captureShortfall(wall.length / 2, capturePainterCount(run)),
              own,
              refused,
              detached: proposal.anchors === 0,
              ...captureLockLimit(wall, guardZones, boundsOn(view.server)),
              planning: !current(run, proposal),
            }
          }),
    locked: wall !== null,
    gained: run === null || wall === null ? null : (run.gained ?? null),
    result,
    // The server takes a stop until the closing leg's slot; the card counts down past it.
    canStop: canRun && phase === 'countdown' && (stopsBy === null || localClock() <= stopsBy),
    needs:
      run === null || wall === null
        ? 0
        : captureShortfall(wall.length / 2, capturePainterCount(run)),
    // With no wall, the countdown starts for whatever the painters drafted.
    canStart: canRun && run !== null && (wall === null || captureReady(run)),
    mySlotAt: phase === 'countdown' && slotAt !== null ? slotAt - performance.timeOrigin : null,
    myTurn:
      run !== null && mine >= 0 && !resting && !isCaptureGuard(run, mine)
        ? captureStep(run, mine) + 1
        : null,
    turns: run === null ? 0 : captureSteps(run),
    startsAt: phase === 'countdown' && startAt !== null ? startAt - performance.timeOrigin : null,
    code: run?.code ?? null,
    ...(status === undefined ? {} : { message: status }),
  }
}

/**
 * Each event server's lobbies, for the list: those whose countdown has not started first, then
 * those to watch, each the largest first, and lobbies of one size in the order they opened. A
 * server this painter can't write to shows only while it has a lobby.
 */
const serversOf = (views: readonly Shown[]): CaptureRunModel['servers'] =>
  views
    .map((view) => ({
      id: view.server.url,
      name: currentLabel(view),
      canOpen: view.canWrite,
      canOpenPrivate: view.canWrite && view.server.info?.capturePrivate === 1,
      lobbies: view.runs
        .map((run) => ({
          id: run.id,
          name: captureEveryone(run)[captureHostIndex(run)]?.painter.displayName ?? 'Lobby',
          // Those waiting for a lock-in count; places left empty since one don't, nor watchers.
          members: captureEveryone(run).filter(({ left }) => left !== true).length,
          started: run.startsAt !== null,
          canJoin: view.canWrite && run.startsAt === null,
          canWatch: view.canWrite,
        }))
        // Largest first; at the same size, the older lobby first: lobby ids are UUIDv7, so they
        // sort by when the lobby was opened.
        .sort(
          (a, b) =>
            Number(a.started) - Number(b.started) ||
            b.members - a.members ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        ),
    }))
    .filter(({ canOpen, lobbies }) => canOpen || lobbies.length > 0)

const handleIntent = (intent: CaptureRunIntent): void => {
  const view = active()
  if (view === null) return
  const { server, run } = view
  switch (intent.type) {
    case 'set-collapsed':
      collapseCard(intent.collapsed)
      break
    case 'set-painters':
      changeSettings(view, { painters: intent.painters })
      break
    case 'set-guards':
      changeSettings(view, { guards: intent.guards })
      break
    case 'set-distribution':
      changeSettings(view, { distribution: intent.distribution })
      break
    case 'set-stagger':
      changeSettings(view, { staggerMs: intent.staggerMs })
      break
    case 'set-lead':
      changeSettings(view, { leadMs: intent.leadMs })
      break
    case 'set-wait-for-ready':
      changeSettings(view, { waitForReady: intent.waitForReady })
      break
    case 'set-anchor-inset':
      changeSettings(view, { anchorInset: intent.anchorInset })
      break
    case 'set-plan-mode':
      choosePlanMode(intent.mode)
      break
    case 'set-ready':
      if (run !== null)
        sendCapture(server, {
          type: 'capture-ready',
          run: run.id,
          cut: run.cut,
          ready: intent.ready,
          // From the seat this tab shows, so a press a switch overtakes counts for nobody.
          seat: ownEntry(view)?.seat ?? 0,
        })
      break
    case 'open': {
      // The lobby is for this painter's team.
      void refreshTeam()
        .then((team) => {
          // The painter chose this server while in no lobby; a change while Wplace answered
          // drops it.
          const views = eventViews()
          const chosen = views.find(({ server }) => server.url === intent.server)
          if (chosen?.canWrite !== true || views.some(({ run }) => run !== null)) return
          setPresenceTeam(team)
          if (team === null)
            message = eventTeamUnjoined()
              ? "Join the event in Wplace's event panel first."
              : "Caelestis hasn't read your event team yet. Paint one pixel in the arena, then try again."
          else {
            primeCaptureAudio()
            // Settings saved on a server that plans for more painters than this one fit it.
            const saved = savedLobbySettings()
            const most = boundsOn(chosen.server).painters
            const painters = Math.min(saved.painters, most)
            const guards = Math.min(saved.guards, most)
            sendCapture(chosen.server, {
              type: intent.private === true ? 'capture-new-private' : 'capture-new',
              ...saved,
              painters,
              guards,
            })
          }
        })
        .catch(() => {
          message = "Couldn't read your event team from Wplace. Try again."
        })
        .finally(render)
      break
    }
    case 'join':
    case 'watch': {
      // The session's reported team picks the lobbies; the id stops a join to one since closed.
      // Without one, the painter switches in their own lobby.
      const id = intent.id ?? run?.id
      const chosen = eventViews().find((shown) => shown.runs.some((lobby) => lobby.id === id))
      if (chosen === undefined || id === undefined) break
      primeCaptureAudio()
      sendCapture(chosen.server, {
        type: intent.type === 'join' ? 'capture-join' : 'capture-watch',
        run: id,
      })
      syncCaptureClock(chosen.server)
      break
    }
    case 'join-code': {
      const chosen = eventViews().find((shown) => shown.server.url === intent.server)
      const code = normaliseCaptureCode(intent.code)
      if (chosen === undefined || code === null) break
      primeCaptureAudio()
      if (!sendCapture(chosen.server, { type: 'capture-join-code', code })) {
        message = 'Not connected to that server yet. Try again in a moment.'
        break
      }
      syncCaptureClock(chosen.server)
      // The server answers a join it refuses with nothing: once the lobby would have arrived, say
      // so for this attempt alone, without guessing whether the code or the countdown refused it.
      const attempt = ++codeAttempts
      setTimeout(() => {
        if (attempt !== codeAttempts) return
        const after = eventViews().find((shown) => shown.server.url === intent.server)
        if (after === undefined || after.run !== null) return
        message =
          "Couldn't join with that code. Check it with the host: a lobby counting down takes no one new."
        render()
      }, CODE_ANSWER_MS)
      break
    }
    case 'new-code':
      sendCapture(server, { type: 'capture-code' })
      break
    case 'leave':
      sendCapture(server, { type: 'capture-leave' })
      break
    case 'kick':
      sendCapture(server, { type: 'capture-kick', member: intent.id })
      break
    case 'sideline':
      sendCapture(server, { type: 'capture-sideline', member: intent.id })
      break
    case 'make-host':
      sendCapture(server, { type: 'capture-host', member: intent.id })
      break
    case 'switch':
      sendCapture(server, { type: 'capture-switch', member: intent.id, waiting: intent.waiting })
      break
    case 'take-host':
      sendCapture(server, { type: 'capture-take-host' })
      break
    case 'move':
      sendCapture(server, { type: 'capture-move', member: intent.id, by: intent.by })
      break
    case 'order-by-latency':
      sendCapture(server, { type: 'capture-order-latency' })
      break
    case 'closer':
      sendCapture(server, { type: 'capture-closer', member: intent.id })
      break
    case 'lock': {
      // A drawn wall planned for an earlier drawing or leg split waits for its next plan.
      const chosen = run === null ? undefined : proposalsFor(run).find(({ id }) => id === intent.id)
      if (chosen === undefined || run === null || !current(run, chosen)) break
      // The server refuses a wall planned before the host's last inset change.
      const lock = {
        gained: chosen.gained,
        centre: chosen.centre,
        guardZones: chosen.guardZones,
        anchorInset: chosen.inset,
        recess: chosen.recess,
      }
      sendCapture(
        server,
        chosen.anchors === 1
          ? { type: 'capture-lock', spur: chosen.wall, ...lock }
          : { type: 'capture-lock', wall: chosen.wall, ...lock },
      )
      break
    }
    case 'unlock':
      sendCapture(server, { type: 'capture-unlock' })
      break
    case 'draw-wall':
      if (run !== null) drawWall(run)
      break
    case 'remove-wall':
      if (run !== null) removeWall(run)
      break
    case 'show-line': {
      const mine = memberIndex(view)
      const line = run === null || mine < 0 ? undefined : captureLines(run)[mine]
      const box = line === undefined ? null : pixelMask(linePixels(line))?.rect
      if (box != null) flyTo(box)
      break
    }
    case 'go': {
      primeCaptureAudio()
      if (run === null || captureWall(run) !== null) {
        sendCapture(server, { type: 'capture-go' })
        break
      }
      // With no wall, the painters are grouped against the territory as it is now, for this lobby
      // and cut, so the start never lands on another lobby or a wall locked in meanwhile.
      const lobby = run
      void loadHeldMap()
        .catch(() => undefined)
        .then(() => {
          const grouped = freeGroups(lobby, server)
          const { id, cut } = lobby
          // Unread drafts may be older tabs' that can't paint in it: the server moves those to
          // watching, so the next press may read everyone.
          if ('unread' in grouped) {
            sendCapture(server, { type: 'capture-go-free', run: id, cut })
            message = grouped.unread
            render()
            return
          }
          sendCapture(server, { type: 'capture-go-free', run: id, cut, groups: grouped.groups })
        })
      break
    }
    case 'stop':
      sendCapture(server, { type: 'capture-stop' })
      break
    case 'close':
      sendCapture(server, { type: 'capture-close' })
      break
  }
  render()
}

/**
 * Where this browser keeps the painter's choice to collapse or expand the card, so it outlasts the
 * element; absent until they first choose.
 */
const COLLAPSED_KEY = `${LOCAL_KEY_PREFIX}capture-lobby.collapsed`

/** The card's phone layout, where it starts collapsed so the map stays in view. */
const PHONE_QUERY = '(max-width: 480px)'

/** The choice made in this tab, for when storage refuses it. */
let collapsedChoice: boolean | null = null

/** Collapsed as the painter last chose, or by default on a phone. */
const cardCollapsed = (): boolean => {
  if (collapsedChoice !== null) return collapsedChoice
  try {
    const stored = storedValue(COLLAPSED_KEY)
    if (stored !== null) return stored === '1'
  } catch {
    // Unreadable storage reads as no choice yet.
  }
  return matchMedia(PHONE_QUERY).matches
}

const collapseCard = (collapsed: boolean): void => {
  collapsedChoice = collapsed
  try {
    storeValue(COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch (error) {
    warn('could not save whether the capture lobby card is collapsed', String(error))
  }
}

/**
 * Where New lobby's settings are kept: each under its own key, so a tab saving one setting never
 * writes back its older copy of the others, and no tab saving its whole state touches them.
 */
const lobbySettingKey = (name: keyof CaptureSettings): string => `caelestis.capture-lobby.${name}`

const LOBBY_SETTINGS = Object.keys(DEFAULT_CAPTURE_SETTINGS) as (keyof CaptureSettings)[]

/** Each lobby setting as this painter last chose it, the defaults for the rest. */
const savedLobbySettings = (): CaptureSettings =>
  normaliseCaptureSettings(
    Object.fromEntries(
      LOBBY_SETTINGS.map((name) => {
        try {
          return [name, JSON.parse(storedValue(lobbySettingKey(name)) ?? 'null')]
        } catch {
          return [name, null]
        }
      }),
    ),
  )

/** Save the settings a host just chose, each under its own key. */
const saveLobbySettings = (change: Partial<CaptureSettings>): void => {
  for (const name of LOBBY_SETTINGS) {
    if (change[name] === undefined) continue
    try {
      storeValue(lobbySettingKey(name), JSON.stringify(change[name]))
    } catch (error) {
      warn('could not save a capture lobby setting', String(error))
    }
  }
}

/**
 * How this browser plans walls, kept beside the lobby settings. Only the tab that plans reads it,
 * so it is never sent: every member sees the wall locked in, not the mode that drew it.
 */
const PLAN_MODE_KEY = 'caelestis.capture-lobby.plan'

/** The choice made in this tab, for when storage refuses it. */
let planModeChoice: CapturePlanMode | null = null

/** The plan mode as this painter last chose it, or balanced. */
const savedPlanMode = (): CapturePlanMode => {
  if (planModeChoice !== null) return planModeChoice
  try {
    const stored: unknown = JSON.parse(storedValue(PLAN_MODE_KEY) ?? 'null')
    return CAPTURE_PLAN_MODES.find((mode) => mode === stored) ?? 'balanced'
  } catch {
    return 'balanced'
  }
}

/**
 * Plan with `mode` from now on. The proposals planned with the last one go, and so does the record
 * of what they were planned from, so the next pass plans even when the host switched back.
 */
const choosePlanMode = (mode: CapturePlanMode): void => {
  planModeChoice = mode
  proposals = []
  planInputs = ''
  try {
    storeValue(PLAN_MODE_KEY, JSON.stringify(mode))
  } catch (error) {
    warn('could not save the capture plan mode', String(error))
  }
}

/**
 * Send the host's change to one of their lobby's settings, and only that one, and save it for the
 * next lobby they open. Guards are saved as chosen; a lobby uses at most half its members. A
 * change to the planning size drops the proposals planned for the old one, which the lobby would
 * refuse to lock in.
 */

/**
 * What a lobby on `server` holds: up to the painters it advertises, or before backend 1.9, which
 * advertises none, the narrow bounds it takes.
 */
const boundsOn = (server: ServerConnection): CaptureBounds => {
  const painters = server.info?.capturePainters
  return painters === undefined
    ? NARROW_CAPTURE_BOUNDS
    : { ...CAPTURE_BOUNDS, painters: Math.min(MAX_CAPTURE_PAINTERS, painters) }
}

const changeSettings = (view: Shown, change: Partial<CaptureSettings>): void => {
  if (view.run === null) return
  if (change.painters !== undefined || change.guards !== undefined) proposals = []
  saveLobbySettings(change)
  sendCapture(view.server, { type: 'capture-settings', ...change })
}

const ensureElement = (): CaelestisElement<'caelestis-capture-run'> => {
  if (element?.isConnected) return element
  const created = document.createElement('caelestis-capture-run')
  created.id = ELEMENT_ID
  applyWplaceTheme(created)
  created.addEventListener('caelestis-capture-run-intent', (event) => handleIntent(event.detail))
  document.body.appendChild(created)
  element = created
  return created
}

/**
 * Sync with every server whose countdown holds this painter's slot and whose clock this tab doesn't
 * know yet, as one that just reconnected, whichever lobby the card shows. While no slot is armed,
 * arm the earliest one still ahead on its own server's clock; another countdown waits its turn.
 * Once the event is over, nothing arms.
 */
const armNextSlot = (): void => {
  if (!territoryEventLive(Date.now())) return
  const held = eventViews().flatMap((view) => {
    const key = slotKey(view)
    return key === null || spent.has(key) ? [] : [{ view, at: slotAhead(view) }]
  })
  for (const { view } of held) if (view.clockOffset === null) syncCaptureClock(view.server)
  const current = armed
  if (current !== null) {
    const view = eventViews().find(({ server }) => server.url === current.server)
    const at = view === undefined ? null : slotAt(view)
    if (view === undefined || at === null || Math.abs(at - current.at) <= CUE_RETIME_MS) return
    // A better clock moved the slot: its beeps and hand-over move with the card. Still ahead, it
    // keeps the tab; already past, it is over, and the next slot may arm.
    current.disarm()
    if (at > localClock()) {
      armSlot(view)
      return
    }
    spent.add(current.key)
  }
  const next = held
    .filter((slot): slot is (typeof held)[number] & { at: number } => slot.at !== null)
    .sort((a, b) => a.at - b.at)[0]
  if (next !== undefined) armSlot(next.view)
}

/** Keep the member's readiness, clock and slot current; runs while the card is shown. */
const tick = (): void => {
  const view = active()
  const run = view?.run ?? null
  if (view !== null && run !== null) {
    const mine = memberIndex(view)
    // A painter who joined from another tab, or whose socket reconnected, still needs a sync.
    if (joinedRun !== run.id || view.clockOffset === null) {
      joinedRun = run.id
      syncCaptureClock(view.server)
    }
    // So the lobby can be ordered by latency with this tab's round trip in it; a watcher isn't.
    if (view.canWrite && ownEntry(view) !== undefined) shareRtt(view)
    const line = captureLines(run)[mine]
    // The socket says this tab has a Ready button with its team (`captureReady`), so every place
    // it takes has one. A place it holds without that, as one a lobby gave out before the server
    // knew of Ready, says it once per place and cut until the lobby
    // has it, and before any draft report, so a report can never complete the wall while the lobby
    // still takes this tab for one without the button. A server that predates Ready ignores it,
    // and the button stays hidden.
    const placed = ownEntry(view)
    // Keyed by seat too: a switch out and back can drop an announcement sent from the old seat.
    const said = `${view.server.url}:${run.id}:${view.sessionId}:${run.cut}:${placed?.seat ?? 0}`
    // A watcher has no place to say it of.
    if (
      placed !== undefined &&
      placed.ready === undefined &&
      run.startsAt === null &&
      readySaid !== said
    ) {
      readySaid = said
      const { id, cut } = run
      const seat = placed.seat ?? 0
      sendCapture(view.server, { type: 'capture-ready', run: id, cut, ready: false, seat })
    }
    // Report whatever the lobby does not already say, including after the server resets it for a
    // re-cut leg; the report interval keeps a report still in flight from repeating often.
    // Pixels the team already holds count too, so the map is kept fresh while drafting. The
    // count of this painter's own leg is what tabs before `covered` read.
    const own = run.members[mine]
    const wall = captureWall(run)
    // Also until the lobby's centre is noted, and once the countdown is over, so the card can say
    // how the capture went.
    if (
      wall !== null &&
      ((run.startsAt === null && own !== undefined) || !claimKnown(run) || phaseOf(view) === 'done')
    )
      refreshHeldMap()
    noteClaim(view, run)
    if (own !== undefined && wall !== null && run.startsAt === null) {
      const drafted = line === undefined ? 0 : draftedOn(run.team, line)
      const covered = coveredOn(run.team, wall)
      const due = localClock() - draftedSentAt >= DRAFTED_REPORT_MS
      if ((drafted !== own.drafted || covered !== own.covered) && due) {
        draftedSentAt = localClock()
        const { id, cut } = run
        const seat = own.seat ?? 0
        sendCapture(view.server, { type: 'capture-drafted', run: id, drafted, covered, cut, seat })
      }
    }
  }
  armNextSlot()
  syncPlanning()
  watchAnchor(view, run, view === null ? -1 : memberIndex(view))
  if (view !== null) {
    if (run != null && captureWall(run) !== null) loadPlanView(run, memberIndex(view))
    if (demoPlaying(view) && !reducedMotion()) {
      demoStep++
      requestMapFrame()
    }
  }
  render()
}

/**
 * Whether the event arena fills enough of the map's view to be what the painter is looking at, or,
 * when Caelestis started too late to find the map, whether it can't tell.
 */
const arenaInView = (): boolean => {
  const map = getMap()
  // Started after Wplace built its map: the card can't tell where the painter looks, but joining,
  // the countdown and the slot need no map, so it shows rather than hide for the whole session.
  if (map === null) return mapCaptureMissed()
  const { clientWidth, clientHeight } = map.getCanvas()
  const a = latLngToCanvasPixel(map.unproject([0, 0]))
  const b = latLngToCanvasPixel(map.unproject([clientWidth, clientHeight]))
  const left = TERRITORY_ARENA.tileX * TILE_SIZE
  const top = TERRITORY_ARENA.tileY * TILE_SIZE
  const overlap = (lo: number, hi: number, start: number) =>
    Math.max(0, Math.min(hi, start + TERRITORY_ARENA.size) - Math.max(lo, start))
  const view = (b.x - a.x) * (b.y - a.y)
  return view > 0 && overlap(a.x, b.x, left) * overlap(a.y, b.y, top) >= ARENA_VIEW_SHARE * view
}

const removeElement = (): void => {
  element?.remove()
  element = null
}

/**
 * Show the card only while the event runs, its arena is in view, and the host isn't drawing a wall.
 * Panning away hides the card but keeps the run ticking, so a member's slot and a guard's watch
 * never depend on where they look.
 */
const render = (): void => {
  // An answer that lands after the card was switched off has nothing to show.
  if (!running) return
  if (!territoryEventLive(Date.now())) {
    // The event is over: nothing plans, waits for a slot or watches an anchor any more.
    stopPlanning()
    disarmLeft(true)
    watchAnchor(null, null, -1)
  }
  const view = active()
  // Presence goes to the lobby this tab uses, should a reconnect leave it in two. Every presence
  // change and tick ends here, after a clock sync or an armed slot has settled which one it is.
  useLobbyServer(view?.run == null ? null : view.server.url)
  const next = territoryEventLive(Date.now()) ? model(view) : null
  if (next === null || accountIdentity() === null) {
    removeElement()
    if (timer !== null) clearInterval(timer)
    timer = null
    return
  }
  timer ??= setInterval(tick, TICK_MS)
  if (arenaInView() && !drawing) ensureElement().model = next
  else removeElement()
}

/**
 * Show the card and run the lobby this tab is in, after presence. Returns how to stop: the tab
 * leaves its lobbies, and the card, its timers and its map drawing go.
 */
export const startCaptureRuns = (): Stop => {
  running = true
  const stopTiming = observeWplaceTiming()
  let lastRun: string | null = null
  const stopPresence = onPresenceChange(() => {
    syncTeam()
    const view = active()
    const run = view?.run ?? null
    // A started run re-syncs the clock once more, just before the countdown matters.
    const key = run === null ? null : `${run.id}:${run.startsAt}`
    if (view !== null && run !== null && key !== lastRun && run.startsAt !== null)
      syncCaptureClock(view.server)
    lastRun = key
    // Only a place this tab no longer holds loses its slot; the card showing another lobby doesn't.
    disarmLeft()
    leaveOtherLobbies(view)
    syncPlanning()
    watchAnchor(view, run, view === null ? -1 : memberIndex(view))
    render()
  })
  const stopState = onStateChange(render)
  const stopEditor = onClaimEditorChange(syncDrawing)
  // The account can load after the last presence change; the team is read once it has, whether
  // or not anything else changes.
  const teamTimer = setInterval(syncTeam, TEAM_RETRY_MS)
  // A style swap attaches the same map again; follow each map once.
  let followed: MapLike | null = null
  const stopMaps = onMapAttached((map) => {
    if (map === followed) return
    followed?.off('moveend', render)
    map.on('moveend', render)
    followed = map
  })
  render()
  return () => {
    running = false
    stopTiming()
    stopPresence()
    stopState()
    stopEditor()
    stopMaps()
    followed?.off('moveend', render)
    if (isCaptureModeActive()) stopClaimMode()
    clearInterval(teamTimer)
    for (const view of eventViews())
      if (view.run !== null) sendCapture(view.server, { type: 'capture-leave' })
    // As when the event ends: nothing plans, waits for a slot or watches an anchor.
    stopPlanning()
    disarmLeft(true)
    watchAnchor(null, null, -1)
    useLobbyServer(null)
    removeElement()
    if (timer !== null) clearInterval(timer)
    timer = null
    requestMapFrame()
  }
}
