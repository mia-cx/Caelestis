import {
  CAPTURE_LEAD_MS,
  type CaptureClientEvent,
  type CaptureRun,
  type CaptureSettings,
  captureAnchorInset,
  captureCoordinatorIndex,
  captureEndsAt,
  captureEveryone,
  captureGuardCount,
  captureHostIndex,
  captureLines,
  captureReady,
  captureSlot,
  captureVacant,
  captureWatching,
  decodeCaptureRun,
  isCaptureGuard,
  isCaptureReserve,
  MAX_CAPTURE_MEMBERS,
  packBits,
  type Scope,
} from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import {
  applyCaptureEvent,
  type CaptureActor,
  type CaptureSeatOwner,
  connectedCaptures,
  leaveCaptures,
  reseatCaptures,
  sentCaptures,
} from '../src/presence/capture.js'
import * as released from './support/released-capture-run.js'
import * as latest from './support/released-capture-run-1.8.5.js'

type Event = Exclude<
  CaptureClientEvent,
  {
    readonly type: 'clock' | 'capture-timing' | 'latency-report' | 'capture-rtt'
  }
>

const COORDINATOR = 1
const SETTINGS = { painters: 3, staggerMs: 500 }

const actor = (id: number, scope: Scope = 'report') => ({
  sessionId: `s${id}`,
  painter: { wplaceUserId: id, displayName: `Painter ${id}` },
  scope,
  team: 2 as const,
  client: `browser${id}`,
})

/** The same painter as `actor(id)` on another socket of the same browser: a tab, or a reconnect. */
const again = (id: number) => ({ ...actor(id), sessionId: `s${id}b` })

/** Someone claiming `actor(id)`'s painter id from another browser. */
const impostor = (id: number) => ({ ...again(id), client: 'elsewhere' })

/** A connected session's owner, its tab reading a spur and steps as current tabs do. */
const owner = (id: number, client = `browser${id}`, readies = false): CaptureSeatOwner => ({
  painter: id,
  client,
  readies,
  spurs: true,
  steps: true,
  wide: true,
})

/** `actor(id)` from a tab that said, with its team, that it has a Ready button. */
const current = (id: number) => ({ ...actor(id), readies: true })

/** The sessions the room has open, `actor(id)`'s for each id, and `extra` ones. */
const online = (
  ids: readonly number[],
  ...extra: (readonly [string, ReturnType<typeof owner>])[]
) => new Map([...ids.map((id) => [`s${id}`, owner(id)] as const), ...extra])

/** Every session in `runs`, and `by`'s, connected: as the room has them unless a case says not. */
const allOnline = (runs: readonly CaptureRun[], by: CaptureActor) =>
  new Map(
    [...runs.flatMap((run) => [...captureEveryone(run), ...captureWatching(run)]), by].map(
      ({ sessionId, painter }) => [sessionId, owner(painter.wplaceUserId)] as const,
    ),
  )

let ids = 0
const apply = (
  runs: readonly CaptureRun[],
  event: Event,
  by: CaptureActor = actor(COORDINATOR),
  now = 0,
  connected: ReadonlyMap<string, CaptureSeatOwner> = allOnline(runs, by),
) => applyCaptureEvent(runs, event, by, now, () => `run${++ids}`, connected)

/** One lobby the coordinator opened, joined by `joiners` in that order, then given its guards. */
const opened = (
  joiners: readonly number[],
  { guards = 0, ...settings }: Partial<CaptureSettings> = {},
): readonly CaptureRun[] => {
  let runs = apply([], { type: 'capture-new', ...SETTINGS, ...settings })
  const id = runs[0]?.id ?? ''
  for (const joiner of joiners) runs = apply(runs, { type: 'capture-join', run: id }, actor(joiner))
  return guards === 0 ? runs : apply(runs, { type: 'capture-settings', guards })
}

const only = (runs: readonly CaptureRun[]): CaptureRun => {
  const [run] = runs
  if (run === undefined || runs.length !== 1) throw new Error('Expected one lobby')
  return run
}
const order = (runs: readonly CaptureRun[]) =>
  only(runs).members.map(({ painter }) => painter.wplaceUserId)
const waiting = (runs: readonly CaptureRun[]) =>
  (only(runs).waiting ?? []).map(({ painter }) => painter.wplaceUserId)
const host = (runs: readonly CaptureRun[]) =>
  captureEveryone(only(runs))[captureHostIndex(only(runs))]?.painter.wplaceUserId
const drafted = (runs: readonly CaptureRun[]) => only(runs).members.map((member) => member.drafted)
const legs = (runs: readonly CaptureRun[]) =>
  captureLines(only(runs)).map((line) => line.length / 2)

/** A straight wall of `pixels`, from anchor A to anchor B. */
const wall = (pixels: number) => Array.from({ length: pixels }, (_, x) => [x, 0]).flat()
const lock = (
  pixels: number,
  guardZones: number[][] = [],
  planned: Pick<
    Extract<Event, { type: 'capture-lock' }>,
    'anchorInset' | 'recess' | 'gained' | 'centre'
  > = {},
): Event => ({ type: 'capture-lock', wall: wall(pixels), guardZones, ...planned })

/** Every member reports their whole leg drafted. */
const draftAll = (runs: readonly CaptureRun[]) => {
  const run = only(runs)
  const lines = captureLines(run)
  return run.members.reduce(
    (held, { painter }, index) =>
      apply(
        held,
        {
          type: 'capture-drafted',
          run: run.id,
          drafted: (lines[index]?.length ?? 0) / 2,
          cut: run.cut,
        },
        actor(painter.wplaceUserId),
      ),
    runs,
  )
}

describe('lobbies', () => {
  it('keeps several per team, opening one joins its opener, and a session sits in one', () => {
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, actor(3))
    expect(runs.map((run) => run.members.map(({ sessionId }) => sessionId))).toEqual([
      ['s2', 's1'],
      ['s3'],
    ])
    // Joining the second lobby leaves the first.
    runs = apply(runs, { type: 'capture-join', run: runs[1]?.id ?? '' }, actor(2))
    expect(runs.map((run) => run.members.length)).toEqual([1, 2])
  })

  it('takes any number of members, whatever the Painters setting', () => {
    const joiners = Array.from({ length: 40 }, (_, index) => index + 2)
    const runs = opened(joiners, { painters: 1 })
    expect(only(runs).members).toHaveLength(41)
  })

  it('keeps its connected members, and closes once none is connected', () => {
    const runs = opened([2])
    expect(connectedCaptures(runs, online([1, 2]))).toBe(runs)
    expect(order(connectedCaptures(runs, online([2])))).toEqual([2])
    expect(connectedCaptures(runs, online([9]))).toEqual([])
  })
})

describe('a painter on a new socket', () => {
  const sessions = (runs: readonly CaptureRun[]) =>
    only(runs).members.map(({ sessionId }) => sessionId)

  it('takes back their place on joining again, so they are never in a lobby twice', () => {
    let runs = apply(opened([2, 3]), lock(60))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, again(2))
    expect(order(runs)).toEqual([2, 3, 1])
    expect(sessions(runs)).toEqual(['s2b', 's3', 's1'])
    // The same leg: nothing re-cut.
    expect(only(runs).wall).not.toBeNull()
  })

  it('keeps their leg and slot through a reconnect during the countdown, into the next round', () => {
    const started = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    // Painter 2's socket dropped and came back; the old one is gone.
    const room = online([1, 3], ['s2b', owner(2)])
    const back = connectedCaptures(started, room)
    expect(sessions(back)).toEqual(['s2b', 's3', 's1'])
    expect(captureLines(only(back))).toEqual(captureLines(only(started)))
    const end = (only(back).startsAt ?? 0) + 60_000
    const next = connectedCaptures(
      apply(back, { type: 'capture-unlock' }, actor(COORDINATOR), end),
      room,
    )
    expect(order(next)).toEqual([2, 3, 1])
  })

  it('keeps their place when the old socket only closes after the countdown, once back', () => {
    const started = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    const end = (only(started).startsAt ?? 0) + 60_000
    // The new socket is up while the old one still counts as open, so nothing moves yet.
    expect(connectedCaptures(started, online([1, 2, 3], ['s2b', owner(2)]))).toBe(started)
    // Then the old one closes: the coordinator hands its place over before it leaves.
    const room = online([1, 3], ['s2b', owner(2)])
    const closed = leaveCaptures(reseatCaptures(started, room), 's2', end) ?? []
    const next = connectedCaptures(
      apply(closed, { type: 'capture-unlock' }, actor(COORDINATOR), end),
      room,
    )
    expect(order(next)).toEqual([2, 3, 1])
    expect(sessions(next)).toEqual(['s2b', 's3', 's1'])
  })

  it('takes over the host’s place along with hosting', () => {
    const runs = connectedCaptures(opened([2]), online([2], ['s1b', owner(1)]))
    expect(only(runs).host).toBe('s1b')
  })

  it('leaves a place alone while its own session is still connected, until they join', () => {
    const runs = opened([2])
    expect(connectedCaptures(runs, online([1, 2], ['s2b', owner(2)]))).toBe(runs)
  })

  it('never hands a place to another browser claiming the same painter', () => {
    const runs = apply(opened([2, 3]), lock(60))
    // Joining: neither the place nor a second one.
    expect(apply(runs, { type: 'capture-join', run: only(runs).id }, impostor(1))).toBe(runs)
    // Reconnecting: the host's place stays theirs, and passes on as usual once they are gone.
    const away = connectedCaptures(runs, online([2, 3], ['s1b', owner(1, 'elsewhere')]))
    expect(sessions(away)).not.toContain('s1b')
  })

  it('never sends the browser a place belongs to', () => {
    const runs = apply(opened([2]), lock(60))
    const waited = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(3))
    expect(waiting(waited)).toEqual([3])
    expect(JSON.stringify(sentCaptures(waited))).not.toContain('browser')
  })
})

describe('the host', () => {
  const painters = (by: ReturnType<typeof actor>, runs: readonly CaptureRun[]) =>
    only(apply(runs, { type: 'capture-settings', painters: 7 }, by)).painters

  it('is the painter who opened the lobby, and only they run it', () => {
    // Painter 1 holds a report token, like everyone else.
    const runs = opened([2])
    expect(only(runs)).toMatchObject({ host: 's1', opener: 1, coordinator: 1 })
    expect(painters(actor(1), runs)).toBe(7)
    expect(painters(actor(2), runs)).toBe(3)
    expect(apply(runs, { type: 'capture-close' }, actor(2))).toBe(runs)
    expect(apply(runs, { type: 'capture-close' }, actor(1))).toEqual([])
  })

  it('passes to the longest-standing member when the host leaves', () => {
    // Painter 3 joins after 2, but is moved ahead of them in the paint order.
    let runs = apply(opened([2, 3]), { type: 'capture-move', member: 's3', by: -1 })
    expect(order(runs)).toEqual([3, 2, 1])
    runs = leaveCaptures(runs, 's1', 0) ?? []
    expect(only(runs).host).toBe('s2')
    expect(painters(actor(2), runs)).toBe(7)
    expect(painters(actor(3), runs)).toBe(3)
    // The closing leg stays a separate role: painter 1 had it, and nobody was given it.
    expect(only(runs).coordinator).toBe(1)
  })

  it('stays separate from the closing leg', () => {
    const runs = apply(opened([2]), { type: 'capture-closer', member: 's2' })
    expect(only(runs)).toMatchObject({ host: 's1', coordinator: 2 })
    expect(painters(actor(2), runs)).toBe(3)
  })

  it('passes on when the host disconnects, gathering or started', () => {
    const gathering = connectedCaptures(opened([2, 3]), online([2, 3]))
    expect(only(gathering).host).toBe('s2')
    // A started lobby keeps a disconnected member's place, but not as host.
    const started = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    const kept = connectedCaptures(started, online([2, 3]))
    expect(order(kept)).toEqual(order(started))
    expect(only(kept).host).toBe('s2')
    const after = (only(kept).startsAt ?? 0) + 60_000
    expect(only(apply(kept, { type: 'capture-unlock' }, actor(2), after)).startsAt).toBeNull()
  })

  it('passes on when the host leaves a finished lobby', () => {
    const started = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    const after = (only(started).startsAt ?? 0) + 60_000
    const runs = leaveCaptures(started, 's1', after) ?? []
    expect(only(runs).members.find(({ sessionId }) => sessionId === 's1')?.left).toBe(true)
    expect(only(runs).host).toBe('s2')
    expect(only(apply(runs, { type: 'capture-unlock' }, actor(2), after)).startsAt).toBeNull()
  })

  it('shares the running with an administrator in the lobby', () => {
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(9, 'admin'))
    expect(painters(actor(9, 'admin'), runs)).toBe(7)
    expect(only(runs).host).toBe('s1')
  })

  it('treats an event-runner token like any other painter', () => {
    const runner = actor(5, 'event_runner')
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, runner)
    expect(painters(runner, runs)).toBe(3)
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, runner)
    expect(runs.map((run) => run.host)).toEqual(['s1', 's5'])
  })

  it('falls back to the opener, then the first member, on a lobby stored by backend 1.6.0', () => {
    const strip = ({ host: _, ...run }: CaptureRun): CaptureRun => ({
      ...run,
      members: run.members.map(({ joined: _, ...member }) => member),
    })
    // Painter 1 opened it and sits last, on the closing leg.
    const stored = [strip(only(opened([2, 3])))]
    expect(order(stored)).toEqual([2, 3, 1])
    expect(host(stored)).toBe(1)
    expect(painters(actor(1), stored)).toBe(7)
    expect(painters(actor(2), stored)).toBe(3)
    // Once the opener leaves, the first member hosts; the room records it.
    const left = leaveCaptures(stored, 's1', 0) ?? []
    expect(host(left)).toBe(2)
    expect(only(connectedCaptures(left, online([2, 3]))).host).toBe('s2')
  })
})

