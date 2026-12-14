import {
  CAPTURE_ANCHOR_INSET,
  CAPTURE_CODE_ALPHABET,
  CAPTURE_CODE_LENGTH,
  CAPTURE_LEAD_MS,
  type CaptureClientEvent,
  type CaptureMember,
  type CaptureRun,
  type CaptureWatcher,
  captureAnchorInset,
  captureCoordinatorIndex,
  captureEndsAt,
  captureEveryone,
  captureGuardCount,
  captureHostIndex,
  captureLead,
  captureLegCount,
  captureLockLimit,
  capturePainterCount,
  captureReady,
  captureStep,
  captureWall,
  captureWatching,
  isCaptureCoverage,
  isCaptureGuard,
  isCaptureReserve,
  MAX_CAPTURE_MEMBERS,
  maxCaptureGuards,
  moveCaptureMember,
  NARROW_CAPTURE_BOUNDS,
  type PainterIdentity,
  type Scope,
  satisfiesScope,
  type TerritoryTeam,
  type WplaceUserId,
} from '@caelestis/shared'

/** Who sent a capture event, as the room knows the socket. */
export interface CaptureActor {
  readonly sessionId: string
  readonly painter: PainterIdentity
  /** The scope of the credential the socket connected with. */
  readonly scope: Scope
  /** The event team the session reported; it acts on that team's lobbies. */
  readonly team: TerritoryTeam
  /** The hash of the session's browser client id: which places it may take over. */
  readonly client: string
  /** The session's tab has a Ready button, as it said with its team (`captureReady`). */
  readonly readies?: boolean
}

/**
 * A connected session as reconnection sees it: whose it is, from which browser, and whether its
 * tab has a Ready button and reads a spur. Tabs of one browser can run different versions, so
 * those are the session's own. `wplaceRttMs` is its round trip to Wplace from its last
 * `capture-rtt`, while fresh, which ordering by latency goes by.
 */
export interface CaptureSeatOwner {
  readonly painter: WplaceUserId
  readonly client: string
  readonly readies?: boolean
  readonly spurs?: boolean
  /** The session's tab reads the steps of a countdown started with no wall (`captureSteps`). */
  readonly steps?: boolean
  /** The session's tab reads lobbies past userscript 1.9.1's bounds (`captureWide`). */
  readonly wide?: boolean
  readonly wplaceRttMs?: number
}

/** The most painters and guards, and pixels in a wall, that userscript 1.9.1 and older decode. */
/**
 * Whether tabs from userscript 1.9.1 and older can read a lobby. Such a tab refuses the whole list
 * of lobbies over one past these bounds, and reconnects for it again, so it is sent only the
 * lobbies within them (`sentCaptures`) and holds a place in no other (`holders`).
 */
const narrow = (run: CaptureRun): boolean => {
  const { painters } = NARROW_CAPTURE_BOUNDS
  const { over, spread } = captureLockLimit(
    captureWall(run) ?? [],
    run.guardZones,
    NARROW_CAPTURE_BOUNDS,
  )
  return run.painters <= painters && run.guards <= painters && over === 0 && !spread
}

/**
 * The connected sessions whose tabs can hold a place in `run`: all of them, but in a lobby with a
 * spur locked in only those that read one, and in a countdown started with no wall only those that
 * read its steps, and in a lobby past userscript 1.9.1's bounds only those that read it (`narrow`).
 * A tab that predates spurs sees such a lobby still choosing, with no leg, zone or
 * Ready button to act on, and one that predates steps counts down to the wrong slot, so there it
 * holds a place no more than a session that is gone, and it watches instead.
 */
const holders = (
  run: CaptureRun,
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): ReadonlyMap<string, CaptureSeatOwner> => {
  const wide = !narrow(run)
  return run.spur === undefined && run.steps === undefined && !wide
    ? connected
    : new Map(
        [...connected].filter(
          ([, owner]) =>
            (run.spur === undefined || owner.spurs === true) &&
            (run.steps === undefined || owner.steps === true) &&
            (!wide || owner.wide === true),
        ),
      )
}

type RunEvent = Exclude<
  CaptureClientEvent,
  {
    readonly type: 'clock' | 'capture-timing' | 'latency-report' | 'capture-rtt'
  }
>
type OwnEvent = Exclude<
  RunEvent,
  {
    readonly type:
      | 'capture-new'
      | 'capture-new-private'
      | 'capture-join'
      | 'capture-join-code'
      | 'capture-watch'
      | 'capture-take-host'
  }
>

/** A private lobby's code, unlike `taken`: the server's alone to make. */
const newCode = (taken: ReadonlySet<string | undefined> = new Set()): string => {
  for (;;) {
    const picks = crypto.getRandomValues(new Uint32Array(CAPTURE_CODE_LENGTH))
    const code = Array.from(
      picks,
      (pick) => CAPTURE_CODE_ALPHABET[pick % CAPTURE_CODE_ALPHABET.length],
    ).join('')
    if (!taken.has(code)) return code
  }
}

/** Whether a session is in a lobby: in a place it hasn't left, waiting, or watching. */
const inCapture = (run: CaptureRun, sessionId: string): boolean =>
  memberOf(run, sessionId) || watches(run, sessionId)

