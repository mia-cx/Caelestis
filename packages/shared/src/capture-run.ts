import { isPackedBits, unpackBits } from './bitmask.js'
import { isRecord, isSafeInteger } from './guards.js'
import { MAX_PRESENCE_SUBSCRIBERS } from './presence.js'
import type { PainterIdentity } from './telemetry.js'
import {
  CAPTURE_ANCHOR_INSET,
  chainLines,
  MAX_CAPTURE_ANCHOR_INSET,
  MIN_CAPTURE_ANCHOR_INSET,
  pairLines,
  type TerritoryTeam,
} from './territory.js'
import { isWorkIdentity } from './work.js'

/**
 * A capture run, which painters see as a lobby: a group of painters who place one planned wall in
 * turn, a few hundred milliseconds apart, so each leg lands next to the one before and the last
 * closes the loop.
 *
 * Lobbies live in a presence room, any number per event team. Any painter who can write opens one
 * and joins it as its host; painters join from the team's lobby list. The host, or an administrator
 * in the lobby, locks in a wall, and the wall is cut into one leg per painting member, so every
 * member, server and client, derives the same legs from the lobby with `captureLines`. Only Lock in
 * hands out legs: a painter who joins afterwards waits in `waiting`, without one, until the next
 * lock-in, and one who leaves before the countdown leaves their place empty. `members` holds exactly
 * the places the lock-in gave out, so a client that predates `waiting` derives the same legs.
 * Painters may also watch a lobby instead, in `watching`: they see it and its wall but have no place,
 * and nothing in the lobby counts or waits for them.
 * Painters go in pairs from the wall's two anchors: painter `i` (from 0) paints leg `i` at `startsAt + floor(i / 2) * staggerMs`, on the server's clock, which
 * each client estimates with `clock` round trips. A `spur`, which has anchor A alone, goes one
 * painter at a time out from it: leg `i` at `startsAt + i * staggerMs`. The lobby's coordinator always paints in the last
 * step while a member, so the closing leg, and the captured area, is theirs: the painter who opened
 * it, until whoever runs the lobby hands the closing leg to another member. The host and the closer
 * start as the same painter but are separate roles: handing over one leaves the other.
 *
 * The `distribution` decides how many legs the wall is cut into: one per painting member, or the
 * fewest that fit, with the painting members past them standing by as reserves.
 *
 * The last `guards` members, at most half the lobby, are anchor guards, outside the stagger: each
 * paints a zone that thickens the wall where one end meets the team's territory, at `startsAt`
 * with the first painter, then watches that anchor and repaints it if an enemy cuts it. Guards
 * alternate between anchors A and B, each with their own zone; a lone guard holds both. A spur's
 * guards all hold A.
 */

/** The most painters a lobby plans its wall for, and the most anchor guards it sets. */
export const MAX_CAPTURE_PAINTERS = 64
/** The widest and tallest box a line's pixels may span, in pixels: the whole event arena. */
export const MAX_CAPTURE_LINE_SPAN = 2_048
/** Pixels in one leg: a painter's full charges in the territory event. */
export const MAX_CAPTURE_LINE_PIXELS = 60
/**
 * Pixels in a locked wall. Far past what the planner sizes for `MAX_CAPTURE_PAINTERS`: a drawn
 * wall only needs enough painters in the lobby to carry it, and this bounds what the wire takes.
 */
export const MAX_CAPTURE_WALL_PIXELS = 8_192
/** The longest `covered` a member reports: a bit for each pixel of the largest wall, in base64. */
export const MAX_CAPTURE_COVERAGE_LENGTH = Math.ceil(Math.ceil(MAX_CAPTURE_WALL_PIXELS / 8) / 3) * 4
/**
 * A private lobby's code: its host shares it, and only someone who types it joins. The server makes
 * it from letters that never read as digits, so it is easy to say aloud and type on a phone.
 */
export const CAPTURE_CODE_LENGTH = 6
export const CAPTURE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const CAPTURE_CODE = new RegExp(`^[${CAPTURE_CODE_ALPHABET}]{${CAPTURE_CODE_LENGTH}}$`)

/** Whether `value` is a private lobby's code, as the server makes them. */
export const isCaptureCode = (value: unknown): value is string =>
  typeof value === 'string' && CAPTURE_CODE.test(value)

/** A code as a painter typed it: spaces and dashes dropped, in capitals. Null when it can't be one. */
export const normaliseCaptureCode = (typed: string): string | null => {
  const code = typed.replace(/[\s-]/g, '').toUpperCase()
  return isCaptureCode(code) ? code : null
}

/** Members in one lobby: everyone a room can hold. */
export const MAX_CAPTURE_MEMBERS = MAX_PRESENCE_SUBSCRIBERS
/** Default time between consecutive steps, long enough for the previous paint to land. */
export const CAPTURE_STAGGER_MS = 500
/**
 * The shortest stagger. It covers network jitter between painters, because Wplace's server validates
 * each paint itself; 100 ms is the floor because painters clicking by hand can't time it tighter.
 */
export const MIN_CAPTURE_STAGGER_MS = 100
export const MAX_CAPTURE_STAGGER_MS = 2_000
/** A run's stagger is a whole number of these. */
export const CAPTURE_STAGGER_STEP_MS = 50
/** Default time from the start of the countdown to the first painter's slot. */
export const CAPTURE_LEAD_MS = 10_000
/** The shortest and longest lead a host can set; a lead is a whole number of seconds. */
export const MIN_CAPTURE_LEAD_MS = 3_000
export const MAX_CAPTURE_LEAD_MS = 30_000
export const CAPTURE_LEAD_STEP_MS = 1_000

/**
 * How a locked wall is shared: `even` cuts one leg per painting member; `reserve` cuts the fewest
 * legs that fit a painter's charges, for the first painting members, and the rest stand by.
 */