describe('settings', () => {
  it('stay editable until the countdown, and a planning change drops the locked wall', () => {
    let runs = apply(opened([2]), lock(40))
    runs = apply(runs, { type: 'capture-settings', staggerMs: 750 })
    expect(only(runs)).toMatchObject({ staggerMs: 750, wall: wall(40) })
    runs = apply(runs, { type: 'capture-settings', painters: 5 })
    expect(only(runs)).toMatchObject({ painters: 5, guards: 0, staggerMs: 750, wall: null })

    runs = apply(draftAll(apply(runs, lock(40))), { type: 'capture-go' })
    const started = apply(runs, {
      type: 'capture-settings',
      painters: 1,
      guards: 0,
      staggerMs: 100,
    })
    expect(started).toBe(runs)
  })

  it('keep the anchor inset an older tab never sends at the default, and a new one drops the wall', () => {
    // A tab that predates the inset opens without it: its lobby reaches the default depth.
    let runs = apply(opened([2]), lock(40))
    expect(only(runs).anchorInset).toBeUndefined()
    expect(captureAnchorInset(only(runs))).toBe(3)
    runs = apply(runs, { type: 'capture-settings', anchorInset: 3 })
    expect(only(runs).wall).toEqual(wall(40))
    // The locked wall reaches the old depth: back to choosing.
    runs = apply(runs, { type: 'capture-settings', anchorInset: 6 })
    expect(only(runs)).toMatchObject({ anchorInset: 6, wall: null })
    expect(only(opened([], { anchorInset: 0 })).anchorInset).toBe(0)
  })

  it('refuse a lock planned for the inset before the last change, and keep each recess', () => {
    // The host raises the inset and clicks Lock in before the update reaches their tab.
    let runs = apply(opened([2]), { type: 'capture-settings', anchorInset: 6 })
    expect(apply(runs, lock(40))).toBe(runs)
    expect(apply(runs, lock(40, [], { anchorInset: 3, recess: [3, 3] }))).toBe(runs)
    // Planned at 6 px, where one end's owned cells ran out after 2.
    runs = apply(runs, lock(40, [], { anchorInset: 6, recess: [6, 2] }))
    expect(only(runs)).toMatchObject({ wall: wall(40), recess: [6, 2] })
    runs = apply(runs, { type: 'capture-settings', anchorInset: 3 })
    expect(only(runs).wall).toBeNull()
    expect(only(runs).recess).toBeUndefined()
    // An older tab's lock at the default still holds.
    expect(only(apply(runs, lock(40))).wall).toEqual(wall(40))
  })

  it('lock in a wall too long for its painters, and count down once someone drafts what the legs leave', () => {
    // Two painters carry 120 pixels in legs, so 150 leaves 30 uncut in the middle.
    let runs = apply(opened([2]), lock(150))
    expect(only(runs).wall).toEqual(wall(150))
    expect(legs(runs)).toEqual([60, 60])
    runs = apply(draftAll(runs), { type: 'capture-go' })
    expect(only(runs).startsAt).toBeNull()
    runs = report(runs, 1, 60, covering(150, 0, 150))
    runs = apply(runs, { type: 'capture-go' })
    expect(only(runs).startsAt).not.toBeNull()
  })

  it('lock in a spur out from one anchor, legs one step apart, and unlock it whole', () => {
    const spur = (pixels: number, guardZones: number[][] = []): Event => ({
      type: 'capture-lock',
      spur: wall(pixels),
      guardZones,
      anchorInset: 3,
      recess: [3, 0],
    })
    let runs = apply(opened([2, 3, 4], { guards: 1 }), spur(90, [[0, 1]]))
    expect(only(runs)).toMatchObject({ wall: null, spur: wall(90), recess: [3, 0] })
    // Each leg after the one before it, the guard with the first.
    const run = { ...only(runs), startsAt: 0 }
    expect([0, 1, 2, 3].map((index) => captureSlot(run, index))).toEqual([0, 500, 1_000, 0])
    expect(legs(runs)).toEqual([30, 30, 30, 1])
    // A tab gets it as it was locked.
    const [sent] = JSON.parse(JSON.stringify(sentCaptures(runs)))
    expect(decodeCaptureRun(sent)).toEqual(only(sentCaptures(runs)))
    runs = apply(draftAll(runs), { type: 'capture-go' })
    expect(only(runs).startsAt).not.toBeNull()
    // Unlocking drops the spur and its recess with it.
    const choosing = apply(apply(opened([2]), spur(40)), { type: 'capture-unlock' })
    expect(only(choosing)).toMatchObject({ wall: null, guardZones: [] })
    expect(only(choosing)).not.toHaveProperty('spur')
    expect(only(choosing)).not.toHaveProperty('recess')
  })

  it('change only the one the host sent, so edits made before an update arrives both hold', () => {
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-settings', painters: 6 })
    runs = apply(runs, { type: 'capture-settings', staggerMs: 300 })
    expect(only(runs)).toMatchObject({ painters: 6, guards: 0, staggerMs: 300 })
  })

  it('keep the coordinator on the closing leg when the guard count changes', () => {
    // Three members, no guards: the coordinator paints last, at index 2.
    let runs = opened([2, 3])
    expect(order(runs)).toEqual([2, 3, 1])
    runs = apply(runs, { type: 'capture-settings', guards: 1 })
    // Index 2 now guards, so the coordinator moves to the last painter's place.
    expect(order(runs)).toEqual([2, 1, 3])
  })

  it('let at most half the lobby guard, rounded down', () => {
    // A lobby opens with the guards its opener last chose, and guards once enough painters join.
    let chosen = apply([], { type: 'capture-new', ...SETTINGS, guards: 2 })
    expect(captureGuardCount(only(chosen))).toBe(0)
    const id = only(chosen).id
    for (const joiner of [2, 3, 4, 5])
      chosen = apply(chosen, { type: 'capture-join', run: id }, actor(joiner))
    expect(captureGuardCount(only(chosen))).toBe(2)
    // Five members: two may guard.
    const runs = apply(opened([2, 3, 4, 5]), { type: 'capture-settings', guards: 9 })
    expect(only(runs).guards).toBe(2)
    expect(order(runs)).toEqual([2, 3, 1, 4, 5])
  })

  it('are the host’s to change', () => {
    const runs = opened([2])
    const changed = { type: 'capture-settings', painters: 1, guards: 0, staggerMs: 100 } as const
    expect(apply(runs, changed, actor(2))).toBe(runs)
  })
})

describe('locking in a wall', () => {
  it('cuts one leg per painting member, the coordinator on the closing leg', () => {
    // Four members, one of them a guard: three legs from a 150-pixel wall, and the guard's zone.
    const runs = apply(opened([2, 3, 4], { guards: 1 }), lock(150, [[0, 1]]))
    expect(order(runs)).toEqual([2, 3, 1, 4])
    expect(legs(runs)).toEqual([50, 50, 50, 1])
    // The coordinator's leg is the middle of the wall, painted last.
    const closing = captureLines(only(runs))[2] ?? []
    expect(closing.slice(0, 2)).toEqual([50, 0])
  })

  it('refuses a wall planned for a different number of guards', () => {
    const runs = opened([2], { guards: 1 })
    expect(apply(runs, lock(20))).toBe(runs)
  })

  it('keeps every leg, role and draft when a painter joins after the lock-in', () => {
    // Two painters and the coordinator share 120 pixels; painter 4 guards.
    let runs = draftAll(apply(opened([2, 3, 4], { guards: 1 }), lock(120, [[0, 1]])))
    const before = only(runs)
    runs = apply(runs, { type: 'capture-join', run: before.id }, actor(5))
    // Painter 5 waits, with no place, leg or slot, until the next lock-in.
    expect(order(runs)).toEqual([2, 3, 1, 4])
    expect(waiting(runs)).toEqual([5])
    expect(legs(runs)).toEqual([40, 40, 40, 1])
    expect(drafted(runs)).toEqual([40, 40, 40, 1])
    expect(only(runs).cut).toBe(before.cut)
    expect(isCaptureGuard(only(runs), 3)).toBe(true)
    const started = only(apply(runs, { type: 'capture-go' }))
    expect(started.members.map(({ sessionId }) => sessionId)).toEqual(['s2', 's3', 's1', 's4'])
    // Locking in again cuts the wall for all five.
    runs = apply(apply(runs, { type: 'capture-unlock' }), lock(120, [[0, 1]]))
    expect(waiting(runs)).toEqual([])
    expect(legs(runs)).toEqual([30, 30, 30, 30, 1])
  })

  it('lets a waiting painter leave at any time, and host once nobody placed is left', () => {
    let runs = apply(opened([2]), lock(120))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(3))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(4))
    runs = leaveCaptures(runs, 's1', 0) ?? []
    runs = leaveCaptures(runs, 's2', 0) ?? []
    // Both places are empty: the longest-waiting painter hosts, so someone can lock in again.
    expect(host(runs)).toBe(3)
    runs = apply(runs, { type: 'capture-unlock' }, actor(3))
    expect(order(runs)).toEqual([3, 4])
    // Waiting has no slot to keep, so they leave a lobby mid-countdown.
    runs = draftAll(apply(runs, lock(60), actor(3)))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(5))
    runs = apply(runs, { type: 'capture-go' }, actor(3))
    expect(leaveCaptures(runs, 's3', 0)).toBeNull()
    expect(waiting(leaveCaptures(runs, 's5', 0) ?? [])).toEqual([])
  })

  it('refuses a join past the most members a lobby sends, but not a painter taking their place back', () => {
    // Locked for painters 1 and 2, and joined since by everyone else up to the most members.
    const locked = only(apply(opened([2]), lock(60)))
    const rest = Array.from({ length: MAX_CAPTURE_MEMBERS - 2 }, (_, index) => {
      const { sessionId, painter, client } = actor(index + 3)
      return { sessionId, painter, client, drafted: 0, joined: index + 2 }
    })
    let runs: readonly CaptureRun[] = [{ ...locked, waiting: rest }]
    expect(only(runs).members.length + waiting(runs).length).toBe(MAX_CAPTURE_MEMBERS)
    const past = actor(MAX_CAPTURE_MEMBERS + 1)
    expect(apply(runs, { type: 'capture-join', run: only(runs).id }, past)).toBe(runs)
    // An empty place still counts, and its painter takes it back from the same browser.
    runs = leaveCaptures(runs, 's2', 0) ?? []
    expect(apply(runs, { type: 'capture-join', run: only(runs).id }, past)).toBe(runs)
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, again(2))
    expect(captureVacant(only(runs))).toBe(false)
  })

  it('leaves a departed painter’s leg empty until the host locks in again', () => {
    let runs = draftAll(apply(opened([2, 3]), lock(120)))
    const before = only(runs)
    runs = leaveCaptures(runs, 's2', 0) ?? []
    // Nobody else's leg or draft changes, and the countdown waits.
    expect(order(runs)).toEqual([2, 3, 1])
    expect(legs(runs)).toEqual([40, 40, 40])
    expect(drafted(runs)).toEqual([0, 40, 40])
    expect(only(runs).cut).toBe(before.cut)
    expect(captureVacant(only(runs))).toBe(true)
    expect(apply(runs, { type: 'capture-go' })).toBe(runs)
    // Cancel proposed shape, then Lock in: the two left share the wall.
    runs = apply(apply(runs, { type: 'capture-unlock' }), lock(120))
    expect(order(runs)).toEqual([3, 1])
    expect(legs(runs)).toEqual([60, 60])
  })

  it('gives a disconnected painter their empty place back when they join again', () => {
    let runs = draftAll(apply(opened([2, 3]), lock(120)))
    runs = connectedCaptures(runs, online([1, 3]))
    expect(captureVacant(only(runs))).toBe(true)
    // From another browser, the place is not theirs.
    expect(apply(runs, { type: 'capture-join', run: only(runs).id }, impostor(2))).toBe(runs)
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, again(2))
    expect(only(runs).members.map(({ sessionId }) => sessionId)).toEqual(['s2b', 's3', 's1'])
    expect(captureVacant(only(runs))).toBe(false)
    expect(legs(runs)).toEqual([40, 40, 40])
  })

  it('holds a departed guard’s zone empty, and plans for the guards left after', () => {
    // Four members and two guards; one leaves, so half the lobby is one guard.
    let runs = apply(
      opened([2, 3, 4], { guards: 2 }),
      lock(40, [
        [0, 1],
        [1, 1],
      ]),
    )
    runs = leaveCaptures(runs, 's4', 0) ?? []
    expect(captureVacant(only(runs))).toBe(true)
    runs = apply(runs, { type: 'capture-unlock' })
    expect(only(runs)).toMatchObject({ wall: null, guardZones: [], guards: 2 })
    // A wall planned for the one guard the lobby has now locks in.
    expect(only(apply(runs, lock(40, [[0, 1]]))).wall).toEqual(wall(40))
  })

  it('is the host’s to do', () => {
    const runs = opened([2])
    expect(apply(runs, lock(20), actor(2))).toBe(runs)
  })

  it('re-cuts the same wall for everyone in the lobby when the host reorders it', () => {
    // Painter 4 joins after the lock-in and waits; painter 3 leaves their leg empty.
    let runs = draftAll(apply(opened([2, 3, 5]), lock(120)))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(4))
    runs = leaveCaptures(runs, 's3', 0) ?? []
    // Painter 2 trades places with painter 5, past the empty place, and the wall is cut again.
    runs = apply(runs, { type: 'capture-move', member: 's2', by: 1 })
    expect(order(runs)).toEqual([5, 2, 4, 1])
    expect(waiting(runs)).toEqual([])
    expect(legs(runs)).toEqual([30, 30, 30, 30])
    expect(drafted(runs)).toEqual([0, 0, 0, 0])
    expect(captureVacant(only(runs))).toBe(false)
  })

  it('ignores a draft report measured before the last re-cut', () => {
    let runs = apply(opened([2, 3]), lock(120))
    const { id, cut: before } = only(runs)
    // Painters 2 and 3 swap equal legs; painter 2's report about their old leg arrives after.
    runs = apply(runs, { type: 'capture-move', member: 's2', by: 1 })
    const report = (cut: number) =>
      apply(runs, { type: 'capture-drafted', run: id, drafted: 40, cut }, actor(2))
    expect(report(before)).toBe(runs)
    expect(drafted(report(only(runs).cut))).toEqual([0, 40, 0])
  })

  it('ignores a draft report measured in another lobby with the same cut', () => {
    // Two locked lobbies at the same cut; painter 2 moves from the first to the second.
    let runs = apply(opened([2]), lock(40))
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, actor(3))
    runs = apply(runs, lock(40), actor(3))
    const [first, second] = runs
    if (first === undefined || second === undefined) throw new Error('Expected two lobbies')
    runs = apply(runs, { type: 'capture-join', run: second.id }, actor(2))
    const joined = runs[1]
    if (joined === undefined) throw new Error('Expected the second lobby')
    const late = { type: 'capture-drafted', run: first.id, drafted: 20, cut: joined.cut } as const
    expect(apply(runs, late, actor(2))).toBe(runs)
  })

  it('cancels back to choosing, with nothing drafted', () => {
    let runs = draftAll(apply(opened([2]), lock(40)))
    runs = apply(runs, { type: 'capture-unlock' })
    expect(only(runs)).toMatchObject({ wall: null, guardZones: [] })
    expect(drafted(runs)).toEqual([0, 0])
    expect(captureLines(only(runs))).toEqual([])
  })
})