/**
 * A team's lobbies after one event, or the same array when the event changes nothing or is not
 * allowed. A session is in one lobby at most, painting or watching. Any painter who can write
 * opens, joins, watches and leaves lobbies, and switches between painting and watching in theirs;
 * members report what they have drafted and press Ready. The lobby's host, and an administrator in
 * it (watching too), run it: edit the settings, order members, give the closing leg, lock in a
 * wall, start and close, and act on anyone else in it: kick them, move them to watching, make
 * them host, or after a lock-in switch a place with a painter waiting for the next. An
 * administrator painting in the lobby can also take it over as its host. Nobody joins a lobby whose countdown has started, though anyone may watch it, and
 * nobody leaves a place in one before its closing leg is painted, whether they leave, step back to
 * watching, or are kicked or moved: taking them out then would only leave a hole in the wall.
 * `connected` holds the team's connected sessions, as `connectedCaptures` reads them.
 */
export const applyCaptureEvent = (
  runs: readonly CaptureRun[],
  event: RunEvent,
  actor: CaptureActor,
  now: number,
  newId: () => string,
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): readonly CaptureRun[] => {
  // A tab with a Ready button said so with its team, so Wait for Ready waits for it from the start.
  const readies = actor.readies === true
  const me = (joined: number): CaptureMember => ({
    sessionId: actor.sessionId,
    painter: actor.painter,
    drafted: 0,
    joined,
    client: actor.client,
    ...(readies ? { ready: false } : {}),
  })
  if (event.type === 'capture-new' || event.type === 'capture-new-private') {
    const left = leaveCaptures(runs, actor.sessionId, now)
    if (left === null) return runs
    const { painters, staggerMs, guards = 0, leadMs = CAPTURE_LEAD_MS } = event
    const { distribution = 'even', waitForReady = false, anchorInset } = event
    const opened: CaptureRun = {
      id: newId(),
      team: actor.team,
      opener: actor.painter.wplaceUserId,
      coordinator: actor.painter.wplaceUserId,
      host: actor.sessionId,
      painters,
      // The guards chosen: as painters join, up to half the lobby guard.
      guards,
      distribution,
      ...(waitForReady ? { waitForReady } : {}),
      members: [me(0)],
      wall: null,
      guardZones: [],
      startsAt: null,
      staggerMs,
      leadMs,
      // A tab that predates it sends none, and its lobby reaches the default depth.
      ...(anchorInset === undefined ? {} : { anchorInset }),
      ...(event.type === 'capture-new-private'
        ? { code: newCode(new Set(runs.map(({ code }) => code))) }
        : {}),
      cut: 0,
    }
    return [...left, opened]
  }
  if (event.type === 'capture-join' || event.type === 'capture-join-code') {
    // A private lobby is joined by its code; by its id, only from watching it.
    const target =
      event.type === 'capture-join-code'
        ? runs.find(({ code }) => code !== undefined && code === event.code)
        : runs.find(
            (run) =>
              run.id === event.run && (run.code === undefined || watches(run, actor.sessionId)),
          )
    if (target === undefined || memberOf(target, actor.sessionId)) return runs
    // A painter is one member: joining again from a new tab or socket in the same browser takes
    // back their place, leg and slot, also once the countdown has started. The painter id is the
    // client's word, so a place held from another browser is not theirs to take, nor to double.
    const everyone = captureEveryone(target)
    const place = placeOf(target, actor.painter.wplaceUserId)
    if (place !== -1 && everyone[place]?.client !== actor.client) return runs
    // Nobody new joins once the countdown starts, nor a lobby as full as the wire allows: clients
    // refuse a lobby with more members than that.
    if (place === -1 && (target.startsAt !== null || everyone.length >= MAX_CAPTURE_MEMBERS))
      return runs
    // A watcher stops watching here, so the target can be a new object from now on.
    const left = leaveCaptures(runs, actor.sessionId, now)
    if (left === null) return runs
    // A tab that can't hold the place (`holders`) watches, leaving it and its draft as they are.
    if (place !== -1 && !holders(target, connected).has(actor.sessionId)) {
      const { sessionId, painter, client } = actor
      const watched = left.map((run) =>
        run.id === target.id ? watchedBy(run, { sessionId, painter, client }) : run,
      )
      return watched.every(fits) ? watched : runs
    }
    if (place !== -1)
      return left.map((run) =>
        run.id === target.id ? reseated(run, place, actor.sessionId, readies) : run,
      )
    const joined = Math.max(0, ...everyone.map((member) => (member.joined ?? 0) + 1))
    const next = left.map((run) => (run.id === target.id ? joinedBy(run, me(joined)) : run))
    return next.every(fits) ? next : runs
  }
  if (event.type === 'capture-watch') {
    // Someone outside a private lobby joins it by its code before stepping back to watch.
    const target = runs.find(
      (run) => run.id === event.run && (run.code === undefined || inCapture(run, actor.sessionId)),
    )
    if (target === undefined || watches(target, actor.sessionId)) return runs
    const left = leaveCaptures(runs, actor.sessionId, now)
    if (left === null) return runs
    const { sessionId, painter, client } = actor
    const watched = left.map((run) =>
      run.id === target.id ? watchedBy(run, { sessionId, painter, client }) : run,
    )
    // The last painter can't step back to watch: the lobby would close.
    const after = watched.find(({ id }) => id === target.id)
    return after !== undefined && painted(after, connected) && watched.every(fits) ? watched : runs
  }
  const own = runs.find((run) => memberOf(run, actor.sessionId) || watches(run, actor.sessionId))
  if (own === undefined) return runs
  const admin = satisfiesScope(actor.scope, 'admin')
  const hosts = captureEveryone(own)[captureHostIndex(own)]?.sessionId === actor.sessionId
  const next =
    event.type === 'capture-take-host'
      ? // A watcher never hosts, so an administrator joins the lobby before taking it.
        admin && !hosts && memberOf(own, actor.sessionId)
        ? { ...own, host: actor.sessionId }
        : own
      : applyOwnEvent(own, event, actor.sessionId, admin || hosts, now, connected, runs)
  if (next === own) return runs
  return next === null
    ? runs.filter((run) => run !== own)
    : runs.map((run) => (run === own ? next : run))
}

