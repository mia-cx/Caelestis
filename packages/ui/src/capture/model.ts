/**
 * The capture lobby card: a group of painters in a Wplace territory event placing one planned wall
 * in turn, each a few hundred milliseconds after the one before, so the last painter closes the
 * loop.
 *
 * The userscript owns the lobbies and builds this model; the card renders it and emits intents.
 * One card serves every member and watcher: the lobby's host, or an administrator in it, also edits
 * its settings, orders members, gives the closing leg, locks in a wall, starts and closes, and acts
 * on anyone else in it.
 */

import type { CapturePlanMode } from '@caelestis/shared'

export interface CaptureRunMember {
  /** Stable key for the row: the member's session. */
  readonly id: string
  readonly name: string
  /** The painter's presence colour as CSS, the same colour their leg is drawn in on the map. */
  readonly colour: string
  /**
   * Pixels of their leg drafted by anyone in the lobby, and the leg's length; length 0 before a
   * lock-in. Start countdown waits for every leg to be drafted, whoever drafts it.
   */
  readonly drafted: number
  readonly length: number
  /** After the countdown, pixels of their leg the team holds on Wplace's map; null until then. */
  readonly painted: number | null
  /**
   * Whether they pressed Ready, for someone who paints at a slot before the countdown; null for
   * everyone else. `no-button` is a tab too old to have Ready, which Wait for Ready doesn't wait for.
   */
  readonly ready: 'ready' | 'unready' | 'no-button' | null
  /** This tab's painter. */
  readonly me: boolean
  /** An anchor guard: thickens one end of the wall at the start, then holds it. */
  readonly guard: boolean
  /** A reserve: the wall was cut into fewer legs than painters, so they have none. */
  readonly reserve: boolean
  /** The lobby's closer: they keep the last painter's place and close the wall. */
  readonly closes: boolean
  /** The lobby's host, who runs it; at first its opener, who also closes. */
  readonly hosts: boolean
  /**
   * They left the place the lock-in gave them: before the countdown it stays empty, and after the
   * closing leg it keeps their leg. Either way nobody acts on it, and the painter may watch on.
   */
  readonly vacant: boolean
  /** They joined after the lock-in and wait for the next, with no leg or place yet. */
  readonly waiting: boolean
  /**
   * Their round trip to Wplace in milliseconds, as the lobby was last ordered by latency; null
   * before that, and for a member who had reported none.
   */
  readonly latencyMs: number | null
}

/** Someone watching the lobby: they see it and its wall, but paint in it nowhere. */
export interface CaptureRunWatcher {
  readonly id: string
  readonly name: string
  readonly colour: string
  /** This tab's painter. */
  readonly me: boolean
}

/** A lobby in the list, for painters outside every lobby. */
export interface CaptureLobby {
  readonly id: string
  /** Its host's name. */
  readonly name: string
  readonly members: number
  /** Its countdown has started: it can be watched, not joined. */
  readonly started: boolean
  /** False once its countdown has started or this painter cannot write. */
  readonly canJoin: boolean
  /** False when this painter cannot write. */
  readonly canWatch: boolean
}

/** An event server in the list, with its lobbies; one the painter can't write to has some. */
export interface CaptureServer {
  /** Stable key for the group, and the server `open` names. */
  readonly id: string
  /** Its display name, as the panel shows it. */
  readonly name: string
  /** This painter can open a lobby on it. */
  readonly canOpen: boolean
  /** This painter can open a private lobby on it, and join one by its code. */
  readonly canOpenPrivate: boolean
  /** Its lobbies: those whose countdown has not started first, then those to watch, each largest first. */
  readonly lobbies: readonly CaptureLobby[]
}

export interface CaptureProposal {
  readonly id: string
  /** Where the wall goes, e.g. "Into purple, on the canvas edge". */
  readonly label: string
  /** Territory the wall would gain, and the pixels it paints. */
  readonly gained: number
  readonly pixels: number
  /** More painters the lobby needs before every leg fits a painter's charges; a hint, not a gate. */
  readonly needs: number
  /** The host drew it: Redraw opens it in the editor again. */
  readonly own: boolean
  /** Pixels Wplace would refuse when their slot comes, as they touch no territory then. */
  readonly refused: number
  /** The host drew it touching the team's territory nowhere, so Wplace refuses all of it. */
  readonly detached: boolean
  /**
   * Past what a lock-in carries, however many join: `over` pixels too many, or `spread` over too
   * large an area.
   */
  readonly over: number
  readonly spread: boolean
  /** Redrawn or re-cut since it was planned: its numbers are stale until the next plan lands. */
  readonly planning: boolean
}