describe('the closing leg', () => {
  const closer = (member: number): Event => ({ type: 'capture-closer', member: `s${member}` })
  const roles = (runs: readonly CaptureRun[]) =>
    only(runs).members.map((_, index) =>
      isCaptureGuard(only(runs), index)
        ? 'guard'
        : isCaptureReserve(only(runs), index)
          ? 'reserve'
          : 'leg',
    )

  it('goes to the member the host gives it, re-cutting the same wall', () => {
    const before = draftAll(apply(opened([2, 3]), lock(120)))
    expect(order(before)).toEqual([2, 3, 1])
    const runs = apply(before, closer(2))
    expect(only(runs)).toMatchObject({ opener: 1, coordinator: 2, cut: only(before).cut + 1 })
    // The two swap places; nobody else moves.
    expect(order(runs)).toEqual([1, 3, 2])
    expect(drafted(runs)).toEqual([0, 0, 0])
    expect(captureLines(only(runs))[2]).toEqual(captureLines(only(before))[2])
  })

  it('stays with its new closer through reorders and joins', () => {
    let runs = apply(opened([2, 3]), closer(2))
    runs = apply(runs, { type: 'capture-move', member: 's3', by: 1 })
    expect(order(runs)).toEqual([1, 3, 2])
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(4))
    expect(order(runs)).toEqual([1, 3, 4, 2])
  })

  it('swaps roles with the closer when given to a guard', () => {
    const runs = apply(opened([2, 3, 4], { guards: 1 }), closer(4))
    // The opener takes the guard's place, last.
    expect(order(runs)).toEqual([2, 3, 4, 1])
  })

  it('leaves reserves in reserve when a guard is given it', () => {
    // A 120-pixel wall in reserve: two legs, a reserve, and a guard.
    const before = apply(
      opened([2, 3, 4], { distribution: 'reserve', guards: 1 }),
      lock(120, [[0, 1]]),
    )
    expect(roles(before)).toEqual(['leg', 'leg', 'reserve', 'guard'])
    const [, closing, reserve, guard] = order(before)
    const runs = apply(before, closer(guard as number))
    // Only the closer and the guard trade places; the reserve stays in reserve.
    expect(order(runs)).toEqual([order(before)[0], guard, reserve, closing])
    expect(roles(runs)).toEqual(['leg', 'leg', 'reserve', 'guard'])
  })

  it('swaps with whoever holds the closing leg once the closer has left', () => {
    // The opener, closing, leaves; then two legs, a reserve and a guard lock in.
    let runs = leaveCaptures(opened([2, 3, 4, 5], { distribution: 'reserve', guards: 1 }), 's1', 0)
    runs = apply(runs ?? [], lock(120, [[0, 1]]), actor(2))
    expect(order(runs)).toEqual([2, 3, 4, 5])
    expect(roles(runs)).toEqual(['leg', 'leg', 'reserve', 'guard'])
    // The guard takes the closing leg from painter 3, who guards; reserve 4 stays in reserve.
    // Painter 2, the host since painter 1 left, hands it to the guard.
    runs = apply(runs, closer(5), actor(2))
    expect(order(runs)).toEqual([2, 5, 4, 3])
    expect(roles(runs)).toEqual(['leg', 'leg', 'reserve', 'guard'])
  })

  it('comes back to the host when they take it from the closer', () => {
    const given = apply(draftAll(apply(opened([2, 3]), lock(120))), closer(2))
    const back = apply(given, closer(COORDINATOR))
    expect(only(back).coordinator).toBe(COORDINATOR)
    expect(order(back)).toEqual(order(draftAll(apply(opened([2, 3]), lock(120)))))
  })

  it('is the host’s to give, to a member, before the countdown', () => {
    const runs = opened([2, 3])
    expect(apply(runs, closer(3), actor(2))).toBe(runs)
    expect(apply(runs, closer(9))).toBe(runs)
    const started = apply(draftAll(apply(runs, lock(40))), { type: 'capture-go' })
    expect(apply(started, closer(2))).toBe(started)
  })
})

describe('reserve', () => {
  it('cuts the fewest legs that fit for the first painters, the coordinator closing', () => {
    // Five members and a 120-pixel wall: two legs, and three reserves.
    let runs = apply(opened([2, 3, 4, 5], { distribution: 'reserve' }), lock(120))
    expect(order(runs)).toEqual([2, 1, 3, 4, 5])
    expect(legs(runs)).toEqual([60, 60, 0, 0, 0])
    // Only the two legs are drafted, and the countdown starts without the reserves.
    const { id: run, cut } = only(runs)
    for (const painter of [2, 1])
      runs = apply(runs, { type: 'capture-drafted', run, drafted: 60, cut }, actor(painter))
    expect(only(apply(runs, { type: 'capture-go' })).startsAt).not.toBeNull()
  })

  it('re-cuts the same wall when the host switches to or from it', () => {
    let runs = draftAll(apply(opened([2, 3, 4]), lock(120)))
    expect(order(runs)).toEqual([2, 3, 4, 1])
    const { cut } = only(runs)
    runs = apply(runs, { type: 'capture-settings', distribution: 'reserve' })
    expect(only(runs)).toMatchObject({ distribution: 'reserve', wall: wall(120), cut: cut + 1 })
    expect(order(runs)).toEqual([2, 1, 3, 4])
    expect(drafted(runs)).toEqual([0, 0, 0, 0])
    runs = apply(runs, { type: 'capture-settings', distribution: 'even' })
    expect(order(runs)).toEqual([2, 3, 4, 1])
    expect(legs(runs)).toEqual([30, 30, 30, 30])
  })
})

describe('the countdown', () => {
  it('waits for every painter’s leg of a locked wall drafted, guards aside', () => {
    let runs = apply(opened([2, 3], { guards: 1 }), lock(40, [[0, 1]]))
    // Painter 2 has drafted 19 of 20; the guard has drafted nothing.
    const { id: run, cut } = only(runs)
    runs = apply(runs, { type: 'capture-drafted', run, drafted: 19, cut }, actor(2))
    runs = apply(runs, { type: 'capture-drafted', run, drafted: 20, cut }, actor(1))
    expect(apply(runs, { type: 'capture-go' })).toBe(runs)
    runs = apply(runs, { type: 'capture-drafted', run, drafted: 20, cut }, actor(2))
    expect(only(apply(runs, { type: 'capture-go' }, actor(COORDINATOR), 1_000)).startsAt).toBe(
      1_000 + CAPTURE_LEAD_MS,
    )
  })

  it('starts the lobby’s own lead before the first slot', () => {
    const ready = draftAll(apply(opened([2], { leadMs: 3_000 }), lock(40)))
    expect(only(apply(ready, { type: 'capture-go' }, actor(COORDINATOR), 1_000)).startsAt).toBe(
      4_000,
    )
    // The host can change it until the countdown; it keeps the locked wall.
    const longer = apply(ready, { type: 'capture-settings', leadMs: 20_000 })
    expect(only(longer)).toMatchObject({ leadMs: 20_000, wall: wall(40), cut: only(ready).cut })
    expect(only(apply(longer, { type: 'capture-go' }, actor(COORDINATOR), 1_000)).startsAt).toBe(
      21_000,
    )
    // Backend 1.5.0 stored lobbies without a lead; one still open after an upgrade starts with the
    // default.
    const { leadMs: _, ...stored } = only(ready)
    expect(only(apply([stored], { type: 'capture-go' }, actor(COORDINATOR), 1_000)).startsAt).toBe(
      1_000 + CAPTURE_LEAD_MS,
    )
  })

  it('waits for enough painters when a member left after the lock', () => {
    let runs = draftAll(apply(opened([2]), lock(120)))
    runs = leaveCaptures(runs, 's2', 0) ?? []
    expect(apply(draftAll(runs), { type: 'capture-go' })).toEqual(draftAll(runs))
  })

  it('starts the same lobby over once the closing leg is painted, without those who left', () => {
    let runs = apply(draftAll(apply(opened([2, 3], { staggerMs: 300 }), lock(60))), {
      type: 'capture-go',
    })
    const started = only(runs)
    const during = started.startsAt ?? 0
    // Not while the wall is still being painted.
    expect(apply(runs, { type: 'capture-unlock' }, actor(COORDINATOR), during)).toBe(runs)
    const after = during + 60_000
    runs = leaveCaptures(runs, 's2', after) ?? []
    runs = apply(runs, { type: 'capture-unlock' }, actor(COORDINATOR), after)
    expect(only(runs)).toMatchObject({
      id: started.id,
      staggerMs: 300,
      startsAt: null,
      wall: null,
      guardZones: [],
    })
    expect(order(runs)).toEqual([3, 1])
    expect(drafted(runs)).toEqual([0, 0])
    // A painter whose tab closed during the countdown kept their place until it ended; the next
    // round drops them once the room sees they are gone.
    const ghost = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    const end = (only(ghost).startsAt ?? 0) + 60_000
    expect(leaveCaptures(ghost, 's2', (only(ghost).startsAt ?? 0) + 1)).toBeNull()
    const next = connectedCaptures(
      apply(ghost, { type: 'capture-unlock' }, actor(COORDINATOR), end),
      online([1, 3]),
    )
    expect(order(next)).toEqual([3, 1])
    // Painters can't start the next round.
    const finished = apply(draftAll(apply(runs, lock(60))), { type: 'capture-go' })
    const later = (only(finished).startsAt ?? 0) + 60_000
    expect(apply(finished, { type: 'capture-unlock' }, actor(3), later)).toBe(finished)
  })

  it('refuses joins once started, and holds members in place until the closing leg', () => {
    let runs = apply(draftAll(apply(opened([2]), lock(40))), { type: 'capture-go' })
    const { id, startsAt } = only(runs)
    expect(apply(runs, { type: 'capture-join', run: id }, actor(5))).toBe(runs)
    const during = startsAt ?? 0
    expect(leaveCaptures(runs, 's2', during)).toBeNull()
    // A member of a running countdown can't hop to another lobby either.
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, actor(3))
    expect(apply(runs, { type: 'capture-join', run: runs[1]?.id ?? '' }, actor(2), during)).toBe(
      runs,
    )
    // Once the closing leg is painted, members may leave, and may join another lobby.
    const left = leaveCaptures(runs, 's2', during + 1) ?? []
    expect(left[0]?.members.map(({ left }) => left)).toEqual([true, undefined])
    expect(
      apply(runs, { type: 'capture-join', run: runs[1]?.id ?? '' }, actor(2), during + 1)[1]
        ?.members,
    ).toHaveLength(2)
  })

  it('keeps every remaining member’s leg and role when someone leaves a finished lobby', () => {
    // Two painters and a guard; the guard leaves once the wall is closed.
    let runs = apply(opened([2, 3], { guards: 1 }), lock(40, [[0, 1]]))
    runs = apply(draftAll(runs), { type: 'capture-go' })
    const before = captureLines(only(runs))
    const finished = (only(runs).startsAt ?? 0) + 60_000
    runs = leaveCaptures(runs, 's3', finished) ?? []
    expect(captureLines(only(runs))).toEqual(before)
    expect(order(runs)).toEqual([2, 1, 3])
    // A lobby whose remaining members all left closes.
    runs = leaveCaptures(runs, 's2', finished) ?? []
    runs = leaveCaptures(runs, 's1', finished) ?? []
    expect(connectedCaptures(runs, online([1, 2, 3]))).toEqual([])
  })
})