/** The member's own lobby after an event, the same object when nothing changes, or null closed. */
const applyOwnEvent = (
  run: CaptureRun,
  event: OwnEvent,
  sessionId: string,
  hosting: boolean,
  now: number,
  connected: ReadonlyMap<string, CaptureSeatOwner>,
  /** The team's lobbies, so a new code is unlike every one of theirs. */
  team: readonly CaptureRun[],
): CaptureRun | null => {
  switch (event.type) {
    case 'capture-leave':
      return leaveCapture(run, sessionId, now)
    case 'capture-drafted': {
      // A place its session left, as one stepping back to watch does, is theirs no longer.
      const member = run.members.findIndex(
        (entry) => entry.sessionId === sessionId && entry.left !== true,
      )
      const current = run.members[member]
      // A report measured in another lobby, before the last re-cut, or from a seat a switch has
      // since moved them from, is about a leg this member no longer has; a coverage that doesn't
      // fit the wall says nothing about it.
      if (current === undefined || !reportsOn(run, event, current)) return run
      const { drafted } = event
      const covered = isCaptureCoverage(run, event.covered) ? event.covered : current.covered
      if (current.drafted === drafted && current.covered === covered) return run
      const members = run.members.slice()
      members[member] = { ...current, drafted, ...(covered === undefined ? {} : { covered }) }
      return { ...run, members }
    }
    case 'capture-ready': {
      // Anyone in the lobby, so a painter waiting for a lock-in can say their tab has the button.
      const everyone = captureEveryone(run)
      const place = everyone.findIndex(
        (entry) => entry.sessionId === sessionId && entry.left !== true,
      )
      const current = everyone[place]
      if (
        current === undefined ||
        !reportsOn(run, event, current) ||
        run.startsAt !== null ||
        current.ready === event.ready
      )
        return run
      const seat = { ...current, ready: event.ready }
      const spot = place - run.members.length
      return spot < 0
        ? { ...run, members: run.members.with(place, seat) }
        : { ...run, waiting: (run.waiting ?? []).with(spot, seat) }
    }
    case 'capture-close':
      return hosting ? null : run
    case 'capture-code':
      return hosting && run.code !== undefined
        ? { ...run, code: newCode(new Set(team.map(({ code }) => code))) }
        : run
    case 'capture-stop': {
      if (!hosting || run.startsAt === null || now > (captureEndsAt(run) ?? 0)) return run
      const { steps: _, ...stopped } = run
      return { ...stopped, startsAt: null }
    }
    // Acting on someone else, at any time; on themselves, members use Leave, watch and join.
    case 'capture-kick':
      return hosting && event.member !== sessionId ? leaveCapture(run, event.member, now) : run
    case 'capture-sideline': {
      const member = captureEveryone(run).find(
        (entry) => entry.sessionId === event.member && entry.left !== true,
      )
      if (!hosting || member === undefined || member.sessionId === sessionId) return run
      const left = leaveCapture(run, member.sessionId, now)
      if (left === run) return run
      const { sessionId: id, painter, client } = member
      // After a lock-in the place stays behind, so the move adds an entry clients must accept.
      const watched = watchedBy(left, { sessionId: id, painter, ...(client ? { client } : {}) })
      // Never the last painter, as for stepping back: the lobby would close.
      return painted(watched, connected) && fits(watched) ? watched : run
    }
    case 'capture-host':
      return hosting &&
        event.member !== sessionId &&
        event.member !== run.host &&
        memberOf(run, event.member)
        ? { ...run, host: event.member }
        : run
  }
  // Once the closing leg is painted, the host's unlock starts the lobby's next round.
  if (event.type === 'capture-unlock' && hosting && run.startsAt !== null)
    return now > (captureEndsAt(run) ?? 0) ? nextRound(run) : run
  // Everything else is the host's, and only until the countdown starts.
  if (!hosting || run.startsAt !== null) return run
  switch (event.type) {
    case 'capture-settings': {
      const { painters = run.painters, staggerMs = run.staggerMs } = event
      const { distribution = run.distribution, leadMs = captureLead(run) } = event
      const { anchorInset = captureAnchorInset(run) } = event
      const { waitForReady: _, ...rest } = run
      const waitForReady = event.waitForReady ?? run.waitForReady === true
      // At most half the lobby guards.
      const guards =
        event.guards === undefined ? run.guards : Math.min(event.guards, maxCaptureGuards(run))
      const next: CaptureRun = {
        ...rest,
        painters,
        guards,
        staggerMs,
        leadMs,
        distribution,
        ...(waitForReady ? { waitForReady } : {}),
        anchorInset,
      }
      // The locked wall was planned for the old size or depth: back to choosing.
      if (
        painters !== run.painters ||
        guards !== run.guards ||
        anchorInset !== captureAnchorInset(run)
      )
        return unlocked(next)
      // The same wall, cut into a different number of legs.
      if (distribution !== run.distribution) return recut(next)
      const same =
        staggerMs === run.staggerMs &&
        leadMs === captureLead(run) &&
        waitForReady === (run.waitForReady === true)
      return same ? run : next
    }
    case 'capture-move': {
      const order = moveCaptureMember(run, event.member, event.by)
      if (order === null) return run
      const rank = new Map(order.map((id, index) => [id, index]))
      // The coordinator is not in the order; withMembers pins them again.
      const members = run.members.toSorted(
        (a, b) => (rank.get(a.sessionId) ?? order.length) - (rank.get(b.sessionId) ?? order.length),
      )
      return withMembers(run, members)
    }
    case 'capture-order-latency':
      return byLatency(run, connected)
    case 'capture-closer': {
      // Any member with a place, guards and reserves too. They swap places with whoever holds the
      // closing leg, the closer or, once the closer has left, the member pinned there since; that
      // member takes their old role, guard zone or reserve place, and nobody else moves.
      const to = run.members.findIndex(({ sessionId }) => sessionId === event.member)
      const incoming = run.members[to]
      if (
        incoming === undefined ||
        incoming.left === true ||
        incoming.painter.wplaceUserId === run.coordinator
      )
        return run
      const from = captureLegCount(run) - 1
      const outgoing = run.members[from]
      const members = run.members.slice()
      if (outgoing !== undefined) {
        members[from] = incoming
        members[to] = outgoing
      }
      return withMembers({ ...run, coordinator: incoming.painter.wplaceUserId }, members)
    }
    case 'capture-lock': {
      const { guardZones, anchorInset = CAPTURE_ANCHOR_INSET, recess, gained, centre } = event
      const { recess: _, spur: __, gained: ___, centre: ____, ...seated } = seatedAll(run)
      // A spur locks with no `wall`, so tabs that predate it see the lobby still choosing.
      const locked = 'spur' in event ? { wall: null, spur: event.spur } : { wall: event.wall }
      const next = {
        ...seated,
        ...locked,
        guardZones,
        ...(recess === undefined ? {} : { recess }),
        ...(gained === undefined ? {} : { gained }),
        ...(centre === undefined ? {} : { centre }),
      }
      // Every guard the lobby has needs its zone, and a wall planned before the inset last changed
      // reaches the wrong depth. However few painters there are, the host may lock it in: what the
      // legs leave uncut waits for whoever drafts it.
      if (anchorInset !== captureAnchorInset(run) || guardZones.length !== captureGuardCount(next))
        return run
      // A tab that can't read the wall would hold a leg it never sees: those tabs watch instead,
      // and the host locks in again for who is left.
      const placed = recut(next)
      const able = holders(placed, connected)
      const unable = run.members.filter(({ sessionId }) => !able.has(sessionId))
      if (unable.length === 0) return placed
      // Never every painter: the lobby would close.
      const moved = watchedInstead(run, unable, now)
      return painted(moved, connected) && fits(moved) ? moved : run
    }
    case 'capture-unlock':
      return captureWall(run) === null ? run : unlocked(run)
    case 'capture-switch':
      return switched(run, event.member, event.waiting, sessionId)
    case 'capture-go-free':
      // It names the lobby and cut it was grouped for, so a start meant for another lobby, or for
      // one locked in since, starts nothing.
      return captureWall(run) === null && event.run === run.id && event.cut === run.cut
        ? startedFree(run, event.groups, now, connected)
        : run
    case 'capture-go':
      // Members report what they drafted, so this holds honest clients to the wall; a client that
      // lies about its draft can still start short.
      return captureReady(run) ? { ...run, startsAt: now + captureLead(run) } : run
  }
}