export type CaptureDistribution = 'even' | 'reserve'

export interface CaptureMember {
  readonly sessionId: string
  readonly painter: PainterIdentity
  /** How many of their own leg's pixels they have drafted, or the team already holds. */
  readonly drafted: number
  /**
   * The wall's pixels their tab has drafted or the team already holds, as `packBits` over the
   * wall's pixels in order, so a pixel anyone drafts counts once. Missing from a tab that predates
   * it, and until they report on the current cut.
   */
  readonly covered?: string
  /**
   * Whether they pressed Ready since the last re-cut. Missing from a tab with no Ready button,
   * which Wait for Ready never waits for.
   */
  readonly ready?: boolean
  /**
   * Their place in the order members joined, from 0 for the opener; the longest-standing member
   * takes over as host. Missing on a member stored by backend 1.6.0, who counts as 0.
   */
  readonly joined?: number
  /**
   * Set when they left a place they hold: after the closing leg was painted, or after the lock-in
   * gave them a part. They keep the place, so everyone else keeps the leg, slot and guard role it
   * gave them. Before the countdown, they take it back by joining again from the same browser.
   */
  readonly left?: true
  /**
   * Counts the times this painter was seated: switched into a place or out to wait, given one by a
   * lock-in, or taken over by a new session. A switch moves a painter without a re-cut, so the cut
   * alone can't tell a draft or Ready report about their old place from one about their new one;
   * reports name the seat they were sent from, and the server ignores one from an earlier seat.
   * Missing until first counted, which reads as 0; tabs that predate it ignore it and send reports
   * without it, which count as before.
   */
  readonly seat?: number
  /**
   * The browser the place belongs to, as the server hashes its client id: only a session from
   * that browser takes the place over. The server keeps it and strips it before sending lobbies.
   */
  readonly client?: string
  /**
   * Their tab's round trip to Wplace, in milliseconds, as their session last sent it
   * (`capture-rtt`) when the lobby was last ordered by latency (`capture-order-latency`). Missing
   * before that, and for a member whose session had sent none still fresh.
   */
  readonly wplaceRttMs?: number
}

/**
 * Someone watching a lobby: they see it, its members and its wall, but never paint in it, and no
 * count, cut or Ready includes them.
 */
export interface CaptureWatcher {
  readonly sessionId: string
  readonly painter: PainterIdentity
  /** The browser the spot belongs to, as on `CaptureMember`; stripped before sending. */
  readonly client?: string
}

export interface CaptureRun {
  readonly id: string
  /** The event team the lobby is for: its opener's. Only that team's sessions hear of it. */
  readonly team: TerritoryTeam
  /**
   * The Wplace user who opened the lobby; the lobby list names it after them. Missing on a lobby
   * opened before the server recorded it, which the list names after its closer instead.
   */
  readonly opener?: number
  /**
   * The Wplace user who closes the wall: while they are a member they paint the closing leg, so the
   * captured area is attributed to them. The opener, until the host gives the leg to someone else.
   */
  readonly coordinator: number | null
  /**
   * The session of the member who runs the lobby: its opener, then whoever has been in it longest
   * once they leave. Missing on a lobby stored by backend 1.6.0; `captureHostIndex` reads that one
   * as hosted by its opener, then its first member.
   */
  readonly host?: string
  /** The painters live planning sizes walls for, at `MAX_CAPTURE_LINE_PIXELS` each. */
  readonly painters: number
  /** Anchor guards live planning gives zones to, and the most members who guard. */
  readonly guards: number
  readonly distribution: CaptureDistribution
  /**
   * Set when Start countdown also waits for everyone who paints at a slot to press Ready; missing
   * when it doesn't.
   */
  readonly waitForReady?: true
  /**
   * In paint order, guards last: everyone while the host is still choosing, and once a wall is
   * locked in, the places the lock-in gave out, including any left empty since.
   */
  readonly members: readonly CaptureMember[]
  /**
   * Who joined after the lock-in, in the order they joined: they have no leg, role or slot until
   * the next lock-in seats them. Missing while nobody waits.
   */
  readonly waiting?: readonly CaptureMember[]
  /**
   * Who watches the lobby, in the order they started. Missing while nobody watches; clients before
   * it drop the key and never see them.
   */
  readonly watching?: readonly CaptureWatcher[]
  /**
   * The locked-in wall: its pixels to paint from anchor A to anchor B, as flat world coordinates
   * `[x0, y0, x1, y1, …]`. Null while the host is still choosing.
   */
  readonly wall: readonly number[] | null
  /**
   * A locked-in wall that reaches the team's territory at anchor A alone, in place of `wall`, flat
   * like it: its legs follow one another out from A, one step each (`chainLines`), and its guards
   * all hold A. `wall` stays null beside it, so a tab that predates it sees a lobby still choosing
   * and derives no legs or slots it would paint wrong. `captureWall` reads either.
   */
  readonly spur?: readonly number[]
  /** The locked-in wall's guard zones, one per `guards`, flat like `wall`. */
  readonly guardZones: readonly (readonly number[])[]
  readonly startsAt: number | null
  /**
   * For a countdown started with no wall locked in, each member's countdown step, in member order:
   * the host's tab groups the painters by how many drafts lie between theirs and the team's
   * territory (`capture-go-free`). Missing otherwise. Tabs that predate it would count down to the
   * wrong slots, so the server gives places in such a lobby only to sessions that read it.
   */
  readonly steps?: readonly number[]
  readonly staggerMs: number
  /**
   * Time from the start of the countdown to the first painter's slot. Missing on a lobby stored
   * before hosts could set it; `captureLead` reads it with the default.
   */
  readonly leadMs?: number
  /**
   * Cells each end of the wall reaches into the team's territory, which plans and the locked wall
   * hold. Missing on a lobby stored before hosts could set it; `captureAnchorInset` reads it with
   * the default.
   */
  readonly anchorInset?: number
  /**
   * How many of the locked wall's cells each end's recess holds, A then B: the inset, or fewer
   * where the team's cells ran out, and 0 at B for a `spur`. Missing on a wall locked by a tab
   * before it; `captureRecess` reads both ends as the inset.
   */
  readonly recess?: readonly [number, number]
  /**
   * The territory the locked wall gains, as the host's plan counted it at Lock in, so everyone
   * sees what the lobby is for through the countdown and after it. Missing with no wall, and on a
   * wall locked by a tab before it.
   */
  readonly gained?: number
  /**
   * How much of `gained` the wall's plan encloses past the wall's own pixels: 0 for a wall, such
   * as a spur, that gains only what it paints. Missing as `gained` is.
   */
  readonly centre?: number
  /**
   * A private lobby's code. Only those in it, painting, waiting or watching, are sent it, and its
   * members' viewports and drafts reach only them; others join it with the code alone
   * (`capture-join-code`). Missing on an open lobby.
   */
  readonly code?: string
  /**
   * Counts every re-cut of the members' legs. A draft report names the lobby and cut it measured,
   * so one sent before a re-cut, or from a lobby the painter has since left, never counts.
   */
  readonly cut: number
}