/** `covered` for a wall of `pixels`, with the wall pixels from `from` up to `to` drafted. */
const covering = (pixels: number, from: number, to: number) =>
  packBits(Uint8Array.from({ length: pixels }, (_, at) => (at >= from && at < to ? 1 : 0)))

/** Painter `id` reports `drafted` of their own leg and, from a tab that has it, `covered`. */
const report = (runs: readonly CaptureRun[], id: number, drafted: number, covered?: string) => {
  const { id: run, cut } = only(runs)
  const event: Event = {
    type: 'capture-drafted',
    run,
    drafted,
    cut,
    ...(covered ? { covered } : {}),
  }
  return apply(runs, event, actor(id))
}

/** Ready pressed, or released, on the lobby's current cut. */
const readyEvent = (runs: readonly CaptureRun[], ready = true): Event => ({
  type: 'capture-ready',
  run: only(runs).id,
  cut: only(runs).cut,
  ready,
})

/** Painter `id` presses Ready, or releases it, on the lobby's current cut. */
const press = (runs: readonly CaptureRun[], id: number, ready = true) =>
  apply(runs, readyEvent(runs, ready), actor(id))

const go = (runs: readonly CaptureRun[]) => only(apply(runs, { type: 'capture-go' })).startsAt

describe('the wall drafted by anyone', () => {
  // Opened by 1 and joined by 2, a 40-pixel wall: painter 2 has pixels 0..19, the closer 20..39.

  it('starts the countdown once someone has drafted every leg, whoever it belongs to', () => {
    let runs = apply(opened([2]), lock(40))
    runs = report(runs, 1, 20, covering(40, 0, 40))
    expect(only(runs).members.map(({ drafted }) => drafted)).toEqual([0, 20])
    expect(go(runs)).not.toBeNull()
  })

  it('counts an overlap once, and none of an old tab’s leg it hasn’t finished', () => {
    // The closer drafts their leg and 10 pixels of painter 2's; painter 2's old tab has 19 of 20.
    let runs = report(apply(opened([2]), lock(40)), 1, 20, covering(40, 10, 40))
    runs = report(runs, 2, 19)
    expect(go(runs)).toBeNull()
    // Painter 2 updates and drafts 0..15, over the closer's 10..15: the wall is whole.
    runs = report(runs, 2, 15, covering(40, 0, 15))
    expect(go(runs)).not.toBeNull()
  })

  it('starts with a place left empty once someone else has drafted its leg', () => {
    let runs = leaveCaptures(apply(opened([2]), lock(40)), 's2', 0) ?? []
    expect(captureVacant(only(runs))).toBe(true)
    expect(go(runs)).toBeNull()
    runs = report(runs, 1, 20, covering(40, 0, 40))
    expect(go(runs)).not.toBeNull()
  })

  it('counts nothing a reserve or a painter waiting for the next lock-in drafts: neither has a slot', () => {
    // Two legs of 60 for painters 2 and 1; painter 3 is a reserve, and 4 joins after the lock-in.
    let runs = apply(opened([2, 3], { distribution: 'reserve' }), lock(120))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(4))
    expect(waiting(runs)).toEqual([4])
    runs = report(report(runs, 3, 0, covering(120, 0, 120)), 4, 0, covering(120, 0, 120))
    expect(go(runs)).toBeNull()
  })

  it('keeps no coverage that doesn’t fit the wall, nor any past a re-cut', () => {
    let runs = apply(opened([2]), lock(40))
    runs = report(runs, 1, 20, covering(48, 0, 48))
    expect(only(runs).members.map(({ covered }) => covered)).toEqual([undefined, undefined])
    runs = report(runs, 1, 20, covering(40, 0, 40))
    expect(only(apply(runs, lock(40))).members.map(({ covered }) => covered)).toEqual([
      undefined,
      undefined,
    ])
  })
})

describe('Ready', () => {
  /** Painters 1 to 3, the last a guard, Wait for Ready on, every tab with Ready, all drafted. */
  const waiting = () => {
    let runs = opened([2, 3], { guards: 1 })
    runs = apply(runs, { type: 'capture-settings', waitForReady: true })
    runs = draftAll(apply(runs, lock(40, [[0, 1]])))
    return [1, 2, 3].reduce((held, id) => press(held, id, false), runs)
  }

  it('is saved with the lobby, and off unless the host turns it on', () => {
    expect(only(opened([])).waitForReady).toBeUndefined()
    const runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true })
    expect(only(runs).waitForReady).toBe(true)
    expect(only(apply(runs, { type: 'capture-settings', waitForReady: false })).waitForReady).toBe(
      undefined,
    )
  })

  it('holds the start until everyone who paints at a slot is Ready, the guard too', () => {
    let runs = press(press(waiting(), 1), 2)
    expect(go(runs)).toBeNull()
    runs = press(runs, 3)
    expect(go(runs)).not.toBeNull()
    // With Wait for Ready off, nobody's Ready holds it.
    expect(go(apply(waiting(), { type: 'capture-settings', waitForReady: false }))).not.toBeNull()
  })

  it('never waits for a tab with no Ready button', () => {
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-settings', waitForReady: true })
    // Painter 2's tab predates Ready and never says it has one.
    runs = press(draftAll(apply(runs, lock(40))), 1)
    expect(go(runs)).not.toBeNull()
  })

  it('resets when the legs are re-cut, and ignores a press from before', () => {
    const ready = [1, 2, 3].reduce((held, id) => press(held, id), waiting())
    const readiness = (runs: readonly CaptureRun[]) => only(runs).members.map((m) => m.ready)
    expect(readiness(ready)).toEqual([true, true, true])
    const moved = apply(ready, { type: 'capture-move', member: 's2', by: 1 })
    expect(readiness(moved)).toEqual([false, false, false])
    const relocked = apply(apply(ready, { type: 'capture-unlock' }), lock(40, [[0, 1]]))
    expect(readiness(relocked)).toEqual([false, false, false])
    // A press sent on the cut before the re-cut is about a leg nobody has any more.
    const { id: run, cut } = only(ready)
    const stale = { type: 'capture-ready', run, cut, ready: true } as const
    expect(apply(relocked, stale, actor(2))).toBe(relocked)
  })

  /**
   * Opened by 1 and joined by 2, both from tabs with a Ready button, with Wait for Ready on and a
   * 40-pixel wall locked in.
   */
  const declared = () => {
    let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, current(2))
    return apply(runs, lock(40))
  }

  it('waits for a tab with a Ready button from when it joins, before it reports anything', () => {
    // Painter 1 drafts the whole wall and is Ready; painter 2's tab has said nothing since joining.
    const runs = press(report(declared(), 1, 20, covering(40, 0, 40)), 1)
    expect(only(runs).members.map(({ ready }) => ready)).toEqual([false, true])
    expect(go(runs)).toBeNull()
    expect(go(press(runs, 2))).not.toBeNull()
  })

  it('keeps nothing a tab drafted or its Ready once another tab takes its place over', () => {
    // Painter 2 drafts the whole wall and both are Ready: the countdown could start.
    const runs = press(press(report(declared(), 2, 20, covering(40, 0, 40)), 1), 2)
    expect(go(runs)).not.toBeNull()
    const seat = (next: readonly CaptureRun[]) => only(next).members[0]
    // A new tab of painter 2's browser joins, with a Ready button: it drafted nothing yet.
    const newer = { ...again(2), readies: true }
    const joined = apply(runs, { type: 'capture-join', run: only(runs).id }, newer)
    expect(seat(joined)).toMatchObject({ sessionId: 's2b', drafted: 0, ready: false })
    expect(seat(joined)?.covered).toBeUndefined()
    expect(go(joined)).toBeNull()
    // A tab on 1.8.2 joining there has no Ready button to wait for.
    const old = apply(runs, { type: 'capture-join', run: only(runs).id }, again(2))
    expect(seat(old)?.ready).toBeUndefined()
    expect(go(old)).toBeNull()
  })

  describe('handed to another tab of the same browser as one disconnects', () => {
    // Painter 1 hosts, drafts the whole wall and is Ready, so only painter 2's Ready holds Start.
    const hostDone = (runs: readonly CaptureRun[]) =>
      press(report(runs, 1, 20, covering(40, 0, 40)), 1)
    const handed = (runs: readonly CaptureRun[], readies: boolean) =>
      connectedCaptures(runs, online([1], ['s2b', owner(2, 'browser2', readies)]))
    const seat = (runs: readonly CaptureRun[]) => only(runs).members[0]

    it('never waits for a 1.8.2 tab taking over from a tab with a Ready button', () => {
      const runs = hostDone(declared())
      expect(go(runs)).toBeNull()
      const old = handed(runs, false)
      expect(seat(old)?.sessionId).toBe('s2b')
      expect(seat(old)?.ready).toBeUndefined()
      expect(go(old)).not.toBeNull()
    })

    it('waits for a tab with a Ready button taking over from a 1.8.2 tab', () => {
      let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
      runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(2))
      runs = hostDone(apply(runs, lock(40)))
      // Painter 2's 1.8.2 tab has no button: the host can start.
      expect(go(runs)).not.toBeNull()
      const newer = handed(runs, true)
      expect(seat(newer)).toMatchObject({ sessionId: 's2b', ready: false })
      expect(go(newer)).toBeNull()
      expect(go(apply(newer, readyEvent(newer), { ...again(2), readies: true }))).not.toBeNull()
    })

    /** The lobby started, handed over mid-countdown, then the next wall locked in and covered. */
    const nextWall = (runs: readonly CaptureRun[], readies: boolean) => {
      const started = apply(runs, { type: 'capture-go' })
      const startsAt = only(started).startsAt
      if (startsAt === null) throw new Error('Expected the countdown to start')
      const handedOver = handed(started, readies)
      // The handoff keeps the running round's slot.
      expect(only(handedOver)).toMatchObject({ startsAt, members: [{ sessionId: 's2b' }, {}] })
      const after = startsAt + 60_000
      const next = apply(handedOver, { type: 'capture-unlock' }, actor(COORDINATOR), after)
      return hostDone(apply(next, lock(40)))
    }
    const painter2 = (runs: readonly CaptureRun[]) =>
      only(runs).members.find(({ painter }) => painter.wplaceUserId === 2)

    it('never waits on the next wall for a 1.8.2 tab that took over during the countdown', () => {
      const next = nextWall(press(hostDone(declared()), 2), false)
      expect(painter2(next)?.ready).toBeUndefined()
      expect(go(next)).not.toBeNull()
    })

    it('waits on the next wall for a current tab that took over during the countdown', () => {
      let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
      runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(2))
      const next = nextWall(hostDone(apply(runs, lock(40))), true)
      expect(painter2(next)).toMatchObject({ sessionId: 's2b', ready: false })
      expect(go(next)).toBeNull()
      expect(go(apply(next, readyEvent(next), { ...again(2), readies: true }))).not.toBeNull()
    })
  })
})