/**
 * A lobby with no wall locked in, counting down for whatever its painters drafted: each member
 * paints at the step of the group naming them, and one no group names after the last. Steps are
 * numbered without gaps. Tabs that would count down to the wrong slot move to watching instead of
 * starting, as `holders` keeps them out after: their drafts were in the groups, so the host
 * groups those left and starts again. Without `groups`, that is all it does. The same object when
 * that would leave nobody painting.
 */
const startedFree = (
  run: CaptureRun,
  groups: readonly (readonly string[])[] | undefined,
  now: number,
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): CaptureRun => {
  const able = new Map([...connected].filter(([, { steps }]) => steps === true))
  const old = run.members.filter(({ sessionId }) => !able.has(sessionId))
  const lobby = watchedInstead(run, old, now)
  if (!painted(lobby, able) || !fits(lobby)) return run
  if (old.length > 0 || groups === undefined) return lobby
  const group = new Map(groups.flatMap((ids, step) => ids.map((id) => [id, step] as const)))
  const raw = lobby.members.map(({ sessionId }) => group.get(sessionId) ?? groups.length)
  const rank = new Map([...new Set(raw)].toSorted((a, b) => a - b).map((step, at) => [step, at]))
  const steps = raw.map((step) => rank.get(step) ?? 0)
  return { ...lobby, steps, startsAt: now + captureLead(lobby) }
}

/** The lobby with `members` out of their places and watching it, as when stepping back to watch. */
const watchedInstead = (
  run: CaptureRun,
  members: readonly CaptureMember[],
  now: number,
): CaptureRun =>
  members.reduce((next, { sessionId, painter, client }) => {
    const left = leaveCapture(next, sessionId, now)
    return watchedBy(left, { sessionId, painter, ...(client ? { client } : {}) })
  }, run)

/**
 * Whether a draft or Ready report is about where `member` sits now: sent in this lobby, on its
 * current cut and, from a tab that names it, from their current seat.
 */
const reportsOn = (
  run: CaptureRun,
  report: { readonly run: string; readonly cut: number; readonly seat?: number },
  member: CaptureMember,
): boolean =>
  report.run === run.id &&
  report.cut === run.cut &&
  (report.seat === undefined || report.seat === (member.seat ?? 0))

/** A member seated anew, so reports from where they sat before no longer count. */
const seatedAgain = (member: CaptureMember): CaptureMember => ({
  ...member,
  seat: (member.seat ?? 0) + 1,
})