/** A lobby's settings, as its host edits them until the countdown starts. */
export interface CaptureSettings {
  readonly painters: number
  /** The guards chosen; a lobby only uses as many as half its members. */
  readonly guards: number
  readonly staggerMs: number
  readonly leadMs: number
  readonly distribution: CaptureDistribution
  /** Start countdown also waits for everyone who paints at a slot to press Ready. */
  readonly waitForReady: boolean
  readonly anchorInset: number
}

/** The settings a painter's first lobby opens with. */
export const DEFAULT_CAPTURE_SETTINGS: CaptureSettings = {
  painters: 3,
  guards: 0,
  staggerMs: CAPTURE_STAGGER_MS,
  leadMs: CAPTURE_LEAD_MS,
  distribution: 'even',
  waitForReady: false,
  anchorInset: CAPTURE_ANCHOR_INSET,
}

/** A whole number of `step`s from `min` to `max`, or `fallback` when `value` is not a number. */
const stepped = (value: unknown, min: number, max: number, step: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value / step) * step))
    : fallback

/** Lobby settings read back from storage, each within its bounds; the default fills the rest. */
export const normaliseCaptureSettings = (stored: unknown): CaptureSettings => {
  const value = isRecord(stored) ? stored : {}
  const fallback = DEFAULT_CAPTURE_SETTINGS
  return {
    painters: stepped(value.painters, 1, MAX_CAPTURE_PAINTERS, 1, fallback.painters),
    guards: stepped(value.guards, 0, MAX_CAPTURE_PAINTERS, 1, fallback.guards),
    staggerMs: stepped(
      value.staggerMs,
      MIN_CAPTURE_STAGGER_MS,
      MAX_CAPTURE_STAGGER_MS,
      CAPTURE_STAGGER_STEP_MS,
      fallback.staggerMs,
    ),
    leadMs: stepped(
      value.leadMs,
      MIN_CAPTURE_LEAD_MS,
      MAX_CAPTURE_LEAD_MS,
      CAPTURE_LEAD_STEP_MS,
      fallback.leadMs,
    ),
    distribution: value.distribution === 'reserve' ? 'reserve' : 'even',
    waitForReady: value.waitForReady === true,
    anchorInset: stepped(
      value.anchorInset,
      MIN_CAPTURE_ANCHOR_INSET,
      MAX_CAPTURE_ANCHOR_INSET,
      1,
      fallback.anchorInset,
    ),
  }
}

/** A lobby's time from the start of the countdown to the first painter's slot. */
export const captureLead = (run: CaptureRun): number => run.leadMs ?? CAPTURE_LEAD_MS

/** Cells each end of a lobby's wall reaches into the team's territory. */
export const captureAnchorInset = (run: CaptureRun): number =>
  run.anchorInset ?? CAPTURE_ANCHOR_INSET

/**
 * The locked-in wall, from anchor A, whether it reaches the territory at both ends (`wall`) or at
 * A alone (`spur`); null while the host is still choosing.
 */
export const captureWall = (run: CaptureRun): readonly number[] | null =>
  run.wall ?? run.spur ?? null

/** Whether the locked wall reaches the territory at anchor A alone: see `CaptureRun.spur`. */
export const captureOneEnded = (run: CaptureRun): boolean => run.spur !== undefined

/** How many of the locked wall's cells each end's recess holds, A then B; a spur's B holds none. */
export const captureRecess = (run: CaptureRun): readonly [number, number] => {
  const [a, b] = run.recess ?? [captureAnchorInset(run), captureAnchorInset(run)]
  return captureOneEnded(run) ? [a, 0] : [a, b]
}

/** The settings a lobby opens with. */
export interface CaptureLobbyOpening {
  readonly painters: number
  readonly staggerMs: number
  readonly guards?: number
  readonly leadMs?: number
  readonly distribution?: CaptureDistribution
  readonly waitForReady?: boolean
  readonly anchorInset?: number
}

/** Open a lobby and join it. */
export interface CaptureNewLobby extends CaptureLobbyOpening {
  readonly type: 'capture-new'
}

/** Open a private lobby, with a code, and join it. */
export interface CaptureNewPrivateLobby extends CaptureLobbyOpening {
  readonly type: 'capture-new-private'
}