const watchers = (runs: readonly CaptureRun[], at = 0) =>
  captureWatching(runs[at] ?? only(runs)).map(({ painter }) => painter.wplaceUserId)
const watch = (runs: readonly CaptureRun[], by: CaptureActor, now = 0, at = 0) =>
  apply(runs, { type: 'capture-watch', run: runs[at]?.id ?? '' }, by, now)
const join = (runs: readonly CaptureRun[], by: CaptureActor, now = 0) =>
  apply(runs, { type: 'capture-join', run: only(runs).id }, by, now)

describe('watching', () => {
  it('counts, cuts, seats and waits for no watcher', () => {
    let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
    runs = watch(join(runs, current(2)), current(5))
    expect(watchers(runs)).toEqual([5])
    expect(order(runs)).toEqual([2, 1])
    runs = draftAll(apply(runs, lock(40)))
    // Start countdown waits for the painters' Ready, never the watcher's.
    expect(legs(runs)).toEqual([20, 20])
    expect(go(runs)).toBeNull()
    runs = press(press(runs, 1), 2)
    expect(go(runs)).not.toBeNull()
    // A lock-in seats only those waiting, never a watcher.
    runs = apply(apply(runs, { type: 'capture-unlock' }), lock(40))
    expect(order(runs)).toEqual([2, 1])
    expect(watchers(runs)).toEqual([5])
    // A watcher's draft or Ready reaches nothing.
    expect(press(runs, 5)).toBe(runs)
    expect(report(runs, 5, 20, covering(40, 0, 40))).toBe(runs)
  })

  it('may start on a lobby counting down, and leave it at any time', () => {
    let runs = apply(draftAll(apply(opened([2]), lock(40))), { type: 'capture-go' })
    const during = only(runs).startsAt ?? 0
    expect(join(runs, actor(5), during)).toBe(runs)
    runs = watch(runs, actor(5), during)
    expect(watchers(runs)).toEqual([5])
    expect(watchers(leaveCaptures(runs, 's5', during) ?? [])).toEqual([])
  })

  it('keeps a session in one lobby: watching leaves its other, opening or joining stops watching', () => {
    let runs = opened([2])
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, actor(3))
    runs = watch(runs, actor(2), 0, 1)
    expect(order([runs[0] as CaptureRun])).toEqual([1])
    expect(watchers(runs, 1)).toEqual([2])
    runs = apply(runs, { type: 'capture-join', run: runs[0]?.id ?? '' }, actor(2))
    expect(watchers(runs, 1)).toEqual([])
    runs = watch(runs, actor(4), 0, 1)
    runs = apply(runs, { type: 'capture-new', ...SETTINGS }, actor(4))
    expect(runs.map((run) => captureWatching(run).length)).toEqual([0, 0, 0])
  })

  it('never keeps a lobby open, ends with its session, and follows a reconnect from its browser', () => {
    let runs = watch(opened([2]), actor(5))
    const back = connectedCaptures(runs, online([1, 2], ['s5b', owner(5)]))
    expect(captureWatching(only(back))[0]?.sessionId).toBe('s5b')
    expect(watchers(connectedCaptures(runs, online([1, 2])))).toEqual([])
    expect(connectedCaptures(runs, online([5]))).toEqual([])
    // Nobody but the server sees which browser a watcher's spot belongs to.
    runs = sentCaptures(runs)
    expect(captureWatching(only(runs))[0]).not.toHaveProperty('client')
  })

  it('refuses a watcher past the most a lobby sends', () => {
    // The coordinator, watched by everyone else up to one short of the most members.
    const watching = Array.from({ length: MAX_CAPTURE_MEMBERS - 2 }, (_, index) => {
      const { sessionId, painter, client } = actor(index + 2)
      return { sessionId, painter, client }
    })
    const runs = watch([{ ...only(opened([])), watching }], actor(MAX_CAPTURE_MEMBERS))
    expect(watchers(runs)).toHaveLength(MAX_CAPTURE_MEMBERS - 1)
    expect(watch(runs, actor(MAX_CAPTURE_MEMBERS + 1))).toBe(runs)
    expect(join(runs, actor(MAX_CAPTURE_MEMBERS + 1))).toBe(runs)
  })
})

describe('switching between painting and watching', () => {
  it('takes a painter’s place out as leaving would: re-cut before a lock-in, empty after', () => {
    let runs = watch(opened([2, 3]), actor(2))
    expect(order(runs)).toEqual([3, 1])
    expect(watchers(runs)).toEqual([2])
    runs = watch(apply(join(runs, actor(2)), lock(60)), actor(3))
    expect(captureVacant(only(runs))).toBe(true)
    expect(watchers(runs)).toEqual([3])
  })

  it('takes no draft or Ready for the empty place a painter stepped back from', () => {
    let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
    runs = watch(apply(join(join(runs, current(2)), current(3)), lock(60)), current(3))
    expect(captureWatching(only(runs)).map(({ sessionId }) => sessionId)).toEqual(['s3'])
    expect(press(runs, 3)).toBe(runs)
    expect(report(runs, 3, 20, covering(60, 0, 60))).toBe(runs)
  })

  it('passes hosting on, holds a place through the countdown, and keeps the last painter', () => {
    let runs = watch(opened([2]), actor(1))
    expect(host(runs)).toBe(2)
    expect(watch(runs, actor(2))).toBe(runs)
    runs = draftAll(apply(join(runs, actor(3)), lock(40), actor(2)))
    runs = apply(runs, { type: 'capture-go' }, actor(2))
    const during = only(runs).startsAt ?? 0
    expect(watch(runs, actor(3), during)).toBe(runs)
    expect(watchers(watch(runs, actor(3), during + 1))).toEqual([1, 3])
  })

  it('joins a watcher as anyone new: a part before a lock-in, waiting after, their empty place back', () => {
    let runs = watch(opened([2]), actor(5))
    runs = join(runs, actor(5))
    expect(order(runs)).toEqual([2, 5, 1])
    runs = apply(watch(runs, actor(5)), lock(40))
    expect(waiting(join(runs, actor(5)))).toEqual([5])
    // A painter who stepped back after the lock-in takes their own place back.
    runs = watch(runs, actor(2))
    expect(order(join(runs, actor(2)))).toEqual([2, 1])
    expect(captureVacant(only(join(runs, actor(2))))).toBe(false)
  })
})

describe('acting on another member', () => {
  const kick = (member: number): Event => ({ type: 'capture-kick', member: `s${member}` })
  const sideline = (member: number): Event => ({ type: 'capture-sideline', member: `s${member}` })
  const makeHost = (member: number): Event => ({ type: 'capture-host', member: `s${member}` })

  it('is for the host and an administrator, watching too, and never on themselves', () => {
    const admin = actor(9, 'admin')
    const runs = watch(opened([2, 3]), admin)
    for (const event of [kick(3), sideline(3), makeHost(3)])
      expect(apply(runs, event, actor(2))).toBe(runs)
    expect(order(apply(runs, kick(3)))).toEqual([2, 1])
    expect(order(apply(runs, kick(3), admin))).toEqual([2, 1])
    expect(apply(runs, kick(1))).toBe(runs)
    expect(apply(runs, sideline(1))).toBe(runs)
    expect(host(apply(runs, makeHost(2), admin))).toBe(2)
    expect(apply(runs, makeHost(9), admin)).toBe(runs)
  })

  it('kicks by the leave rules, and the kicked painter joins again into their place', () => {
    let runs = apply(opened([2, 3]), lock(60))
    runs = apply(runs, kick(2))
    expect(captureVacant(only(runs))).toBe(true)
    expect(captureVacant(only(join(runs, actor(2))))).toBe(false)
    // A watcher goes the same way, at any time.
    runs = watch(runs, actor(5))
    expect(watchers(apply(runs, kick(5)))).toEqual([])
  })

  it('never moves the last painter to watching, which would close the lobby', () => {
    const admin = actor(9, 'admin')
    const runs = watch(watch(opened([2]), admin), actor(1))
    expect(order(runs)).toEqual([2])
    expect(apply(runs, sideline(2), admin)).toBe(runs)
    expect(connectedCaptures(runs, online([2, 9, 1]))).toHaveLength(1)
  })

  it('keeps the last connected painter once another disconnected from a finished lobby', () => {
    const admin = actor(9, 'admin')
    let runs = apply(draftAll(apply(opened([2]), lock(40))), { type: 'capture-go' })
    runs = watch(runs, admin)
    const after = (only(runs).startsAt ?? 0) + 1
    // Painter 2's tab closes: a started lobby keeps their place, but they no longer paint in it.
    const without2 = online([1, 9])
    runs = connectedCaptures(runs, without2)
    expect(order(runs)).toEqual([2, 1])
    expect(apply(runs, sideline(1), admin, after, without2)).toBe(runs)
    const stepBack: Event = { type: 'capture-watch', run: only(runs).id }
    expect(apply(runs, stepBack, actor(1), after, without2)).toBe(runs)
    // With painter 2 still connected, the same move goes through and the lobby stays.
    const moved = apply(runs, sideline(1), admin, after, online([1, 2, 9]))
    expect(connectedCaptures(moved, online([1, 2, 9]))).toHaveLength(1)
  })

  it('keeps a full lobby within what clients accept when its move would add a watcher', () => {
    // Locked for painters 1 and 2, and joined since by everyone else up to the most members.
    const locked = only(apply(opened([2]), lock(40)))
    const rest = Array.from({ length: MAX_CAPTURE_MEMBERS - 3 }, (_, index) => {
      const { sessionId, painter, client } = actor(index + 3)
      return { sessionId, painter, client, drafted: 0, joined: index + 2 }
    })
    const runs = join([{ ...locked, waiting: rest }], actor(MAX_CAPTURE_MEMBERS))
    expect(captureEveryone(only(runs))).toHaveLength(MAX_CAPTURE_MEMBERS)
    // After a lock-in the place stays behind as well as the watcher: one entry too many.
    expect(apply(runs, sideline(2))).toBe(runs)
    // One waiting for a lock-in leaves no place behind, so it moves.
    const moved = apply(runs, sideline(MAX_CAPTURE_MEMBERS))
    expect(captureEveryone(only(moved)).length + captureWatching(only(moved)).length).toBe(
      MAX_CAPTURE_MEMBERS,
    )
  })

  it('moves a painter to watching by the leave rules, but not a watcher', () => {
    let runs = apply(opened([2, 3]), sideline(2))
    expect(order(runs)).toEqual([3, 1])
    expect(watchers(runs)).toEqual([2])
    expect(apply(runs, sideline(2))).toBe(runs)
    // One waiting for a lock-in moves too.
    runs = apply(join(apply(runs, lock(40)), actor(4)), sideline(4))
    expect(watchers(runs)).toEqual([2, 4])
  })

  it('leaves a placed painter be until the closing leg is painted, but not a waiting one or a watcher', () => {
    let runs = apply(draftAll(apply(opened([2]), lock(40))), { type: 'capture-go' })
    const during = only(runs).startsAt ?? 0
    runs = watch(runs, actor(5), during)
    for (const event of [kick(2), sideline(2)])
      expect(apply(runs, event, actor(1), during)).toBe(runs)
    expect(watchers(apply(runs, kick(5), actor(1), during))).toEqual([])
    const after = apply(runs, sideline(2), actor(1), during + 1)
    expect(only(after).members.map(({ left }) => left)).toEqual([true, undefined])
    expect(watchers(after)).toEqual([5, 2])
  })

  it('hands hosting to a painter, waiting ones too, but never to a watcher', () => {
    let runs = watch(opened([2]), actor(5))
    expect(host(apply(runs, makeHost(2)))).toBe(2)
    expect(apply(runs, makeHost(5))).toBe(runs)
    runs = apply(join(apply(runs, lock(40)), actor(3)), makeHost(3))
    expect(host(runs)).toBe(3)
    // The old host runs it no more.
    expect(apply(runs, { type: 'capture-unlock' })).toBe(runs)
  })
})

const switching = (member: number, waiting: number): Event => ({
  type: 'capture-switch',
  member: `s${member}`,
  waiting: `s${waiting}`,
})

/**
 * Painters 2 and 3 and the closer on a 90-pixel wall, painter 4 guarding, all drafted and Ready
 * with Wait for Ready on; painter 5 joined since and waits.
 */