/** Whether a session paints in a lobby, rather than having left it once it finished. */
const memberOf = (run: CaptureRun, sessionId: string): boolean =>
  captureEveryone(run).some((entry) => entry.sessionId === sessionId && entry.left !== true)

/** Whether a session watches a lobby. */
const watches = (run: CaptureRun, sessionId: string): boolean =>
  captureWatching(run).some((entry) => entry.sessionId === sessionId)

/**
 * Whether a lobby still has a painter: someone in a place they haven't left, or waiting for one,
 * whose session is connected. A lobby without one closes (`connectedCaptures`), so stepping back
 * to watch and moving someone to watching are refused where they would leave it without one.
 */
const painted = (run: CaptureRun, connected: ReadonlyMap<string, unknown>): boolean =>
  captureEveryone(run).some(({ sessionId, left }) => left !== true && connected.has(sessionId))

/** Whether a lobby holds no more entries than the wire allows: clients refuse one with more. */
const fits = (run: CaptureRun): boolean =>
  captureEveryone(run).length + captureWatching(run).length <= MAX_CAPTURE_MEMBERS

/** The lobby with `watching` as its watchers, the key dropped when none. */
const withWatching = (
  { watching: _, ...run }: CaptureRun,
  watching: readonly CaptureWatcher[],
): CaptureRun => (watching.length === 0 ? run : { ...run, watching })

/** The lobby with one more watcher, after everyone already watching. */
const watchedBy = (run: CaptureRun, watcher: CaptureWatcher): CaptureRun =>
  withWatching(run, [...captureWatching(run), watcher])

/**
 * Where a painter is in a lobby, as an index in `captureEveryone`, or -1: a place they have not
 * left, a spot among those waiting, or before the countdown a place they left empty after the
 * lock-in, which is still theirs to take back.
 */
const placeOf = (run: CaptureRun, painter: WplaceUserId): number =>
  captureEveryone(run).findIndex(
    (entry) =>
      entry.painter.wplaceUserId === painter && (entry.left !== true || run.startsAt === null),
  )

/**
 * The lobby with the member at `place` in `captureEveryone` on a new session of theirs, in it
 * again if they had left the place, and hosting if the old session did.
 *
 * Whether Wait for Ready waits for the place is the new session's own `readies`, never the old
 * one's, with Ready released: tabs of one browser can run different versions. Before the
 * countdown, what the old session drafted was that tab's too, so the new one starts with nothing
 * drafted and reports its own. Once the countdown starts, the place keeps its draft, leg and slot,
 * and the next round's Wait for Ready still goes by the tab now holding it.
 */
const reseated = (
  run: CaptureRun,
  place: number,
  sessionId: string,
  readies: boolean,
): CaptureRun => {
  const member = captureEveryone(run)[place]
  if (member === undefined) return run
  const { left: _, ready: __, ...back } = run.startsAt === null ? undrafted(member) : member
  const seat = seatedAgain({ ...back, sessionId, ...(readies ? { ready: false } : {}) })
  const host = run.host === member.sessionId ? { host: sessionId } : {}
  const spot = place - run.members.length
  return spot < 0
    ? { ...run, members: run.members.with(place, seat), ...host }
    : { ...run, waiting: (run.waiting ?? []).with(spot, seat), ...host }
}

/** The lobby with `waiting` as those waiting for the next lock-in, the key dropped when none. */
const withWaiting = (
  { waiting: _, ...run }: CaptureRun,
  waiting: readonly CaptureMember[],
): CaptureRun => (waiting.length === 0 ? run : { ...run, waiting })

/**
 * The lobby with everyone in it given a place, as Lock in gives them out: places left empty go,
 * and those waiting take places after `members`, the lobby's own by default.
 */
const seatedAll = (
  { waiting = [], ...run }: CaptureRun,
  members: readonly CaptureMember[] = run.members,
): CaptureRun => ({
  ...run,
  members: [...members.filter(({ left }) => left !== true), ...waiting.map(seatedAgain)],
})

/**
 * The lobby with a new member. Before a lock-in they take their part when it is cut; after one,
 * they wait without a leg until the next, and nobody else's leg, role or draft changes.
 */
const joinedBy = (run: CaptureRun, member: CaptureMember): CaptureRun =>
  captureWall(run) === null
    ? withMembers(run, [...run.members, member])
    : withWaiting(run, [...(run.waiting ?? []), member])

/**
 * The lobby without the members `gone` picks, before its countdown. Before a lock-in they leave
 * the order. After one, nobody else's leg, role or order changes: a member waiting for the next
 * lock-in goes, and one the lock-in gave a place leaves it empty, which holds the countdown until
 * the host locks in again.
 */
const withoutMembers = (run: CaptureRun, gone: (member: CaptureMember) => boolean): CaptureRun => {
  if (captureWall(run) === null)
    return withMembers(
      run,
      run.members.filter((member) => !gone(member)),
    )
  const members = run.members.map((member) =>
    gone(member) ? { ...undrafted(member), left: true as const } : member,
  )
  const waiting = (run.waiting ?? []).filter((member) => !gone(member))
  // With every place empty the lock-in holds nobody: back to choosing, with those waiting seated,
  // so a host is someone every client version sees in the lobby.
  if (members.every(({ left }) => left === true))
    return unlocked(withWaiting({ ...run, members }, waiting))
  return hosted(withWaiting({ ...run, members }, waiting))
}