/**
 * Capture events act on the lobbies of the team the session last reported in `presence-update`.
 * `capture-new` opens a lobby and joins it, leaving any other; `capture-join` names the lobby the
 * painter chose, so one that has closed or started joins nothing. The rest act on the lobby the
 * session is a member of.
 */
export type CaptureClientEvent =
  /**
   * Open a lobby and join it. `capture-new-private` opens it private, with a code: see
   * `CaptureRun.code`. A server that predates it can't decode it and opens nothing, where a flag
   * it dropped would open the lobby for the whole team.
   */
  | CaptureNewLobby
  | CaptureNewPrivateLobby
  /** Paint in lobby `run`: join it, or from watching it, join as anyone new would. */
  | { readonly type: 'capture-join'; readonly run: string }
  /** Watch lobby `run`: from outside it, or by stepping back from a place in it. */
  | { readonly type: 'capture-watch'; readonly run: string }
  | { readonly type: 'capture-leave' }
  /** Join the private lobby with this code, as `capture-join` joins an open one. */
  | { readonly type: 'capture-join-code'; readonly code: string }
  /** The host gives their private lobby a new code; the old one joins nobody after. */
  | { readonly type: 'capture-code' }
  /**
   * Whoever runs the lobby acts on another member: `capture-kick` takes them out of the lobby,
   * `capture-sideline` moves a painter to watching, and `capture-host` makes a painter the host.
   */
  | { readonly type: 'capture-kick'; readonly member: string }
  | { readonly type: 'capture-sideline'; readonly member: string }
  | { readonly type: 'capture-host'; readonly member: string }
  /**
   * After a lock-in and before the countdown, whoever runs the lobby gives `member`'s place, held
   * or left empty, to `waiting`, who waits for the next lock-in. They take it as it stands: its
   * leg or guard zone, its turn, and the closing leg if it has it. Whoever held it waits instead.
   */
  | { readonly type: 'capture-switch'; readonly member: string; readonly waiting: string }
  /** An administrator painting in the lobby, placed or waiting, makes themselves its host. */
  | { readonly type: 'capture-take-host' }
  /** Only the settings the host changed, so edits to different settings never undo each other. */
  | {
      readonly type: 'capture-settings'
      readonly painters?: number
      readonly guards?: number
      readonly staggerMs?: number
      readonly leadMs?: number
      readonly distribution?: CaptureDistribution
      readonly waitForReady?: boolean
      readonly anchorInset?: number
    }
  /** Move a member one place earlier (-1) or later (1); see `moveCaptureMember`. */
  | { readonly type: 'capture-move'; readonly member: string; readonly by: -1 | 1 }
  /**
   * Order the painters with a leg by their latest round trip to Wplace, slowest first, those with
   * none last. The closer keeps the closing leg, and guards and reserves keep their places.
   */
  | { readonly type: 'capture-order-latency' }
  /** Give a member the closing leg: they become the coordinator. */
  | { readonly type: 'capture-closer'; readonly member: string }
  /**
   * Lock in a planned wall, from anchor A to anchor B, or a drawn `spur` out from A alone, its
   * guard zones, and the anchor inset and recesses it was planned with. Tabs before them send
   * neither, for a wall planned at 3 px. A server that predates `spur` can't decode a lock without
   * `wall`, and drops it.
   */
  | {
      readonly type: 'capture-lock'
      readonly wall: readonly number[]
      readonly guardZones: readonly (readonly number[])[]
      readonly anchorInset?: number
      readonly recess?: readonly [number, number]
      /** See `CaptureRun.gained` and `centre`; missing from tabs that predate them. */
      readonly gained?: number
      readonly centre?: number
    }
  | {
      readonly type: 'capture-lock'
      readonly spur: readonly number[]
      readonly guardZones: readonly (readonly number[])[]
      readonly anchorInset?: number
      readonly recess?: readonly [number, number]
      /** See `CaptureRun.gained` and `centre`; missing from tabs that predate them. */
      readonly gained?: number
      readonly centre?: number
    }
  | { readonly type: 'capture-unlock' }
  /** What this member has drafted on cut `cut` of lobby `run`; see `CaptureMember`. */
  | {
      readonly type: 'capture-drafted'
      readonly run: string
      readonly drafted: number
      readonly covered?: string
      readonly cut: number
      /** The sender's `CaptureMember.seat` when they sent it; missing from tabs that predate it. */
      readonly seat?: number
    }
  /**
   * Press or release Ready on cut `cut` of lobby `run`. A tab with a Ready button says so on its
   * socket (`captureReady` in `presence-update`); it also sends `ready: false` for a place a
   * server gave out before it knew of Ready, so the lobby knows it can wait for that tab.
   */
  | {
      readonly type: 'capture-ready'
      readonly run: string
      readonly cut: number
      readonly ready: boolean
      /** As on `capture-drafted`. */
      readonly seat?: number
    }
  /** Start the countdown with the locked wall. */
  | { readonly type: 'capture-go' }
  /**
   * Start lobby `run` on cut `cut` with no wall: `groups` names the members painting at each step,
   * by session, in order, and a member it leaves out paints after the last group. Refused once
   * the lobby has moved on, as when a lock-in re-cut it. Tabs that would count down to the wrong
   * slot move to watching first, and nothing starts that time; without `groups`, as from a host
   * who can't read every draft yet, that is all it does. A server that predates it drops it.
   */
  | {
      readonly type: 'capture-go-free'
      readonly run: string
      readonly cut: number
      readonly groups?: readonly (readonly string[])[]
    }
  /**
   * Stop the countdown before the closing leg is painted: the lobby goes back to before Start,
   * with its wall, legs, drafts and Ready as they were, and a countdown with no wall back to no
   * shape. A server that predates it drops it.
   */
  | { readonly type: 'capture-stop' }
  | { readonly type: 'capture-close' }
  | { readonly type: 'clock'; readonly sent: number }
  /**
   * A tab's recent round trip to Wplace, which the server keeps for ordering a lobby by latency.
   * Sent while the tab is in a lobby, at most every `CAPTURE_RTT_GAP_MS`.
   */
  | { readonly type: 'capture-rtt'; readonly wplaceRttMs: number }
  /**
   * Sent only by Caelestis 1.8.13 and older, once it has clicked Paint at the painter's slot for
   * them. Its timing fields are no longer read.
   */
  | { readonly type: 'capture-timing' }
  | LatencyReport