const lockedWithWaiting = () => {
  let runs = apply(opened([2, 3, 4], { guards: 1 }), {
    type: 'capture-settings',
    waitForReady: true,
  })
  runs = draftAll(apply(runs, lock(90, [[0, 1]])))
  runs = [1, 2, 3, 4].reduce((held, id) => press(held, id), runs)
  return press(join(runs, actor(5)), 5, false)
}
const readies = (runs: readonly CaptureRun[]) => only(runs).members.map(({ ready }) => ready)
const closer = (runs: readonly CaptureRun[]) =>
  only(runs).members[captureCoordinatorIndex(only(runs))]?.painter.wplaceUserId

describe('switching a place with a waiting painter', () => {
  it('seats them in that place alone: everyone else keeps their leg, draft, Ready and order', () => {
    const before = lockedWithWaiting()
    expect(order(before)).toEqual([2, 3, 1, 4])
    const runs = apply(before, switching(3, 5))
    expect(order(runs)).toEqual([2, 5, 1, 4])
    expect(waiting(runs)).toEqual([3])
    expect(legs(runs)).toEqual(legs(before))
    expect(drafted(runs)).toEqual([30, 0, 30, 1])
    expect(readies(runs)).toEqual([true, false, true, true])
    expect(only(runs).cut).toBe(only(before).cut)
    expect(only(runs).wall).toEqual(only(before).wall)
    // Switching back undoes it, but for the draft and Ready of the place that moved.
    const back = apply(runs, switching(5, 3))
    expect(order(back)).toEqual([2, 3, 1, 4])
    expect(waiting(back)).toEqual([5])
    expect(drafted(back)).toEqual([30, 0, 30, 1])
  })

  it('hands over the closing leg or a guard zone with its place, and hosting stays', () => {
    const admin = actor(9, 'admin')
    let runs = apply(watch(lockedWithWaiting(), admin), switching(1, 5), admin)
    expect(closer(runs)).toBe(5)
    expect(order(runs)).toEqual([2, 3, 5, 4])
    expect(host(runs)).toBe(1)
    runs = apply(runs, switching(4, 1), admin)
    expect(isCaptureGuard(only(runs), 3)).toBe(true)
    expect(order(runs)).toEqual([2, 3, 5, 1])
    expect(waiting(runs)).toEqual([4])
    // A closer waiting since they left before the lock-in closes from no other place than the last.
    let lobby = apply(leaveCaptures(opened([2, 3]), 's1', 0) ?? [], lock(60), actor(2))
    lobby = watch(join(lobby, again(1)), admin)
    lobby = apply(lobby, { type: 'capture-switch', member: 's2', waiting: 's1b' }, admin)
    expect(order(lobby)).toEqual([1, 3])
    expect(closer(lobby)).toBe(3)
  })

  it('fills a place left empty, so the countdown can start without a re-cut', () => {
    let runs = leaveCaptures(lockedWithWaiting(), 's3', 0) ?? []
    expect(captureVacant(only(runs))).toBe(true)
    runs = apply(runs, switching(3, 5))
    expect(order(runs)).toEqual([2, 5, 1, 4])
    expect(waiting(runs)).toEqual([])
    expect(captureVacant(only(runs))).toBe(false)
    runs = press(report(runs, 5, 30), 5)
    expect(go(runs)).not.toBeNull()
    // The closing leg's empty place passes it on too.
    runs = join(leaveCaptures(runs, 's1', 0) ?? [], actor(6))
    expect(host(runs)).toBe(2)
    runs = apply(runs, switching(1, 6), actor(2))
    expect(closer(runs)).toBe(6)
  })

  it('is for the host and an administrator, and never out of a place they hold', () => {
    const admin = actor(9, 'admin')
    const runs = watch(lockedWithWaiting(), admin)
    expect(apply(runs, switching(3, 5), actor(2))).toBe(runs)
    expect(apply(runs, switching(3, 5), actor(5))).toBe(runs)
    expect(order(apply(runs, switching(3, 5), admin))).toEqual([2, 5, 1, 4])
    expect(order(apply(runs, switching(3, 5)))).toEqual([2, 5, 1, 4])
    expect(apply(runs, switching(1, 5))).toBe(runs)
    // Only a waiting painter takes a place, and only after a lock-in.
    expect(apply(runs, switching(3, 2))).toBe(runs)
    expect(apply(runs, switching(3, 9))).toBe(runs)
    const gathering = opened([2, 3])
    expect(apply(gathering, switching(3, 2))).toBe(gathering)
  })

  it('ignores a draft or Ready a painter sent from a place a switch has since taken them from', () => {
    const admin = actor(9, 'admin')
    const before = watch(lockedWithWaiting(), admin)
    const first = only(before).members[0]?.seat ?? 0
    let runs = apply(before, switching(2, 5), admin)
    // Painter 2 waits, then takes painter 3's leg, at the same cut.
    runs = apply(runs, switching(3, 2), admin)
    expect(order(runs)).toEqual([5, 2, 1, 4])
    const { id: run, cut } = only(runs)
    // Sent from their first place, which they no longer hold.
    const stale = [
      { type: 'capture-drafted', run, drafted: 30, cut, seat: first },
      { type: 'capture-ready', run, cut, ready: true, seat: first },
    ] as const satisfies readonly Event[]
    for (const event of stale) expect(apply(runs, event, actor(2))).toBe(runs)
    runs = report(runs, 5, 30)
    runs = press(runs, 5)
    expect(go(runs)).toBeNull()
    // From the seat they hold now, it counts; so does a report from a tab that names no seat.
    const seat = only(runs).members[1]?.seat ?? 0
    const now = apply(runs, { type: 'capture-drafted', run, drafted: 30, cut, seat }, actor(2))
    expect(drafted(now)[1]).toBe(30)
    expect(
      readies(apply(runs, { type: 'capture-ready', run, cut, ready: true, seat }, actor(2)))[1],
    ).toBe(true)
    expect(
      drafted(apply(runs, { type: 'capture-drafted', run, drafted: 30, cut }, actor(2)))[1],
    ).toBe(30)
  })

  it('counts a seat each time a painter is seated: by a lock-in, a switch, or a new session', () => {
    const seats = (runs: readonly CaptureRun[]) =>
      captureEveryone(only(runs)).map(({ painter, seat }) => [painter.wplaceUserId, seat ?? 0])
    let runs = join(apply(opened([2]), lock(40)), actor(3))
    expect(seats(runs)).toEqual([
      [2, 0],
      [1, 0],
      [3, 0],
    ])
    runs = apply(apply(runs, { type: 'capture-unlock' }), lock(60))
    expect(seats(runs)).toEqual([
      [2, 0],
      [3, 1],
      [1, 0],
    ])
    runs = join(runs, actor(4))
    runs = apply(runs, switching(2, 4))
    expect(seats(runs)).toEqual([
      [4, 1],
      [3, 1],
      [1, 0],
      [2, 1],
    ])
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, again(3))
    expect(seats(runs)[1]).toEqual([3, 2])
  })

  it('ignores a Ready from before a painter was switched out and back into the same place', () => {
    const admin = actor(9, 'admin')
    const before = watch(lockedWithWaiting(), admin)
    const { id: run, cut } = only(before)
    const seat = only(before).members[1]?.seat ?? 0
    let runs = apply(apply(before, switching(3, 5), admin), switching(5, 3), admin)
    expect(order(runs)).toEqual([2, 3, 1, 4])
    expect(only(runs).cut).toBe(cut)
    runs = report(runs, 3, 30)
    // Pressed while they first held the place, it arrives only now.
    const stale: Event = { type: 'capture-ready', run, cut, ready: true, seat }
    expect(apply(runs, stale, actor(3))).toBe(runs)
    expect(go(runs)).toBeNull()
    const now = only(runs).members[1]?.seat ?? 0
    expect(now).not.toBe(seat)
    expect(go(apply(runs, { ...stale, seat: now }, actor(3)))).not.toBeNull()
  })

  it('waits for the next round once the countdown starts', () => {
    const runs = apply(lockedWithWaiting(), { type: 'capture-go' })
    const startsAt = only(runs).startsAt ?? 0
    expect(apply(runs, switching(3, 5), actor(1), startsAt)).toBe(runs)
    expect(apply(runs, switching(3, 5), actor(1), startsAt + 10_000)).toBe(runs)
  })
})

describe('taking host', () => {
  const take: Event = { type: 'capture-take-host' }

  it('is for an administrator painting in the lobby, placed or waiting', () => {
    const admin = actor(9, 'admin')
    const runs = apply(opened([2]), lock(40))
    expect(host(apply(join(runs, admin), take, admin))).toBe(9)
    expect(host(apply(join(opened([2]), admin), take, admin))).toBe(9)
    // Works during the countdown too: hosting moves no place.
    const started = apply(draftAll(apply(join(opened([2]), admin), lock(60))), {
      type: 'capture-go',
    })
    expect(host(apply(started, take, admin, (only(started).startsAt ?? 0) - 1))).toBe(9)
  })

  it('is refused to a watching administrator, a painter, and the host it already is', () => {
    const admin = actor(9, 'admin')
    const watched = watch(opened([2]), admin)
    expect(apply(watched, take, admin)).toBe(watched)
    const runs = opened([2])
    expect(apply(runs, take, actor(2))).toBe(runs)
    expect(apply(runs, take)).toBe(runs)
    const hosting = apply(join(runs, admin), take, admin)
    expect(apply(hosting, take, admin)).toBe(hosting)
  })
})

const BY_LATENCY: Event = { type: 'capture-order-latency' }

/** Every session in `runs` and `by`'s connected, each with the round trip `rtts` gives its painter. */
const measured = (
  runs: readonly CaptureRun[],
  rtts: Readonly<Record<number, number>>,
  by: CaptureActor,
) =>
  new Map(
    [...allOnline(runs, by)].map(([session, held]) => {
      const ms = rtts[held.painter]
      return [session, ms === undefined ? held : { ...held, wplaceRttMs: ms }] as const
    }),
  )

/** `by` orders the lobby by latency, its painters having reported `rtts`. */
const byLatency = (
  runs: readonly CaptureRun[],
  rtts: Readonly<Record<number, number>>,
  by: CaptureActor = actor(COORDINATOR),
  now = 0,
) => apply(runs, BY_LATENCY, by, now, measured(runs, rtts, by))

/** The round trip each place records, in member order. */
const recorded = (runs: readonly CaptureRun[]) =>
  only(runs).members.map(({ wplaceRttMs }) => wplaceRttMs)