/**
 * The lobby with painter `waiting`, who waits for the next lock-in, in the place held by `member`
 * or left empty by them: the same leg or guard zone, turn and, if the place has it, the closing
 * leg. Like a takeover, they start with nothing drafted and not Ready. The painter who held the
 * place takes their spot among those waiting, so switching back undoes it; an empty place's
 * painter has gone. Nobody else's leg, draft, Ready or order changes, and the cut stays, so their
 * reports still count. Nobody switches out of a place they hold themselves, as nobody acts on
 * their own row. The same object without a locked wall, or without both painters.
 */
const switched = (run: CaptureRun, member: string, waiting: string, by: string): CaptureRun => {
  const seat = run.members.findIndex(({ sessionId }) => sessionId === member)
  const spot = (run.waiting ?? []).findIndex(({ sessionId }) => sessionId === waiting)
  const outgoing = run.members[seat]
  const incoming = run.waiting?.[spot]
  if (
    captureWall(run) === null ||
    outgoing === undefined ||
    incoming === undefined ||
    (outgoing.sessionId === by && outgoing.left !== true)
  )
    return run
  const members = run.members.with(seat, seatedAgain(undrafted(incoming)))
  const rest =
    outgoing.left === true
      ? (run.waiting ?? []).toSpliced(spot, 1)
      : (run.waiting ?? []).with(spot, seatedAgain(undrafted(outgoing)))
  // The closing leg belongs to its place. A closer waiting since they left before the lock-in
  // would otherwise close from the place they take, so it passes to whoever holds it now.
  const closes = [outgoing, incoming].some(
    ({ painter }) => painter.wplaceUserId === run.coordinator,
  )
  const coordinator = closes
    ? (members[captureLegCount(run) - 1]?.painter.wplaceUserId ?? run.coordinator)
    : run.coordinator
  return withWaiting({ ...run, coordinator, members }, rest)
}

/**
 * A member with nothing drafted and not Ready, as on a new leg. A tab with a Ready button stays
 * one: `ready` goes back to false rather than away.
 */
const undrafted = ({ covered: _, ...member }: CaptureMember): CaptureMember => ({
  ...member,
  drafted: 0,
  ...(member.ready === undefined ? {} : { ready: false }),
})

/**
 * The lobby with its legs re-cut: the coordinator pinned to the closing leg again, nobody has
 * drafted their new leg or is Ready for it, and older reports are stale.
 */
const recut = (run: CaptureRun): CaptureRun => {
  const pinned = pinCoordinator(run)
  return { ...pinned, members: pinned.members.map(undrafted), cut: run.cut + 1 }
}

/**
 * A finished lobby back to choosing its next wall: the same settings and members, without those
 * who left after the last one, nothing drafted and no countdown.
 */
const nextRound = (run: CaptureRun): CaptureRun => unlocked({ ...run, startsAt: null })

/** The lobby back to choosing: no wall, places left empty gone, and nobody waiting. */
const unlocked = (run: CaptureRun): CaptureRun => {
  const { recess: _, spur: __, steps: ___, gained: ____, centre: _____, ...rest } = seatedAll(run)
  return recut(hosted({ ...rest, wall: null, guardZones: [] }))
}

/**
 * The lobby without a session, as when it leaves or its socket closes; see `withoutMembers`. Once
 * the countdown starts, every member with a place keeps it, so everyone keeps the leg, slot and
 * guard role it started with: nobody leaves until the closing leg is painted, and then a member
 * who leaves is only marked. A member waiting for a lock-in has no slot and leaves at any time, as
 * does a watcher.
 */
export const leaveCapture = (run: CaptureRun, sessionId: string, now: number): CaptureRun => {
  if (watches(run, sessionId))
    return withWatching(
      run,
      captureWatching(run).filter((entry) => entry.sessionId !== sessionId),
    )
  if (!memberOf(run, sessionId)) return run
  const leaving = (entry: CaptureMember) => entry.sessionId === sessionId && entry.left !== true
  if (run.startsAt === null) return withoutMembers(run, leaving)
  if (!run.members.some(leaving))
    return hosted(
      withWaiting(
        run,
        (run.waiting ?? []).filter((entry) => !leaving(entry)),
      ),
    )
  if (now <= (captureEndsAt(run) ?? 0)) return run
  const members = run.members.map((entry) =>
    leaving(entry) ? { ...entry, left: true as const } : entry,
  )
  return hosted({ ...run, members })
}

/**
 * The lobbies with a session gone from whichever it was in, or null when it may not leave: its
 * countdown is running. Opening and joining start here, so a session is in one lobby at most.
 */
export const leaveCaptures = (
  runs: readonly CaptureRun[],
  sessionId: string,
  now: number,
): readonly CaptureRun[] | null => {
  const own = runs.find((run) => memberOf(run, sessionId) || watches(run, sessionId))
  if (own === undefined) return runs
  const left = leaveCapture(own, sessionId, now)
  return left === own ? null : runs.map((run) => (run === own ? left : run))
}

/**
 * The lobbies with each place whose session is gone handed to a connected session of the same
 * painter, from the same browser, that is in no lobby: a painter whose socket reconnected, or whose
 * old socket only closed after they did, keeps their leg and slot. A place whose session can't
 * hold it (`holders`) counts as gone, and passes only to a session that can. A watcher's spot
 * passes the same way, once no place wants that session. The same array when nobody comes back.
 * `connected` holds each connected session's owner.
 */