/**
 * A tab's latency to Wplace, sent now and then for the server's log: the median of its recent
 * round trips over `rttSamples` of them, and each paint request its Paint clicks sent since the
 * last report.
 */
export interface LatencyReport {
  readonly type: 'latency-report'
  readonly wplaceRttMs: number | null
  readonly rttSamples: number
  readonly paints: readonly PaintLatency[]
}

/** A Paint click's request: sent `clickToSendMs` after the click, answered `sendToResponseMs` later. */
export interface PaintLatency {
  readonly clickToSendMs: number
  readonly sendToResponseMs: number | null
  readonly status: PaintRequestStatus
}

/** The most paints one latency report carries; a tab keeps its newest. */
export const MAX_LATENCY_PAINTS = 20
/** The most round trips a latency report's median may be taken over. */
export const MAX_LATENCY_RTT_SAMPLES = 64
/** The shortest gap between a session's latency reports; the server ignores one sooner. */
export const LATENCY_REPORT_GAP_MS = 60_000

/** The shortest gap between a session's `capture-rtt` messages; the server ignores one sooner. */
export const CAPTURE_RTT_GAP_MS = 10_000
/** How often a tab in a lobby sends its round trip again when it hasn't changed. */
export const CAPTURE_RTT_REFRESH_MS = 5 * 60_000
/**
 * How long a server orders a lobby by a session's last `capture-rtt`: a refresh, and a minute to
 * spare. A tab sends one at least that often while it measures anything, so an older value is
 * from one that stopped measuring, and counts as unmeasured.
 */
export const LATENCY_FRESH_MS = CAPTURE_RTT_REFRESH_MS + 60_000

/**
 * What became of a paint request Wplace sent: its HTTP status, or `no-response` (it never
 * answered in time) or `failed` (the request errored).
 */
export type PaintRequestStatus = number | 'no-response' | 'failed'

/** The longest duration a latency report carries; clients clamp longer ones to it. */
export const MAX_CAPTURE_TIMING_MS = 60_000

export type CaptureServerEvent =
  /** Every lobby of the session's team, whenever one of them changes. */
  | { readonly type: 'capture-runs'; readonly runs: readonly CaptureRun[] }
  /** Answers a client's `clock`: `at` is the server's time when it answered. */
  | { readonly type: 'clock'; readonly sent: number; readonly at: number }

/** Everyone in the lobby: its places in paint order, then those waiting for the next lock-in. */
export const captureEveryone = (run: CaptureRun): readonly CaptureMember[] =>
  run.waiting === undefined ? run.members : [...run.members, ...run.waiting]

/** Everyone watching the lobby rather than painting in it. */
export const captureWatching = (run: CaptureRun): readonly CaptureWatcher[] => run.watching ?? []

/** The most anchor guards a lobby of this size sets: half of it, rounded down. */
export const maxCaptureGuards = (run: CaptureRun): number =>
  Math.min(MAX_CAPTURE_PAINTERS, Math.floor(run.members.length / 2))

/**
 * Members who guard: up to `guards`, and never more than half the lobby. A countdown with no wall
 * has no anchors to guard, so everyone paints in it.
 */
export const captureGuardCount = (run: CaptureRun): number =>
  run.steps === undefined ? Math.min(run.guards, maxCaptureGuards(run)) : 0

/** Members who paint the wall or stand by as reserves: everyone but the guards. */
export const capturePainterCount = (run: CaptureRun): number =>
  run.members.length - captureGuardCount(run)

/**
 * Legs the wall is cut into, one for each of the first painting members: all of them, or with
 * `reserve` and a wall locked in, the fewest that fit a painter's charges.
 */
export const captureLegCount = (run: CaptureRun): number => {
  const painting = capturePainterCount(run)
  const wall = captureWall(run)
  if (run.distribution === 'even' || wall === null) return painting
  const fewest = Math.ceil(wall.length / 2 / MAX_CAPTURE_LINE_PIXELS)
  return Math.min(painting, Math.max(1, fewest))
}

/** Whether member `index` is an anchor guard rather than a wall painter. */
export const isCaptureGuard = (run: CaptureRun, index: number): boolean =>
  index >= capturePainterCount(run)

/** Whether member `index` is a reserve: a painting member past the legs, with nothing to paint. */
export const isCaptureReserve = (run: CaptureRun, index: number): boolean =>
  index >= captureLegCount(run) && !isCaptureGuard(run, index)

/**
 * The countdown step member `index` paints at: with no wall, the step the countdown gave them;
 * otherwise pairs share one, a spur's legs take one each, and guards paint with the first.
 */
export const captureStep = (run: CaptureRun, index: number): number =>
  run.steps !== undefined
    ? (run.steps[index] ?? 0)
    : isCaptureGuard(run, index)
      ? 0
      : captureOneEnded(run)
        ? index
        : Math.floor(index / 2)

/** Countdown steps the countdown takes, the first included. */
export const captureSteps = (run: CaptureRun): number =>
  run.steps !== undefined
    ? Math.max(0, ...run.steps) + 1
    : captureOneEnded(run)
      ? captureLegCount(run)
      : Math.ceil(captureLegCount(run) / 2)

/**
 * When member `index` paints, on the server's clock; null until the countdown starts, and for a
 * reserve.
 */