export type CapturePhase =
  /** In no lobby: the team's lobbies to join, largest first, and New lobby. */
  | 'list'
  /** In a lobby: members gather, the host locks in a wall. */
  | 'gathering'
  /** Started: every client counts down to its slot. */
  | 'countdown'
  /** Every slot has passed. */
  | 'done'

export interface CaptureRunModel {
  readonly phase: CapturePhase
  /**
   * The card shows only its bar: the header with its one-line summary, and the countdown or the
   * anchor watch when one is running. The host keeps it across the element's removal.
   */
  readonly collapsed: boolean
  /** This painter runs the lobby they are in, as its host or an administrator. */
  readonly canRun: boolean
  /** An administrator painting in the lobby, placed or waiting, who doesn't host it. */
  readonly canTakeHost: boolean
  /** Show my line can fly the map: Caelestis found Wplace's map, so it needn't reload the page. */
  readonly canShowLine: boolean
  /** Outside a lobby: each event server with lobbies to join or room to open one, in the panel's order. */
  readonly servers: readonly CaptureServer[]
  /**
   * More than one event server is connected, so the card names each one: over its lobbies in the
   * list, and in the bar while in a lobby. A connected server with nothing to show still counts.
   */
  readonly named: boolean
  /** In a lobby: the name of its server. */
  readonly server: string | null
  /** The painters the lobby plans for, within 1 to `maxPainters`. */
  readonly painters: number
  readonly maxPainters: number
  /** Anchor guards, from 0 to `maxGuards`: half the lobby, rounded down. */
  readonly guards: number
  readonly maxGuards: number
  /** How the wall is shared: a leg per painter, or the fewest legs with the rest in reserve. */
  readonly distribution: 'even' | 'reserve'
  /** Time between countdown steps, within the shared capture stagger bounds. */
  readonly staggerMs: number
  /** Time from Start countdown to the first painter's slot, within the shared lead bounds. */
  readonly leadMs: number
  /** Start countdown also waits for every member whose tab has Ready to press it. */
  readonly waitForReady: boolean
  /** Pixels each wall end reaches into the team's territory, within the shared inset bounds. */
  readonly anchorInset: number
  /** How this tab plans the proposals it shows: this painter's own choice, never the lobby's. */
  readonly planMode: CapturePlanMode
  /**
   * For a guard once the countdown has started: whether their anchor still belongs to the team.
   * `cut` also plays an alarm; the guard repaints it from their zone.
   */
  readonly anchor: 'intact' | 'cut' | null
  /** In paint order. */
  readonly members: readonly CaptureRunMember[]
  /** Who watches the lobby, in the order they started; this painter too while they watch. */
  readonly watchers: readonly CaptureRunWatcher[]
  /** This painter's part in the lobby: building the wall in turn, guarding an anchor, or neither. */
  readonly role: 'painter' | 'guard' | 'reserve' | null
  /**
   * For whoever runs the lobby: walls planned live from the map, best first, until one is locked
   * in, after the wall they drew, if any. Lock in takes one planned for what is on screen that
   * gains ground, fits the painters' charges and the lock-in's bounds, and paints with nothing
   * refused.
   */
  readonly proposals: readonly CaptureProposal[]
  /** A wall is locked in and cut into legs. */
  readonly locked: boolean
  /** With a wall locked in, the painters still needed before every leg fits; 0 when none. */
  readonly needs: number
  /**
   * For whoever runs the lobby: the countdown may start. Before a lock-in, it starts without a
   * shape, for whatever the painters drafted. With a wall locked in, every pixel of it is drafted,
   * by anyone in the lobby, and with Wait for Ready on, everyone it waits for is Ready.
   */
  readonly canStart: boolean
  /**
   * When this tab's painter paints, as a `performance.now()` time, while counting down and they
   * have a leg. A deadline rather than a remaining time, so the card can count down every frame on
   * its own, shown as `mm:ss.mmm`.
   */
  readonly mySlotAt: number | null
  /**
   * This painter's countdown step, from 1, while they paint: pairs share a step, on a wall drawn
   * out from the territory at one end each leg has its own, and with no shape, painters whose
   * drafts are as many drafts away from the territory share one.
   */
  readonly myTurn: number | null
  /**
   * Countdown steps the countdown takes: the painters in pairs, one by one out from one end, or
   * with no shape, one per draft between the territory and the farthest.
   */
  readonly turns: number
  /** When the first painter paints, as a `performance.now()` time, while counting down. */
  readonly startsAt: number | null
  /** The territory the locked wall gains, as planned at Lock in; null with no wall or no count. */
  readonly gained: number | null
  /**
   * After the countdown, how the wall stands on Wplace's map: its pixels the team doesn't hold;
   * how much of its centre the team doesn't hold yet, null when this tab couldn't learn the centre
   * before the first slot; and whether a gap past the wall's ends lets that centre out, so it
   * won't fill. Null with no wall, and until the map is read.
   */
  readonly result: {
    readonly missing: number
    readonly unfilled: number | null
    readonly leaks: boolean
  } | null
  /** Whoever runs the lobby can still cancel the countdown: until the closing leg's slot. */
  readonly canStop: boolean
  /** A private lobby's code, which is the only way to join it; null for an open lobby. */
  readonly code: string | null
  /** A short status or error, e.g. "Join the event in Wplace's event panel first." */
  readonly message?: string
}