export const reseatCaptures = (
  runs: readonly CaptureRun[],
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): readonly CaptureRun[] => {
  const seated = new Set(
    runs.flatMap((run) => [
      ...captureEveryone(run)
        .filter(({ left }) => left !== true)
        .map(({ sessionId }) => sessionId),
      ...captureWatching(run).map(({ sessionId }) => sessionId),
    ]),
  )
  const owner = (painter: WplaceUserId, client: string | undefined) => `${painter}:${client}`
  // Per painter and browser, the connected sessions in no lobby yet, oldest first.
  const spare = new Map<string, string[]>()
  for (const [sessionId, { painter, client }] of connected) {
    const key = owner(painter, client)
    if (!seated.has(sessionId)) spare.set(key, [...(spare.get(key) ?? []), sessionId])
  }
  if (spare.size === 0) return runs
  let changed = false
  /**
   * The latest session from the same browser among `able` to hand a spot to, if its session isn't
   * among them.
   */
  const handTo = (
    { sessionId, painter, client }: CaptureWatcher,
    able: ReadonlyMap<string, CaptureSeatOwner>,
  ): string | undefined => {
    const sessions = spare.get(owner(painter.wplaceUserId, client)) ?? []
    const session = sessions.findLast((spareId) => able.has(spareId))
    if (client === undefined || able.has(sessionId) || session === undefined) return undefined
    sessions.splice(sessions.indexOf(session), 1)
    changed = true
    return session
  }
  const placed = runs.map((before) => {
    const able = holders(before, connected)
    return captureEveryone(before).reduce((run, member, place) => {
      const session = member.left === true ? undefined : handTo(member, able)
      return session === undefined
        ? run
        : reseated(run, place, session, connected.get(session)?.readies === true)
    }, before)
  })
  const back = placed.map((run) => {
    const watching = captureWatching(run)
    const handed = watching.map((watcher) => {
      const session = handTo(watcher, connected)
      return session === undefined ? watcher : { ...watcher, sessionId: session }
    })
    return handed.every((watcher, index) => watcher === watching[index])
      ? run
      : withWatching(run, handed)
  })
  return changed ? back : runs
}

/**
 * The lobbies that still have a connected member, a lobby nobody is in closing, each hosted by a
 * connected member, after `reseatCaptures` gives returning painters their places back. A gathering
 * lobby also lets members whose sessions are gone go, as `withoutMembers` does: one who
 * disconnected during a countdown kept their place until it ended, and must not carry into the next
 * round. A started lobby keeps them, so its host passes to the longest-standing connected member.
 * Watchers never keep a lobby open, and one whose session is gone goes at any time.
 *
 * Every change to a team's lobbies ends here, so this is also where a lobby with a spur locked in
 * keeps tabs that predate spurs out of its places: such a session counts as gone (`holders`), and
 * once out of its place or spot it watches instead. A spur none of its connected painters can hold
 * goes back to choosing, so the lobby keeps them.
 */
export const connectedCaptures = (
  runs: readonly CaptureRun[],
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): readonly CaptureRun[] => {
  const back = reseatCaptures(runs, connected)
  let changed = back !== runs
  const kept = back.flatMap((placed, index) => {
    if (!painted(placed, connected)) {
      changed = true
      return []
    }
    const run =
      placed.startsAt === null && !painted(placed, holders(placed, connected))
        ? unlocked(placed)
        : placed
    const able = holders(run, connected)
    const gone = ({ sessionId, left }: CaptureMember) => left !== true && !able.has(sessionId)
    const painting =
      run.startsAt !== null || !captureEveryone(run).some(gone) ? run : withoutMembers(run, gone)
    // Those connected that lost their place or spot to `holders`, from before the reseat.
    const out = captureEveryone(runs[index] ?? run).filter(
      (member) =>
        gone(member) && connected.has(member.sessionId) && !memberOf(painting, member.sessionId),
    )
    const moved = out.reduce((lobby, { sessionId, painter, client }) => {
      const watched = watchedBy(lobby, { sessionId, painter, ...(client ? { client } : {}) })
      return fits(watched) ? watched : lobby
    }, painting)
    const watching = captureWatching(moved)
    const watched = watching.filter(({ sessionId }) => connected.has(sessionId))
    const trimmed = watched.length === watching.length ? moved : withWatching(moved, watched)
    const next = hosted(trimmed, ({ sessionId }) => able.has(sessionId))
    if (next !== placed) changed = true
    return [next]
  })
  return changed ? kept : runs
}

/**
 * The lobby with its members in a new order, the coordinator pinned, as a lobby still choosing or
 * the host sets it. Members' legs come from their places and the lobby's size, so any change to
 * either re-cuts the wall and nobody has drafted their new leg until they report it. A locked wall
 * is cut again for everyone in the lobby, as Lock in cuts it: empty places go, and members waiting
 * for a lock-in take a part.
 */
const withMembers = (run: CaptureRun, members: readonly CaptureMember[]): CaptureRun => {
  const next = hosted(pinCoordinator(seatedAll(run, members)))
  const same =
    run.waiting === undefined &&
    next.members.length === run.members.length &&
    next.members.every((member, index) => member.sessionId === run.members[index]?.sessionId)
  if (same) return next
  // The locked guard zones were planned for as many guards as the lobby had: back to choosing.
  if (captureWall(run) !== null && captureGuardCount(next) !== captureGuardCount(run))
    return unlocked(next)
  return recut(next)
}

/**
 * The lobby with the painters who have a leg ordered by their session's latest round trip to
 * Wplace, slowest first and those with none last, ties as they stood. A re-order first does
 * everything a move does: those waiting take places, empty places go, and the wall is re-cut, or
 * unlocked when its guards no longer fit. Only then are that lobby's leg holders sorted, so the
 * painters sorted are the ones who end up with a leg, and pressing again changes nothing. The
 * closer keeps the closing leg, and guards and reserves keep their places. Every place records the
 * round trip it was ordered by. The same object when nothing changes.
 */