export const captureSlot = (run: CaptureRun, index: number): number | null =>
  run.startsAt === null || isCaptureReserve(run, index)
    ? null
    : run.startsAt + captureStep(run, index) * run.staggerMs

/** When the last step is painted, on the server's clock; null until the countdown starts. */
export const captureEndsAt = (run: CaptureRun): number | null =>
  run.startsAt === null ? null : run.startsAt + Math.max(0, captureSteps(run) - 1) * run.staggerMs

/** How many more painters a wall of `pixels` needs so no leg exceeds a painter's charges. */
export const captureShortfall = (pixels: number, painters: number): number =>
  Math.max(0, Math.ceil(pixels / MAX_CAPTURE_LINE_PIXELS) - painters)

const derivedLegs = new WeakMap<CaptureRun, readonly (readonly number[])[]>()

/**
 * Each leg as the indices of its pixels in the wall, cut with `pairLines`, or a spur's with
 * `chainLines`; see `captureLines`.
 */
const captureLegs = (run: CaptureRun): readonly (readonly number[])[] => {
  const known = derivedLegs.get(run)
  if (known !== undefined) return known
  const wall = captureWall(run)
  const pixels = Array.from({ length: (wall?.length ?? 0) / 2 }, (_, at) => at)
  const cut = captureOneEnded(run) ? chainLines : pairLines
  const legs = wall === null ? [] : cut(pixels, captureLegCount(run), MAX_CAPTURE_LINE_PIXELS)
  derivedLegs.set(run, legs)
  return legs
}

const derivedLines = new WeakMap<CaptureRun, readonly (readonly number[])[]>()

/**
 * Each member's line, in member order: the locked wall cut into `captureLegCount` legs with
 * `pairLines` or, for a spur, `chainLines`, an empty line for each reserve, then each guard's
 * zone. Empty until a wall is locked in. A wall too long for the painters leaves its middle, or a
 * spur its far end, uncut; `captureShortfall` says how
 * many more it needs.
 */
export const captureLines = (run: CaptureRun): readonly (readonly number[])[] => {
  const known = derivedLines.get(run)
  if (known !== undefined) return known
  const wall = captureWall(run)
  let lines: (readonly number[])[] = []
  if (wall !== null) {
    const legs = captureLegs(run).map((leg) =>
      leg.flatMap((at) => [wall[2 * at] as number, wall[2 * at + 1] as number]),
    )
    const reserves = Array.from({ length: capturePainterCount(run) - legs.length }, () => [])
    const zones = Array.from(
      { length: captureGuardCount(run) },
      (_, guard) => run.guardZones[guard] ?? [],
    )
    lines = [...legs, ...reserves, ...zones]
  }
  derivedLines.set(run, lines)
  return lines
}

/**
 * The member order after member `id` trades places with the next painter earlier (-1) or later (1),
 * as session ids. The coordinator keeps the last painter's place and a place left empty keeps its
 * own, so a move steps over both. Null when the move has nowhere to go, or `id` left their place.
 */
export const moveCaptureMember = (run: CaptureRun, id: string, by: -1 | 1): string[] | null => {
  const pinned = captureCoordinatorIndex(run)
  const rest = run.members.filter((_, index) => index !== pinned)
  const order = rest.map(({ sessionId }) => sessionId)
  const from = order.indexOf(id)
  if (from < 0 || rest[from]?.left === true) return null
  // A place left empty has nobody to trade with: the move passes it, to the next painter still in one.
  let to = from + by
  while (rest[to]?.left === true) to += by
  const neighbour = order[to]
  if (neighbour === undefined) return null
  order[to] = id
  order[from] = neighbour
  return order
}

/**
 * Whether member `index` presses Paint at a slot: they still hold a place whose leg or guard zone
 * has pixels. Only their drafts reach the wall, so only theirs count toward it.
 */
export const capturePaints = (run: CaptureRun, index: number): boolean =>
  run.members[index]?.left !== true && (captureLines(run)[index]?.length ?? 0) > 0

const derivedCoverage = new WeakMap<CaptureRun, Uint8Array>()

/**
 * Which of the wall's pixels someone who paints at a slot has drafted, or the team already holds:
 * one byte per pixel, in wall order. Legs coordinate who drafts what; they don't limit it, so a
 * pixel counts whichever painter drafts it, and they submit it at their own slot. A reserve has no
 * slot to submit at, so theirs don't count. A member's `covered` counts pixel by pixel, so a pixel
 * drafted twice counts once. A tab that predates `covered` only reports a count of its own leg, which can't
 * say which pixels it means, so that leg counts once the count covers all of it.
 */
export const captureCoverage = (run: CaptureRun): Uint8Array => {
  const known = derivedCoverage.get(run)
  if (known !== undefined) return known
  const pixels = (captureWall(run)?.length ?? 0) / 2
  const coverage = new Uint8Array(pixels)
  const legs = captureLegs(run)
  run.members.forEach((member, index) => {
    if (!capturePaints(run, index)) return
    const reported = member.covered === undefined ? null : unpackBits(member.covered, pixels)
    reported?.forEach((bit, at) => {
      if (bit !== 0) coverage[at] = 1
    })
    const leg = legs[index]
    if (leg !== undefined && member.drafted >= leg.length) for (const at of leg) coverage[at] = 1
  })
  derivedCoverage.set(run, coverage)
  return coverage
}

/**
 * How many pixels of each member's line are drafted, in member order: of a leg, by anyone; of a
 * guard zone, which only its guard paints, by its guard as they report it.
 */
export const captureLinesDrafted = (run: CaptureRun): readonly number[] => {
  const coverage = captureCoverage(run)
  const legs = captureLegs(run)
  return run.members.map((member, index) => {
    const leg = legs[index]
    if (leg === undefined) return member.drafted
    return leg.reduce((count, at) => count + (coverage[at] ?? 0), 0)
  })
}