describe('ordering by latency', () => {
  it('puts the slowest painters first and the unmeasured last, the closer and guard in place', () => {
    const runs = opened([2, 3, 4, 5, 6], { guards: 1 })
    expect(order(runs)).toEqual([2, 3, 4, 5, 1, 6])
    // Painters 3 and 5 haven't reported, so they go last, in the order they stood.
    const sorted = byLatency(runs, { 1: 900, 2: 80, 4: 250, 6: 999 })
    expect(order(sorted)).toEqual([4, 2, 3, 5, 1, 6])
    expect(recorded(sorted)).toEqual([250, 80, undefined, undefined, 900, 999])
    // Nothing new to sort by: nothing changes.
    expect(byLatency(sorted, { 1: 900, 2: 80, 4: 250, 6: 999 })).toBe(sorted)
  })

  it('leaves reserves in reserve, and keeps every draft when the order stays', () => {
    const runs = draftAll(apply(opened([2, 3, 4], { distribution: 'reserve' }), lock(120)))
    // Two legs: painter 2's and the closer's; painters 3 and 4 stand by.
    expect(order(runs)).toEqual([2, 1, 3, 4])
    const sorted = byLatency(runs, { 2: 10, 3: 500, 4: 400 })
    expect(order(sorted)).toEqual([2, 1, 3, 4])
    expect(drafted(sorted)).toEqual(drafted(runs))
    expect(only(sorted).cut).toBe(only(runs).cut)
    expect(recorded(sorted)).toEqual([10, undefined, 500, 400])
  })

  it('re-cuts a locked wall as a move would, resetting drafts and Ready and seating those waiting', () => {
    const runs = lockedWithWaiting()
    expect(order(runs)).toEqual([2, 3, 1, 4])
    const moved = apply(runs, { type: 'capture-move', member: 's3', by: -1 })
    const sorted = byLatency(runs, { 2: 100, 3: 200 })
    const unrecorded = (run: CaptureRun) => ({
      ...run,
      members: run.members.map(({ wplaceRttMs: _, ...member }) => member),
    })
    expect(unrecorded(only(sorted))).toEqual(only(moved))
    // Painter 5 takes a place at the end, as the guard, as Lock in would seat them.
    expect(order(sorted)).toEqual([3, 2, 4, 1, 5])
    expect(drafted(sorted).every((pixels) => pixels === 0)).toBe(true)
    expect(only(sorted).members.some(({ ready }) => ready === true)).toBe(false)
  })

  it('sorts whoever holds a leg once those waiting are seated, so pressing again changes nothing', () => {
    const runs = lockedWithWaiting()
    const rtts = { 2: 100, 3: 200, 4: 900 }
    // Seating painter 5 makes them the guard, and gives guard 4 a leg to be sorted with the rest.
    const sorted = byLatency(runs, rtts)
    expect(order(sorted)).toEqual([4, 3, 2, 1, 5])
    expect(byLatency(sorted, rtts)).toBe(sorted)
  })

  it('sorts the legs of the lobby that dropping an empty guard place unlocks', () => {
    const zones = [
      [0, 1],
      [2, 1],
      [4, 1],
      [6, 1],
    ]
    const locked = apply(
      opened([2, 3, 4, 5, 6, 7, 8], { guards: 4, distribution: 'reserve' }),
      lock(150, zones),
    )
    // Three legs, the closer's last, one reserve, then four guards.
    const [first, second, , reserve] = order(locked)
    const guard = order(locked).at(-1) ?? 0
    const runs = leaveCaptures(locked, `s${guard}`, 0) ?? []
    const rtts = { [first ?? 0]: 200, [second ?? 0]: 100, [reserve ?? 0]: 900 }
    // Seven places hold at most three guards, so the wall unlocks and the reserve gets a leg.
    const sorted = byLatency(runs, rtts)
    expect(only(sorted).wall).toBeNull()
    expect(order(sorted).slice(0, 3)).toEqual([reserve, first, second])
    expect(byLatency(sorted, rtts)).toBe(sorted)
  })

  it('is for the host and an administrator in the lobby, watching too, before the countdown', () => {
    const runs = opened([2, 3])
    const rtts = { 2: 50, 3: 300 }
    expect(order(byLatency(runs, rtts))).toEqual([3, 2, 1])
    expect(byLatency(runs, rtts, actor(2))).toBe(runs)
    const admin = actor(9, 'admin')
    const watched = watch(runs, admin)
    expect(order(byLatency(watched, rtts, admin))).toEqual([3, 2, 1])
    // An administrator outside the lobby has no lobby to order.
    expect(byLatency(runs, rtts, admin)).toBe(runs)
    const started = apply(draftAll(apply(runs, lock(90))), { type: 'capture-go' })
    expect(only(started).startsAt).not.toBeNull()
    expect(byLatency(started, rtts)).toBe(started)
  })
})

describe('a tab on userscript 1.8.2', () => {
  /** A start time, so slots can be compared before the countdown would start. */
  const STARTS_AT = 1_000_000

  /**
   * The places an old tab sees in what the server sends, each with the line and slot its code
   * derives, after checking they are the server's own: both lobbies started at `STARTS_AT`.
   */
  const agreed = (runs: readonly CaptureRun[]) => {
    const server = { ...only(runs), startsAt: STARTS_AT }
    const [sent] = JSON.parse(JSON.stringify(sentCaptures([server])))
    const old = released.decodeCaptureRun(sent)
    if (old === null) throw new Error('The old tab refused the lobby')
    const places = old.members.map(({ sessionId }, index) => ({
      sessionId,
      line: released.captureLines(old)[index],
      slot: released.captureSlot(old, index),
    }))
    expect(places).toEqual(
      server.members.map(({ sessionId }, index) => ({
        sessionId,
        line: captureLines(server)[index],
        slot: captureSlot(server, index),
      })),
    )
    return places.map(({ sessionId }) => sessionId)
  }

  it.each([
    ['a leg each', {}],
    ['legs and reserves', { distribution: 'reserve' as const }],
  ])('derives the server’s legs and slots after a late join and a departure: %s', (_, settings) => {
    let runs = draftAll(apply(opened([2, 3, 4], { guards: 1, ...settings }), lock(90, [[0, 1]])))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(5))
    // The old tab doesn't see painter 5, who has no place to paint from yet.
    expect(waiting(runs)).toEqual([5])
    expect(agreed(runs)).not.toContain('s5')
    runs = leaveCaptures(runs, 's2', 0) ?? []
    agreed(runs)
    // The next lock-in gives painter 5 a place, which the old tab then sees too.
    runs = apply(apply(runs, { type: 'capture-unlock' }), lock(90, [[0, 1]]))
    expect(agreed(runs)).toContain('s5')
  })

  it('derives the server’s legs and slots from a lobby with watchers, and never sees them', () => {
    let runs = watch(opened([2, 3], { guards: 1 }), actor(5))
    runs = draftAll(apply(runs, lock(40, [[0, 1]])))
    expect(agreed(runs)).toHaveLength(3)
    expect(agreed(runs)).not.toContain('s5')
  })

  it('derives the server’s legs and slots after a switch, into a held place and an empty one', () => {
    let runs = apply(lockedWithWaiting(), switching(3, 5))
    // Places carry a seat count, which the old tab passes over.
    expect(only(runs).members[1]?.seat).toBe(1)
    expect(agreed(runs)).toEqual(['s2', 's5', 's1', 's4'])
    runs = join(leaveCaptures(runs, 's2', 0) ?? [], actor(6))
    runs = apply(runs, switching(2, 6))
    expect(agreed(runs)).toEqual(['s6', 's5', 's1', 's4'])
  })

  it('derives the server’s legs and slots from a lobby with coverage and Ready', () => {
    let runs = opened([2, 3], { guards: 1 })
    runs = apply(runs, { type: 'capture-settings', waitForReady: true })
    runs = report(apply(runs, lock(40, [[0, 1]])), 1, 20, covering(40, 0, 40))
    runs = press(press(runs, 1), 2, false)
    expect(only(runs).members.some(({ covered }) => covered !== undefined)).toBe(true)
    expect(agreed(runs)).toHaveLength(3)
  })

  it('sees a lobby with a spur locked in as still choosing, so it derives no leg to paint', () => {
    let runs = opened([2, 3], { guards: 1 })
    runs = apply(runs, {
      type: 'capture-lock',
      spur: wall(40),
      guardZones: [[0, 1]],
      anchorInset: 3,
      recess: [3, 0],
    })
    const [sent] = JSON.parse(JSON.stringify(sentCaptures([{ ...only(runs), startsAt: 1_000 }])))
    const old = released.decodeCaptureRun(sent)
    if (old === null) throw new Error('The old tab refused the lobby')
    expect(old.wall).toBeNull()
    expect(released.captureLines(old)).toEqual([])
    // The server's own legs, which only a tab that reads the spur paints.
    expect(captureLines(only(runs)).slice(0, 2)).not.toEqual([[], []])
  })

  it('derives the server’s legs and slots from a lobby ordered by latency', () => {
    const locked = apply(opened([2, 3, 4], { guards: 1 }), lock(90, [[0, 1]]))
    const runs = byLatency(locked, { 1: 90, 2: 40, 3: 300, 4: 10 })
    // Places record their round trip, which the old tab passes over.
    expect(recorded(runs)).toEqual([300, 40, 90, 10])
    expect(agreed(runs)).toEqual(['s3', 's2', 's1', 's4'])
  })
})

describe('a tab on userscript 1.8.5', () => {
  const decoded = (runs: readonly CaptureRun[]) => {
    const [sent] = JSON.parse(JSON.stringify(sentCaptures(runs)))
    const old = latest.decodeCaptureRun(sent)
    if (old === null) throw new Error('The old tab refused the lobby')
    return old
  }

  it('counts, seats and waits for nobody watching, and a watcher finds itself in no lobby', () => {
    let runs = apply([], { type: 'capture-new', ...SETTINGS, waitForReady: true }, current(1))
    runs = watch(join(runs, current(2)), current(5))
    runs = draftAll(join(apply(runs, lock(40)), current(3)))
    runs = press(press(runs, 1), 2)
    const old = decoded(runs)
    const server = only(runs)
    expect(latest.captureEveryone(old).map(({ sessionId }) => sessionId)).toEqual([
      's2',
      's1',
      's3',
    ])
    expect(latest.captureEveryone(old).some(({ sessionId }) => sessionId === 's5')).toBe(false)
    expect(latest.captureReady(old)).toBe(captureReady(server))
    expect(latest.captureReady(old)).toBe(true)
    expect(latest.captureHostIndex(old)).toBe(captureHostIndex(server))
  })

  it('sees who a switch seated, who waits, the closer, and what the start waits for', () => {
    const admin = actor(9, 'admin')
    const runs = apply(watch(lockedWithWaiting(), admin), switching(1, 5), admin)
    const old = decoded(runs)
    const server = only(runs)
    expect(captureEveryone(server).filter(({ seat }) => seat !== undefined)).toHaveLength(2)
    const sessions = (members: readonly { readonly sessionId: string }[]) =>
      members.map(({ sessionId }) => sessionId)
    expect(sessions(latest.captureEveryone(old))).toEqual(sessions(captureEveryone(server)))
    expect(sessions(old.waiting ?? [])).toEqual(['s1'])
    expect(latest.captureCoordinatorIndex(old)).toBe(captureCoordinatorIndex(server))
    expect(latest.captureHostIndex(old)).toBe(captureHostIndex(server))
    // The seated painter has drafted nothing and isn't Ready, as on the server.
    expect(latest.captureReady(old)).toBe(captureReady(server))
    expect(latest.captureReady(old)).toBe(false)
  })

  describe('in a lobby with a spur locked in, which it sees as still choosing', () => {
    const spur = (pixels: number): Event => ({
      type: 'capture-lock',
      spur: wall(pixels),
      guardZones: [],
      anchorInset: 3,
      recess: [3, 0],
    })
    const old = (id: number, session = `s${id}`) =>
      [session, { ...owner(id), spurs: false }] as const
    /** One change, then the lobbies as the room stores them after it, with `connected` open. */
    const settle = (
      runs: readonly CaptureRun[],
      event: Event,
      by: CaptureActor,
      connected: ReadonlyMap<string, CaptureSeatOwner>,
    ) => connectedCaptures(apply(runs, event, by, 0, connected), connected)
    const sessions = (runs: readonly CaptureRun[]) =>
      captureEveryone(only(runs))
        .filter(({ left }) => left !== true)
        .map(({ sessionId }) => sessionId)

    it('watches when Lock in would give it the spur, and the host locks in for who is left', () => {
      const connected = online([1, 2], old(3))
      const moved = settle(opened([2, 3]), spur(40), actor(COORDINATOR), connected)
      expect(only(moved).spur).toBeUndefined()
      expect(watchers(moved)).toEqual([3])
      const runs = settle(moved, spur(40), actor(COORDINATOR), connected)
      expect(only(runs).spur).toEqual(wall(40))
      expect(sessions(runs)).toEqual(['s2', 's1'])
      expect(captureVacant(only(runs))).toBe(false)
      // A two-ended wall seats them as ever.
      const walled = settle(opened([2, 3]), lock(40), actor(COORDINATOR), connected)
      expect(sessions(walled)).toContain('s3')
    })

    it('watches rather than waits, so a re-order gives it no leg', () => {
      const connected = online([1, 2, 3], old(4))
      let runs = connectedCaptures(apply(opened([2, 3]), spur(120)), connected)
      runs = settle(runs, { type: 'capture-join', run: only(runs).id }, actor(4), connected)
      expect(waiting(runs)).toEqual([])
      expect(watchers(runs)).toEqual([4])
      runs = settle(runs, { type: 'capture-move', member: 's2', by: 1 }, actor(1), connected)
      expect(only(runs).spur).toEqual(wall(120))
      expect(sessions(runs)).not.toContain('s4')
      expect(legs(runs).every((pixels) => pixels > 0)).toBe(true)
    })

    it('hands a place to the browser’s tab that reads a spur, never its old one', () => {
      const locked = connectedCaptures(apply(opened([2]), spur(40)), online([1, 2]))
      // Painter 2's socket is gone, and their browser has two tabs open, the old one opened last.
      const reconnected = connectedCaptures(locked, online([1], ['s2b', owner(2)], old(2, 's2c')))
      expect(sessions(reconnected)).toContain('s2b')
      // Their old tab joins and watches, leaving the place and its draft to the tab that reads a spur.
      const connected = online([1, 2], old(2, 's2c'))
      const { id, cut } = only(locked)
      const draft: Event = { type: 'capture-drafted', run: id, drafted: 20, cut }
      const reported = settle(locked, draft, actor(2), connected)
      const join: Event = { type: 'capture-join', run: id }
      const joined = settle(reported, join, { ...again(2), sessionId: 's2c' }, connected)
      expect(sessions(joined)).toEqual(['s2', 's1'])
      expect(drafted(joined)).toEqual([20, 0])
      expect(captureWatching(only(joined)).map(({ sessionId }) => sessionId)).toEqual(['s2c'])
    })
  })

  it('decodes a lobby ordered by latency, in the server’s order', () => {
    const runs = byLatency(lockedWithWaiting(), { 2: 100, 3: 200 })
    const old = decoded(runs)
    const server = only(runs)
    expect(old.members.map(({ sessionId }) => sessionId)).toEqual(
      server.members.map(({ sessionId }) => sessionId),
    )
    expect(latest.captureCoordinatorIndex(old)).toBe(captureCoordinatorIndex(server))
  })
})