export type CaptureRunIntent =
  /** Collapse the card to its bar, or expand it. */
  | { readonly type: 'set-collapsed'; readonly collapsed: boolean }
  | { readonly type: 'set-painters'; readonly painters: number }
  | { readonly type: 'set-guards'; readonly guards: number }
  | { readonly type: 'set-stagger'; readonly staggerMs: number }
  | { readonly type: 'set-lead'; readonly leadMs: number }
  | { readonly type: 'set-distribution'; readonly distribution: 'even' | 'reserve' }
  | { readonly type: 'set-wait-for-ready'; readonly waitForReady: boolean }
  | { readonly type: 'set-anchor-inset'; readonly anchorInset: number }
  | { readonly type: 'set-plan-mode'; readonly mode: CapturePlanMode }
  /** Press or release this painter's Ready. */
  | { readonly type: 'set-ready'; readonly ready: boolean }
  /** Open a lobby on a server, by its `CaptureServer` id, and join it; private, with a code. */
  | { readonly type: 'open'; readonly server: string; readonly private?: boolean }
  /** Join the private lobby on a server with the code the painter typed. */
  | { readonly type: 'join-code'; readonly server: string; readonly code: string }
  /** For the host of a private lobby: a new code, so the old one joins nobody. */
  | { readonly type: 'new-code' }
  /** Paint in lobby `id`, or without one, switch from watching this lobby to painting in it. */
  | { readonly type: 'join'; readonly id?: string }
  /** Watch lobby `id`, or without one, step back from painting in this lobby to watching it. */
  | { readonly type: 'watch'; readonly id?: string }
  | { readonly type: 'leave' }
  /**
   * For whoever runs the lobby, on someone else in it: take them out of the lobby, move them to
   * watching, or make them host.
   */
  | { readonly type: 'kick'; readonly id: string }
  | { readonly type: 'sideline'; readonly id: string }
  | { readonly type: 'make-host'; readonly id: string }
  /**
   * After a lock-in, for whoever runs the lobby: give member `id`'s place, held or left empty, to
   * `waiting`, who waits for the next lock-in.
   */
  | { readonly type: 'switch'; readonly id: string; readonly waiting: string }
  /** An administrator makes themselves the lobby's host. */
  | { readonly type: 'take-host' }
  /** Move a member one place earlier (-1) or later (1) in the order. */
  | { readonly type: 'move'; readonly id: string; readonly by: -1 | 1 }
  /**
   * Order the painters with a leg by their round trip to Wplace, slowest first; the closer, guards
   * and reserves keep their places.
   */
  | { readonly type: 'order-by-latency' }
  /** Give a member the closing leg, this painter included: they become the closer. */
  | { readonly type: 'closer'; readonly id: string }
  /**
   * Lock in a proposal's wall; `unlock` drops it and planning resumes. Once the capture has
   * finished, `unlock` starts the lobby's next round the same way.
   */
  | { readonly type: 'lock'; readonly id: string }
  | { readonly type: 'unlock' }
  /** Draw a wall on the map to offer with the proposals, or redraw the one drawn. */
  | { readonly type: 'draw-wall' }
  /** Drop the wall drawn and its proposal, in this tab only; it never unlocks a wall. */
  | { readonly type: 'remove-wall' }
  /** Fly the map to this painter's leg. */
  | { readonly type: 'show-line' }
  /** Start the countdown, with the locked wall or, before a lock-in, without a shape. */
  | { readonly type: 'go' }
  /** Stop the countdown, back to before Start. */
  | { readonly type: 'stop' }
  | { readonly type: 'close' }