/** Whether every pixel of the locked wall is drafted, by anyone with a slot, or already the team's. */
export const captureWallDrafted = (run: CaptureRun): boolean =>
  captureWall(run) !== null && captureCoverage(run).every((bit) => bit !== 0)

/**
 * Whether Start countdown waits for member `index` to press Ready: Wait for Ready is on, they paint
 * at a slot, and their tab has a Ready button.
 */
export const captureAwaitsReady = (run: CaptureRun, index: number): boolean =>
  run.waitForReady === true && capturePaints(run, index) && run.members[index]?.ready !== undefined

/** Whether everyone Start countdown waits for has pressed Ready; true while Wait for Ready is off. */
export const captureMembersReady = (run: CaptureRun): boolean =>
  run.members.every((member, index) => member.ready === true || !captureAwaitsReady(run, index))

/** Whether `covered` is a coverage of the lobby's locked wall: a bit for each of its pixels. */
export const isCaptureCoverage = (run: CaptureRun, covered: unknown): covered is string => {
  const wall = captureWall(run)
  return wall !== null && isPackedBits(covered, wall.length / 2)
}

/**
 * Whether someone left a leg or guard zone the lock-in gave them, before the countdown. Nobody else
 * takes it over: the host locks in again to cut the wall for who is left.
 */
export const captureVacant = (run: CaptureRun): boolean =>
  run.startsAt === null &&
  captureWall(run) !== null &&
  run.members.some((member, index) => member.left === true && !isCaptureReserve(run, index))

/**
 * Whether the countdown may start with the locked wall: its legs fit the painting members, every
 * pixel of it is drafted by anyone with a slot or already the team's, and with Wait for Ready on,
 * everyone it waits for has pressed Ready.
 */
export const captureReady = (run: CaptureRun): boolean => {
  const wall = captureWall(run)
  return (
    run.startsAt === null &&
    wall !== null &&
    captureShortfall(wall.length / 2, capturePainterCount(run)) === 0 &&
    captureWallDrafted(run) &&
    captureMembersReady(run)
  )
}

/**
 * The host's index in `captureEveryone`, or -1 when nobody eligible is in the lobby: the recorded
 * host while they are in it, else the member who joined first, ties in member order. A lobby stored
 * by backend 1.6.0 records no host, so its opener hosts while in it. `eligible` narrows who may
 * host, as to the connected sessions.
 */
export const captureHostIndex = (
  run: CaptureRun,
  eligible: (member: CaptureMember) => boolean = () => true,
): number => {
  const members = captureEveryone(run)
  const present = members.flatMap((member, index) =>
    member.left !== true && eligible(member) ? [index] : [],
  )
  const recorded = present.find((index) =>
    run.host === undefined
      ? members[index]?.painter.wplaceUserId === run.opener
      : members[index]?.sessionId === run.host,
  )
  if (recorded !== undefined) return recorded
  const joined = (index: number) => members[index]?.joined ?? 0
  return present.reduce(
    (first, index) => (first < 0 || joined(index) < joined(first) ? index : first),
    -1,
  )
}

/** The member index of the lobby's coordinator, or -1 when they are not a member. */
export const captureCoordinatorIndex = (run: CaptureRun): number =>
  run.coordinator === null
    ? -1
    : run.members.findIndex(({ painter }) => painter.wplaceUserId === run.coordinator)

/**
 * Whether a line's pixels fit a box small enough to draw: a leg is at most one painter's charges,
 * but a wall or a lone guard's zone spans both ends, so the bound is on the box's sides and area
 * rather than the line's length. It caps what a client allocates to draw a line from a server.
 */