const byLatency = (
  run: CaptureRun,
  connected: ReadonlyMap<string, CaptureSeatOwner>,
): CaptureRun => {
  const rtt = ({ sessionId }: CaptureMember) => connected.get(sessionId)?.wplaceRttMs
  const settles = run.waiting !== undefined || run.members.some(({ left }) => left === true)
  const settled = settles ? withMembers(run, run.members) : run
  const closer = captureCoordinatorIndex(settled)
  const legs = captureLegCount(settled)
  const places = settled.members.flatMap((_, index) =>
    index < legs && index !== closer ? [index] : [],
  )
  // Every round trip is at least 0, so a painter with none sorts after all of them.
  const sorted = places
    .flatMap((index) => settled.members[index] ?? [])
    .toSorted((a, b) => (rtt(b) ?? -1) - (rtt(a) ?? -1))
  const members = settled.members.map((member, index): CaptureMember => {
    const { wplaceRttMs: _, ...place } = sorted[places.indexOf(index)] ?? member
    const ms = rtt(place)
    return ms === undefined ? place : { ...place, wplaceRttMs: ms }
  })
  const moved = members.some(
    (member, index) => member.sessionId !== settled.members[index]?.sessionId,
  )
  // Settling re-cut the lobby already, so nothing is drafted to keep and its new order needs no
  // second re-cut: legs, roles and the closer's place all stand, as only leg holders move.
  if (moved) return settled === run ? recut({ ...run, members }) : { ...settled, members }
  const recorded = members.every(
    (member, index) => member.wplaceRttMs === settled.members[index]?.wplaceRttMs,
  )
  return recorded ? settled : { ...settled, members }
}

/**
 * The lobby with its host recorded: the one `captureHostIndex` finds among `eligible` members, so
 * a departed host's place passes on, and a lobby stored by backend 1.6.0 records its opener. The
 * same object when nothing changes, or when nobody eligible is left to host.
 */
const hosted = (run: CaptureRun, eligible?: (member: CaptureMember) => boolean): CaptureRun => {
  const host = captureEveryone(run)[captureHostIndex(run, eligible)]?.sessionId
  return host === undefined || host === run.host ? run : { ...run, host }
}

/**
 * The lobby with its coordinator, if they are a member, moved to the last leg's place, so they
 * always paint in the final step and close the wall. Everyone else keeps their order; a
 * coordinator who would be a guard or a reserve paints instead, and the member they displace
 * takes their role. One waiting for a lock-in has no place to move until it seats them.
 */
const pinCoordinator = (run: CaptureRun): CaptureRun => {
  const at = captureCoordinatorIndex(run)
  const last = captureLegCount(run) - 1
  const coordinator = run.members[at]
  if (coordinator === undefined || at === last) return run
  const others = run.members.filter((_, index) => index !== at)
  return { ...run, members: [...others.slice(0, last), coordinator, ...others.slice(last)] }
}

/**
 * The lobbies as session `sessionId` receives them: without the browser each place or watcher
 * belongs to, private lobbies only if it is in them (none without a session), and for a tab that
 * doesn't read wide lobbies, only the narrow ones.
 */
export const sentCaptures = (
  runs: readonly CaptureRun[],
  wide = true,
  sessionId?: string,
): readonly CaptureRun[] => {
  const sent = <T extends CaptureWatcher>(entries: readonly T[]) =>
    entries.map(({ client: _, ...entry }) => entry)
  return runs
    .filter(
      (run) => run.code === undefined || (sessionId !== undefined && inCapture(run, sessionId)),
    )
    .filter((run) => wide || narrow(run))
    .map(({ waiting, watching, ...run }) => ({
      ...run,
      members: sent(run.members),
      ...(waiting === undefined ? {} : { waiting: sent(waiting) }),
      ...(watching === undefined ? {} : { watching: sent(watching) }),
    }))
}

/**
 * Each session in a lobby, painting, waiting or watching, by the lobby's id: a `lookupOnly`
 * session's viewport and draft reach only the others in it.
 */
export const captureSessions = (runs: readonly CaptureRun[]): Map<string, string> =>
  new Map(
    runs.flatMap((run) =>
      [...captureEveryone(run), ...captureWatching(run)]
        .filter((entry) => inCapture(run, entry.sessionId))
        .map((entry) => [entry.sessionId, run.id] as const),
    ),
  )

/**
 * Each session in a private lobby, by the lobby's id: their viewports and drafts reach only the
 * others in it.
 */
export const privateCaptureSessions = (runs: readonly CaptureRun[]): Map<string, string> =>
  captureSessions(runs.filter((run) => run.code !== undefined))

/** The lobbies that started their countdown between `before` and `after`. */
export const newlyStarted = (
  before: readonly CaptureRun[],
  after: readonly CaptureRun[],
): readonly CaptureRun[] =>
  after.filter(
    (run) => run.startsAt !== null && before.find(({ id }) => id === run.id)?.startsAt === null,
  )

/**
 * The log line for a lobby starting its countdown: its members in paint order with their step.
 * Guards paint at the first step; reserves have none.
 */
export const captureStartLog = (run: CaptureRun): object => ({
  event: 'capture-countdown',
  lobby: run.id,
  team: run.team,
  startsAt: run.startsAt,
  staggerMs: run.staggerMs,
  members: run.members.map(({ painter }, index) => ({
    name: painter.displayName,
    userId: painter.wplaceUserId,
    role: isCaptureGuard(run, index)
      ? 'guard'
      : isCaptureReserve(run, index)
        ? 'reserve'
        : 'painter',
    step: isCaptureReserve(run, index) ? null : captureStep(run, index),
  })),
})