describe('after a lock-in, with places left empty', () => {
  it('goes back to choosing when every place empties before the countdown, seating those waiting', () => {
    let runs = apply(opened([2]), lock(60))
    runs = apply(runs, { type: 'capture-join', run: only(runs).id }, actor(3))
    expect(waiting(runs)).toEqual([3])
    runs = leaveCaptures(runs, 's2', 0) ?? []
    runs = leaveCaptures(runs, 's1', 0) ?? []
    // The waiting painter is now a member every client version sees, and hosts.
    expect(only(runs)).toMatchObject({ wall: null, host: 's3' })
    expect(order(runs)).toEqual([3])
    expect(waiting(runs)).toEqual([])
  })

  it('moves a painter past an empty place to the next painter, and nowhere past the last', () => {
    let runs = apply(draftAll(apply(opened([2, 3, 4]), lock(120))), { type: 'capture-settings' })
    runs = leaveCaptures(runs, `s${order(runs)[1]}`, 0) ?? []
    const [first, empty, third] = only(runs).members
    expect(empty?.left).toBe(true)
    // Moving the first painter down trades places with the third, past the empty place.
    const moved = apply(runs, { type: 'capture-move', member: first?.sessionId ?? '', by: 1 })
    expect(order(moved).indexOf(first?.painter.wplaceUserId ?? 0)).toBeGreaterThan(
      order(moved).indexOf(third?.painter.wplaceUserId ?? 0),
    )
    // With no painter below the third but the pinned closer, its move changes nothing at all.
    expect(apply(runs, { type: 'capture-move', member: third?.sessionId ?? '', by: 1 })).toBe(runs)
  })
})

describe('a countdown with no wall', () => {
  const start = (
    runs: readonly CaptureRun[],
    groups: readonly (readonly string[])[],
  ): Extract<Event, { readonly type: 'capture-go-free' }> => ({
    type: 'capture-go-free',
    run: only(runs).id,
    cut: only(runs).cut,
    groups,
  })
  const free = (groups: readonly (readonly string[])[], runs = opened([2, 3, 4])) =>
    apply(runs, start(runs, groups), actor(COORDINATOR), 1_000)

  it('gives each painter the step of their group, and those in none the step after', () => {
    // Painter 4's draft reached nothing; the host's tab sent no group for it.
    const runs = free([['s2', 's1'], ['s3']])
    expect(order(runs)).toEqual([2, 3, 4, 1])
    expect(only(runs)).toMatchObject({ steps: [0, 1, 2, 0], startsAt: 1_000 + CAPTURE_LEAD_MS })
    expect(captureSlot(only(runs), 2)).toBe(1_000 + CAPTURE_LEAD_MS + 2 * 500)
  })

  it('numbers its steps without gaps, and has no guards', () => {
    const runs = free([[], ['s1', 's2', 's3', 's4']], opened([2, 3, 4], { guards: 1 }))
    expect(only(runs).steps).toEqual([0, 0, 0, 0])
    expect(captureGuardCount(only(runs))).toBe(0)
  })

  it('starts only the lobby and cut it was grouped for, and a bare start only a locked wall', () => {
    const runs = opened([2])
    expect(apply(runs, { type: 'capture-go' })).toBe(runs)
    expect(apply(runs, { ...start(runs, []), run: 'elsewhere' })).toBe(runs)
    expect(apply(runs, { ...start(runs, []), cut: only(runs).cut + 1 })).toBe(runs)
    const locked = apply(runs, lock(40))
    expect(apply(draftAll(locked), start(runs, []))).toEqual(draftAll(locked))
  })

  it('first moves tabs that would count down to the wrong slot to watching, then starts', () => {
    const runs = opened([2, 3])
    const old = new Map([...online([1, 3]), ['s2', { ...owner(2), steps: false }] as const])
    // Their drafts were grouped too, so the host groups those left and starts again.
    const moved = apply(runs, start(runs, [['s2'], ['s3'], ['s1']]), actor(COORDINATOR), 0, old)
    expect(order(moved)).toEqual([3, 1])
    expect(captureWatching(only(moved)).map(({ sessionId }) => sessionId)).toEqual(['s2'])
    expect(only(moved).startsAt).toBeNull()
    // A host who can't read every draft sends no groups: that only moves older tabs out.
    const { groups: _, ...unread } = start(runs, [])
    expect(only(apply(runs, unread, actor(COORDINATOR), 0, old))).toEqual(only(moved))
    // With nobody older left, it changes nothing.
    const retry = { ...unread, cut: only(moved).cut }
    expect(apply(moved, retry, actor(COORDINATOR), 0, old)).toBe(moved)
    const started = apply(moved, start(moved, [['s3'], ['s1']]), actor(COORDINATOR), 0, old)
    expect(only(started).steps).toEqual([0, 1])
    // Nor do they take a place back while it counts down.
    const back = apply(started, { type: 'capture-join', run: only(started).id }, again(2), 1, old)
    expect(order(back)).toEqual([3, 1])
  })

  it('drops its steps for the next round', () => {
    const runs = free([['s1'], ['s2'], ['s3'], ['s4']])
    const end = (only(runs).startsAt ?? 0) + 60_000
    const next = apply(runs, { type: 'capture-unlock' }, actor(COORDINATOR), end)
    expect(only(next).startsAt).toBeNull()
    expect(only(next).steps).toBeUndefined()
    expect(decodeCaptureRun(only(runs))?.steps).toEqual(only(runs).steps)
  })
})

describe('a lobby past 16 painters', () => {
  // Userscript 1.9.1 and older refuse a whole list of lobbies over one past their bounds.
  const wide = () => apply(opened([2, 3]), { type: 'capture-settings', painters: 20 })

  it('is sent only to tabs that read it', () => {
    const runs = [...wide(), ...opened([4])]
    expect(sentCaptures(runs).map(({ painters }) => painters)).toEqual([20, 3])
    expect(sentCaptures(runs, false).map(({ painters }) => painters)).toEqual([3])
  })

  it('moves a tab that can’t read a wide wall to watching before locking it in', () => {
    // Painters set to 16, with 17 in the lobby: a 1,000-pixel wall is past older tabs' bounds.
    const runs = opened(
      Array.from({ length: 16 }, (_, at) => at + 2),
      { painters: 16 },
    )
    const old = new Map([
      ...allOnline(runs, actor(1)),
      ['s2', { ...owner(2), wide: false }] as const,
    ])
    const moved = apply(runs, lock(1_000), actor(COORDINATOR), 0, old)
    expect(only(moved).wall).toBeNull()
    expect(captureWatching(only(moved)).map(({ sessionId }) => sessionId)).toEqual(['s2'])
  })

  it('never closes the lobby by moving its every painter out', () => {
    // An administrator who reads spurs watches a lobby whose only painter's tab predates them.
    const lobby = opened([])
    const runs = apply(lobby, { type: 'capture-watch', run: only(lobby).id }, actor(9, 'admin'))
    expect(captureWatching(only(runs)).map(({ painter }) => painter.wplaceUserId)).toEqual([9])
    const connected = new Map([
      ['s1', { ...owner(1), spurs: false }] as const,
      ['s9', owner(9)] as const,
    ])
    const locked = apply(
      runs,
      { type: 'capture-lock', spur: wall(40), guardZones: [] },
      actor(9, 'admin'),
      0,
      connected,
    )
    expect(locked).toBe(runs)
    const current = new Map([...connected, ['s1', owner(1)] as const])
    const spurLock = { type: 'capture-lock', spur: wall(40), guardZones: [] } as const
    expect(only(apply(runs, spurLock, actor(9, 'admin'), 0, current)).spur).toEqual(wall(40))
  })

  it('moves a tab that can’t read it to watching', () => {
    const runs = wide()
    const old = new Map([...online([1, 3]), ['s2', { ...owner(2), wide: false }] as const])
    const kept = connectedCaptures(runs, old)
    expect(order(kept)).toEqual([3, 1])
    expect(captureWatching(only(kept)).map(({ sessionId }) => sessionId)).toEqual(['s2'])
  })
})

describe('cancelling a countdown', () => {
  const stop = { type: 'capture-stop' } as const

  it('takes the lobby back to before Start, wall, drafts and all, so the host can start again', () => {
    const ready = draftAll(apply(opened([2, 3]), lock(60)))
    const started = apply(ready, { type: 'capture-go' })
    const stopped = apply(started, stop, actor(COORDINATOR), captureEndsAt(only(started)) ?? 0)
    expect(stopped).toEqual(ready)
    expect(only(apply(stopped, { type: 'capture-go' }, actor(COORDINATOR), 5_000)).startsAt).toBe(
      5_000 + CAPTURE_LEAD_MS,
    )
  })

  it('takes a countdown with no wall back to no shape', () => {
    const runs = opened([2])
    const started = apply(runs, {
      type: 'capture-go-free',
      run: only(runs).id,
      cut: only(runs).cut,
      groups: [['s1', 's2']],
    })
    expect(apply(started, stop)).toEqual(runs)
  })

  it('is the host’s alone, and only until the closing leg is painted', () => {
    const started = apply(draftAll(apply(opened([2, 3]), lock(60))), { type: 'capture-go' })
    expect(apply(started, stop, actor(2))).toBe(started)
    const end = captureEndsAt(only(started)) ?? 0
    expect(apply(started, stop, actor(COORDINATOR), end + 1)).toBe(started)
  })
})

describe('what a locked wall gains', () => {
  it('keeps the gain the host locked in through the countdown, until the wall is dropped', () => {
    const locked = apply(opened([2, 3]), lock(60, [], { gained: 1_234, centre: 1_174 }))
    const started = apply(draftAll(locked), { type: 'capture-go' })
    expect(only(started)).toMatchObject({ gained: 1_234, centre: 1_174 })
    expect(only(apply(locked, { type: 'capture-unlock' }))).not.toHaveProperty('gained')
    expect(only(apply(locked, { type: 'capture-unlock' }))).not.toHaveProperty('centre')
    // A wall locked by a tab that sends neither gains nothing it can show.
    expect(only(apply(locked, lock(60)))).not.toHaveProperty('gained')
    expect(only(apply(locked, lock(60)))).not.toHaveProperty('centre')
  })
})

describe('a private lobby', () => {
  const openedPrivate = () => apply([], { type: 'capture-new-private', ...SETTINGS })

  it('opens with a code, which its members alone are sent the lobby with', () => {
    const runs = openedPrivate()
    expect(only(runs).code).toMatch(/^[A-Z]{6}$/)
    expect(sentCaptures(runs, true, 's1')).toHaveLength(1)
    expect(sentCaptures(runs, true, 's2')).toEqual([])
    expect(sentCaptures(runs)).toEqual([])
  })

  it('takes painters by its code, never by its id', () => {
    const runs = openedPrivate()
    const { id, code = '' } = only(runs)
    expect(apply(runs, { type: 'capture-join', run: id }, actor(2))).toBe(runs)
    expect(apply(runs, { type: 'capture-watch', run: id }, actor(2))).toBe(runs)
    expect(apply(runs, { type: 'capture-join-code', code: 'ZZZZZZ' }, actor(2))).toBe(runs)
    const joined = apply(runs, { type: 'capture-join-code', code }, actor(2))
    expect(order(joined)).toEqual([2, 1])
    // In it, they step back to watch and join again as in any lobby.
    const watching = apply(joined, { type: 'capture-watch', run: id }, actor(2))
    expect(captureWatching(only(watching)).map(({ sessionId }) => sessionId)).toEqual(['s2'])
    expect(order(apply(watching, { type: 'capture-join', run: id }, actor(2)))).toEqual([2, 1])
  })

  it('gets a new code from its host alone, and the old one joins nobody', () => {
    const opened = openedPrivate()
    const before = only(opened).code ?? ''
    const runs = apply(opened, { type: 'capture-join-code', code: before }, actor(2))
    expect(order(runs)).toEqual([2, 1])
    expect(apply(runs, { type: 'capture-code' }, actor(2))).toBe(runs)
    const renewed = apply(runs, { type: 'capture-code' })
    expect(only(renewed).code).toMatch(/^[A-Z]{6}$/)
    expect(only(renewed).code).not.toBe(before)
    expect(apply(renewed, { type: 'capture-join-code', code: before ?? '' }, actor(3))).toBe(
      renewed,
    )
  })
})