export const isCompactCaptureLine = (
  line: readonly number[],
  span = MAX_CAPTURE_LINE_SPAN,
  area = span * span,
): boolean => {
  if (line.length === 0) return true
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (let at = 0; at + 1 < line.length; at += 2) {
    const x = line[at] as number
    const y = line[at + 1] as number
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  const w = maxX - minX + 1
  const h = maxY - minY + 1
  return w <= span && h <= span && w * h <= area
}

/**
 * What a lobby may hold: the painters it plans for and the guards it sets, at most `painters`
 * each, a wall of up to `wallPixels`, and every line within a `span`-sided box of `area`.
 */
export interface CaptureBounds {
  readonly painters: number
  readonly wallPixels: number
  readonly span: number
  readonly area: number
}

/** What a lobby holds now. */
export const CAPTURE_BOUNDS: CaptureBounds = {
  painters: MAX_CAPTURE_PAINTERS,
  wallPixels: MAX_CAPTURE_WALL_PIXELS,
  span: MAX_CAPTURE_LINE_SPAN,
  area: MAX_CAPTURE_LINE_SPAN * MAX_CAPTURE_LINE_SPAN,
}

/**
 * What a lobby held before 64 painters: what backend 1.8 and older take, and userscript 1.9.1 and
 * older read.
 */
export const NARROW_CAPTURE_BOUNDS: CaptureBounds = {
  painters: 16,
  wallPixels: 16 * MAX_CAPTURE_LINE_PIXELS,
  span: 1_024,
  area: 1 << 18,
}

/**
 * How a lock-in's wall and guard zones exceed what `capture-lock` carries within `bounds`, whoever
 * is in the lobby: `over` pixels past its wall's bound, and whether any of them, or a zone past
 * its own pixels, `spread`s over a box past the compact bounds. Zero and false when it fits.
 */
export const captureLockLimit = (
  wall: readonly number[],
  guardZones: readonly (readonly number[])[],
  { painters, wallPixels, span, area }: CaptureBounds = CAPTURE_BOUNDS,
): { readonly over: number; readonly spread: boolean } => ({
  over: Math.max(0, wall.length / 2 - wallPixels),
  spread:
    !isCompactCaptureLine(wall, span, area) ||
    guardZones.length > painters ||
    guardZones.some(
      (zone) =>
        zone.length > 2 * MAX_CAPTURE_LINE_PIXELS || !isCompactCaptureLine(zone, span, area),
    ),
})

const isLine = (value: unknown, pixels: number): value is readonly number[] =>
  Array.isArray(value) &&
  value.length % 2 === 0 &&
  value.length <= pixels * 2 &&
  value.every((n) => isSafeInteger(n) && n >= 0) &&
  isCompactCaptureLine(value)

const isMember = (value: unknown): value is CaptureMember =>
  isRecord(value) &&
  typeof value.sessionId === 'string' &&
  value.sessionId.length <= 64 &&
  isWorkIdentity(value.painter) &&
  isSafeInteger(value.drafted) &&
  (value.joined === undefined || isSafeInteger(value.joined)) &&
  (value.left === undefined || value.left === true) &&
  (value.seat === undefined || isSafeInteger(value.seat)) &&
  (value.wplaceRttMs === undefined || isSafeInteger(value.wplaceRttMs)) &&
  // Only bounded here: `captureCoverage` ignores one that doesn't fit the wall.
  (value.covered === undefined ||
    (typeof value.covered === 'string' && value.covered.length <= MAX_CAPTURE_COVERAGE_LENGTH)) &&
  (value.ready === undefined || typeof value.ready === 'boolean')

const isRecess = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(isSafeInteger)

const isWatcher = (value: unknown): value is CaptureWatcher =>
  isRecord(value) &&
  typeof value.sessionId === 'string' &&
  value.sessionId.length <= 64 &&
  isWorkIdentity(value.painter)

/** A lobby from a server, which is untrusted input. Null when malformed. */
export const decodeCaptureRun = (value: unknown): CaptureRun | null => {
  if (!isRecord(value)) return null
  const {
    id,
    team,
    opener,
    coordinator,
    host,
    painters,
    guards,
    distribution,
    members,
    wall,
    spur,
    guardZones,
    startsAt,
    steps,
    staggerMs,
    leadMs,
    anchorInset,
    recess,
    gained,
    centre,
    code,
    cut,
    waiting,
    watching,
    waitForReady,
  } = value
  if (
    typeof id !== 'string' ||
    !(team === 0 || team === 1 || team === 2 || team === 3) ||
    !(opener === undefined || isSafeInteger(opener)) ||
    !(coordinator === null || isSafeInteger(coordinator)) ||
    !(host === undefined || (typeof host === 'string' && host.length <= 64)) ||
    !isSafeInteger(painters) ||
    !isSafeInteger(guards) ||
    !(distribution === 'even' || distribution === 'reserve') ||
    !Array.isArray(members) ||
    members.length > MAX_CAPTURE_MEMBERS ||
    !members.every(isMember) ||
    !(wall === null || isLine(wall, MAX_CAPTURE_WALL_PIXELS)) ||
    // A lobby locks one wall: a spur stands in for `wall`, never beside it.
    !(spur === undefined || (wall === null && isLine(spur, MAX_CAPTURE_WALL_PIXELS))) ||
    !Array.isArray(guardZones) ||
    guardZones.length > MAX_CAPTURE_PAINTERS ||
    !guardZones.every((zone) => isLine(zone, MAX_CAPTURE_LINE_PIXELS)) ||
    !(startsAt === null || isSafeInteger(startsAt)) ||
    !(
      steps === undefined ||
      (Array.isArray(steps) &&
        steps.length === members.length &&
        steps.every((step) => isSafeInteger(step) && step >= 0 && step < MAX_CAPTURE_MEMBERS))
    ) ||
    !isSafeInteger(staggerMs) ||
    !(leadMs === undefined || isSafeInteger(leadMs)) ||
    !(anchorInset === undefined || isSafeInteger(anchorInset)) ||
    !(recess === undefined || isRecess(recess)) ||
    !(gained === undefined || isSafeInteger(gained)) ||
    !(centre === undefined || isSafeInteger(centre)) ||
    !(code === undefined || isCaptureCode(code)) ||
    !isSafeInteger(cut) ||
    !(waitForReady === undefined || waitForReady === true) ||
    !(
      waiting === undefined ||
      (Array.isArray(waiting) &&
        members.length + waiting.length <= MAX_CAPTURE_MEMBERS &&
        waiting.every(isMember))
    ) ||
    !(
      watching === undefined ||
      (Array.isArray(watching) &&
        members.length + (Array.isArray(waiting) ? waiting.length : 0) + watching.length <=
          MAX_CAPTURE_MEMBERS &&
        watching.every(isWatcher))
    )
  )
    return null
  return {
    id,
    team,
    ...(opener === undefined ? {} : { opener }),
    coordinator,
    ...(host === undefined ? {} : { host }),
    painters,
    guards,
    distribution,
    ...(waitForReady === undefined ? {} : { waitForReady }),
    members,
    wall,
    ...(spur === undefined ? {} : { spur }),
    guardZones,
    startsAt,
    ...(steps === undefined ? {} : { steps }),
    staggerMs,
    ...(leadMs === undefined ? {} : { leadMs }),
    ...(anchorInset === undefined ? {} : { anchorInset }),
    ...(recess === undefined ? {} : { recess }),
    ...(gained === undefined ? {} : { gained }),
    ...(centre === undefined ? {} : { centre }),
    ...(code === undefined ? {} : { code }),
    cut,
    ...(waiting === undefined ? {} : { waiting }),
    ...(watching === undefined ? {} : { watching }),
  }
}
