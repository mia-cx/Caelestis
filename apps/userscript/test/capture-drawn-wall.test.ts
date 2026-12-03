import {
  type ArenaPixel,
  arenaToWorld,
  type CaptureRequest,
  encodeIndexedPng,
  encodePresenceDraft,
  type RegionDocument,
  TERRITORY_ARENA,
  TERRITORY_EVENT,
  TERRITORY_TEAMS,
  TRANSPARENT_INDEX,
} from '@caelestis/shared'
import type { CaptureRunIntent, CaptureRunModel } from '@caelestis/ui/elements'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaimCaptureHost } from '../src/claim-editor.js'
import { connectPresence, FakeWebSocket, SELF_SESSION } from './presence-socket.js'

const painter = { wplaceUserId: 42, displayName: 'Mia' }
const other = { wplaceUserId: 7, displayName: 'Other painter' }
const TEAMMATE = 'c'.repeat(16)

vi.mock('../src/wplace-account.js', () => ({
  accountIdentity: () => painter,
  loadAccount: async () => undefined,
}))
// The planner's own walls are its tests' concern; here it proposes the walls a case draws for it,
// none by default, so only the drawn one shows.
const planner = vi.hoisted(() => ({ walls: [] as ArenaPixel[][] }))
vi.mock('@caelestis/shared', async (importOriginal) => {
  const original = await importOriginal<typeof import('@caelestis/shared')>()
  return {
    ...original,
    borderBoxPlanner: (request: CaptureRequest) =>
      planner.walls.map((drawn) => original.drawnWall({ ...request, drawn, distribution: 'even' })),
  }
})
// The editor is drawn in by hand; here the host's "Use wall" hands over what they drew.
const editor = vi.hoisted(() => ({
  opened: [] as { host: unknown; initial: unknown }[],
  open: false,
  changed: [] as (() => void)[],
}))
vi.mock('../src/claim-editor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/claim-editor.js')>()),
  startCaptureMode: (host: unknown, initial: unknown) => {
    editor.opened.push({ host, initial })
    editor.open = true
    return true
  },
  isCaptureModeActive: () => editor.open,
  onClaimEditorChange: (listener: () => void) => editor.changed.push(listener),
}))

/** Use wall: the editor hands the drawing over and closes. */
const useWall = async (
  host: ClaimCaptureHost,
  pixels: readonly number[],
  shapes: RegionDocument,
) => {
  await host.capture(selection(pixels), 'wall', new AbortController().signal, shapes)
  editor.open = false
  for (const listener of editor.changed) listener()
}
/**
 * Wplace's territory snapshot: how often it was fetched, and while `held` is set, an answer that
 * waits for it, as a slow network would.
 */
const network = vi.hoisted(() => ({
  snapshots: 0,
  held: null as Promise<void> | null,
  /** The map it answers with. */
  png: new Uint8Array() as Uint8Array<ArrayBufferLike>,
}))
/** How far ahead the lobby's clock runs, for the test that lets Wplace's map go stale. */
const ahead = { ms: 0 }
/** Where the map is centred, in arena pixels; the view keeps a quarter of the arena either way. */
const view = vi.hoisted(() => ({ centre: { x: 500, y: 500 } }))
// A map looking at the arena, so the capture card shows.
vi.mock('../src/map-handle.js', async (importOriginal) => {
  const { canvasPixelToLatLng, TERRITORY_ARENA, TILE_SIZE } = await import('@caelestis/shared')
  const left = TERRITORY_ARENA.tileX * TILE_SIZE
  const top = TERRITORY_ARENA.tileY * TILE_SIZE
  const map = {
    getCanvas: () => ({ clientWidth: 1_000, clientHeight: 1_000 }),
    unproject: ([x, y]: [number, number]) => canvasPixelToLatLng({ x: left + x, y: top + y }),
    getCenter: () => canvasPixelToLatLng({ x: left + view.centre.x, y: top + view.centre.y }),
    triggerRepaint: () => {},
    on: () => {},
    off: () => {},
  }
  return {
    ...(await importOriginal<typeof import('../src/map-handle.js')>()),
    getMap: () => map,
    onMapAttached: () => () => {},
  }
})

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  editor.opened = []
  editor.open = false
  editor.changed = []
  view.centre = { x: 500, y: 500 }
  network.snapshots = 0
  network.held = null
  ahead.ms = 0
  planner.walls = []
  vi.doUnmock('../src/presence-client.js')
  vi.clearAllTimers()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetModules()
  FakeWebSocket.instances = []
})

/** Blue, the lobby's team, holds the arena's top 300 rows. */
const BORDER = 300

/** Blue's map, holding `held` arena pixels too and without `cut` ones. */
const snapshot = async (
  held: readonly ArenaPixel[] = [],
  cut: readonly ArenaPixel[] = [],
): Promise<Uint8Array> => {
  const { size } = TERRITORY_ARENA
  const indices = new Uint8Array(size * size).fill(TRANSPARENT_INDEX)
  indices.fill(TERRITORY_TEAMS[0].colour, 0, BORDER * size)
  for (const { x, y } of held) indices[y * size + x] = TERRITORY_TEAMS[0].colour
  for (const { x, y } of cut) indices[y * size + x] = TRANSPARENT_INDEX
  return encodeIndexedPng(size, size, indices)
}

const lobby = (wall: readonly number[] | null, painters = 2) => ({
  id: 'run',
  team: 0,
  opener: 0,
  coordinator: null,
  host: SELF_SESSION,
  painters: 2,
  guards: 0,
  distribution: 'even',
  startsAt: null,
  staggerMs: 500,
  cut: 0,
  members: Array.from({ length: painters }, (_, index) => ({
    sessionId:
      index === 0 ? SELF_SESSION : index === 1 ? TEAMMATE : index.toString(16).padStart(16, 'd'),
    painter: index === 0 ? painter : { ...other, wplaceUserId: other.wplaceUserId + index },
    drafted: 0,
  })),
  wall,
  guardZones: [],
})

const card = () => {
  const element = document.getElementById('caelestis-capture-run') as
    | (HTMLElement & { model?: CaptureRunModel })
    | null
  if (element === null) throw new Error('Expected the capture card')
  return element
}
const intent = (detail: CaptureRunIntent) =>
  card().dispatchEvent(new CustomEvent('caelestis-capture-run-intent', { detail }))
const sent = (socket: FakeWebSocket, type: string) =>
  socket.sent.map((data) => JSON.parse(data)).filter((event) => event.type === type)

/** Arena pixels from one arena point to the next, along a row or column. */
const arena = (...corners: [number, number][]): ArenaPixel[] =>
  corners.flatMap(([x, y], index) => {
    const [nx, ny] = corners[index + 1] ?? [x, y]
    const steps = Math.max(Math.abs(nx - x), Math.abs(ny - y))
    const last = index === corners.length - 1 ? 1 : 0
    return Array.from({ length: steps + last }, (_, k) => ({
      x: x + Math.sign(nx - x) * k,
      y: y + Math.sign(ny - y) * k,
    }))
  })

/** The same path as world pixels, as flat coordinates. */
const world = (...corners: [number, number][]): number[] =>
  arena(...corners).flatMap((at) => {
    const pixel = arenaToWorld(at)
    return [pixel.x, pixel.y]
  })

/** A selection mask over `pixels`, as the editor hands one over. */
const selection = (pixels: readonly number[]) => {
  const xs = pixels.filter((_, at) => at % 2 === 0)
  const ys = pixels.filter((_, at) => at % 2 === 1)
  const rect = {
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs) + 1,
    h: Math.max(...ys) - Math.min(...ys) + 1,
  }
  const mask = new Uint8Array(rect.w * rect.h)
  for (let at = 0; at < pixels.length; at += 2)
    mask[((pixels[at + 1] as number) - rect.y) * rect.w + (pixels[at] as number) - rect.x] = 1
  return { rect, mask, count: pixels.length / 2 }
}

/** Decoding and simulating the whole arena twice is real work on a loaded machine. */
const ARENA_WORK_MS = 20_000

/** Until the planner offers the drawn wall, planned for what is on screen now. */
const planned = () =>
  vi.waitFor(
    () => expect(card().model?.proposals.some(({ own, planning }) => own && !planning)).toBe(true),
    { timeout: ARENA_WORK_MS, interval: 100 },
  )

/** A hook out of Blue's border, drawn bottom row first: 21 pixels around 9 by 5. */
const HOOK = world([110, BORDER], [110, BORDER + 5], [100, BORDER + 5], [100, BORDER])

/**
 * This tab hosting a lobby of `painters` on an event server, planning against Blue's border; one
 * advertising `capturePainters`, or one before 64 painters without it.
 */
const hosting = async (painters = 2, capturePainters?: number) => {
  const connected = await connectPresence({
    capture: 1,
    scope: 'report',
    ...(capturePainters === undefined ? {} : { capturePainters }),
  })
  dispose = connected.dispose
  const { socket } = connected
  network.png = await snapshot()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (!String(url).endsWith('/territory/snapshot')) return Response.json({ regions: [] })
      network.snapshots++
      await network.held
      return new Response(network.png.slice())
    }),
  )
  vi.setSystemTime(TERRITORY_EVENT.startsAt + 3_600_000)
  const { installCaptureRuns } = await import('../src/capture-runs.js')
  installCaptureRuns()
  socket.receive({ type: 'capture-runs', runs: [lobby(null, painters)] })
  await vi.advanceTimersByTimeAsync(0)
  return socket
}

/** Draw a wall in the editor and use it; it opens on `shapes` when there is one to redraw. */
const draw = async (pixels: readonly number[], shapes: RegionDocument = { items: [] }) => {
  intent({ type: 'draw-wall' })
  const opened = editor.opened.at(-1)
  if (opened === undefined) throw new Error('Expected the editor to open')
  await useWall(opened.host as ClaimCaptureHost, pixels, shapes)
  return opened
}

it("plans and locks in a drawn wall at the lobby's anchor inset", {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  expect(card().model?.anchorInset).toBe(3)
  // The host deepens it; the wall planned for 3 rows hides until the plan for 6 lands.
  intent({ type: 'set-anchor-inset', anchorInset: 6 })
  expect(sent(socket, 'capture-settings')).toEqual([{ type: 'capture-settings', anchorInset: 6 }])
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(null), anchorInset: 6 }] })
  expect(card().model?.anchorInset).toBe(6)
  expect(card().model?.proposals).toEqual([])
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  // The server checks the inset against the lobby's; guards box each end past its recess.
  expect(lock).toMatchObject({ anchorInset: 6, recess: [6, 6] })
  expect(lock.wall).toHaveLength(2 * (21 + 12))
  expect(lock.wall.slice(0, 12)).toEqual(world([100, BORDER - 6], [100, BORDER - 1]))
  expect(lock.wall.slice(-12)).toEqual(world([110, BORDER - 1], [110, BORDER - 6]))
})

it('locks in a drawn wall through capture-lock, cut into legs like a proposal', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  intent({ type: 'draw-wall' })
  const [opened] = editor.opened
  if (opened === undefined) throw new Error('Expected the editor to open')
  expect(opened.initial).toBeUndefined()
  const shapes: RegionDocument = { items: [] }
  // The editor has the map while the host draws.
  expect(document.getElementById('caelestis-capture-run')).toBeNull()
  await useWall(opened.host as ClaimCaptureHost, HOOK, shapes)
  // Decoding the snapshot takes real time, past the fake clock.
  await planned()
  expect(card().model?.proposals[0]).toEqual({
    id: 'drawn',
    label: 'Your wall into open ground',
    gained: 21 + 45,
    pixels: 21,
    needs: 0,
    own: true,
    refused: 0,
    detached: false,
    over: 0,
    spread: false,
    planning: false,
  })
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  // The mask reads row by row, so A is the hook's left end. Each end reaches three rows into
  // Blue's territory, deepest first at A and last at B.
  // With what it gains, so every member sees it through the countdown.
  expect(lock).toMatchObject({
    type: 'capture-lock',
    guardZones: [],
    recess: [3, 3],
    gained: 66,
    centre: 45,
  })
  expect(lock).not.toHaveProperty('spur')
  expect(lock.wall).toHaveLength(2 * (21 + 6))
  expect(lock.wall.slice(0, 6)).toEqual(world([100, BORDER - 3], [100, BORDER - 1]))
  expect(lock.wall.slice(-6)).toEqual(world([110, BORDER - 1], [110, BORDER - 3]))

  // The lobby cuts it like any wall: 27 pixels into a leg for each painter, both at once.
  socket.receive({ type: 'capture-runs', runs: [lobby(lock.wall)] })
  expect(card().model?.turns).toBe(1)
  expect(card().model?.members.map(({ length }) => length)).toEqual([14, 13])

  // Cancel proposed shape plans again with the drawn wall, and Redraw opens it as it was.
  socket.receive({ type: 'capture-runs', runs: [lobby(null)] })
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ id: 'drawn', own: true })
  intent({ type: 'draw-wall' })
  expect(editor.opened[1]?.initial).toBe(shapes)
})

/** A spur out of Blue's border and along, touching it at its start alone: 16 pixels. */
const SPUR = world([100, BORDER], [100, BORDER + 5], [110, BORDER + 5])

it('locks in a wall that touches the territory at one end as a spur, painted out from it', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  await draw(SPUR)
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ pixels: 16, refused: 0, detached: false })
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  // One recess, at A, so the wall pays for one inset; B's end is loose and holds none.
  expect(lock).toMatchObject({ recess: [3, 0], guardZones: [] })
  expect(lock).not.toHaveProperty('wall')
  expect(lock.spur).toEqual([...world([100, BORDER - 3], [100, BORDER - 1]), ...SPUR])

  // Its legs follow one another out from A, one step each.
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(null), spur: lock.spur }] })
  expect(card().model).toMatchObject({ locked: true, turns: 2, myTurn: 1 })
  expect(card().model?.members.map(({ length }) => length)).toEqual([10, 9])
})

it('refuses a drawn wall that touches the territory nowhere', {
  timeout: ARENA_WORK_MS,
}, async () => {
  await hosting()
  await draw(world([100, BORDER + 5], [110, BORDER + 5]))
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ detached: true, refused: 11 })
})

it('removes the drawn wall from the editor and its proposal row, and never unlocks', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  const drawn = () => card().model?.proposals.some(({ own }) => own)
  const closeEditor = () => {
    editor.open = false
    for (const listener of editor.changed) listener()
  }
  // From the editor, opened by Redraw: the drawing goes, and the next one starts blank.
  await draw(HOOK)
  await planned()
  intent({ type: 'draw-wall' })
  const redrawing = editor.opened.at(-1)
  if (redrawing === undefined) throw new Error('Expected the editor to open')
  ;(redrawing.host as ClaimCaptureHost).remove?.()
  closeEditor()
  expect(drawn()).toBe(false)
  intent({ type: 'draw-wall' })
  expect(editor.opened.at(-1)?.initial).toBeUndefined()
  closeEditor()

  // From its proposal row.
  await draw(HOOK)
  await planned()
  intent({ type: 'remove-wall' })
  expect(drawn()).toBe(false)

  // Once locked in, Cancel proposed shape brings its row back, and Remove wall clears it there.
  await draw(HOOK)
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  socket.receive({ type: 'capture-runs', runs: [lobby(lock.wall)] })
  intent({ type: 'unlock' })
  socket.receive({ type: 'capture-runs', runs: [lobby(null)] })
  await planned()
  intent({ type: 'remove-wall' })
  expect(drawn()).toBe(false)
  // Past the socket's send pacing: the one unlock is Cancel proposed shape's.
  await vi.advanceTimersByTimeAsync(5_000)
  expect(sent(socket, 'capture-unlock')).toEqual([{ type: 'capture-unlock' }])
})

it("won't lock in the last drawing's wall until the redrawn one is planned", {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  // Twice as wide: the old plan is still on screen the moment the host uses it.
  const wide = world([120, BORDER], [120, BORDER + 5], [100, BORDER + 5], [100, BORDER])
  await draw(wide)
  expect(card().model?.proposals[0]).toMatchObject({ id: 'drawn', planning: true })
  intent({ type: 'lock', id: 'drawn' })
  expect(sent(socket, 'capture-lock')).toEqual([])
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  expect(sent(socket, 'capture-lock')[0]?.wall).toHaveLength(2 * (31 + 6))
  // A teammate joining re-cuts the legs, so the plan for two painters can't lock in either.
  socket.receive({ type: 'capture-runs', runs: [lobby(null, 3)] })
  expect(card().model?.proposals[0]).toMatchObject({ planning: true })
})

it('says how far a drawn wall runs past what an older server takes, however many join', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // Seventeen painters have the charges for 977 pixels; a server before 64 painters takes 960.
  await hosting(17)
  await draw(world([100, BORDER], [100, BORDER + 480], [110, BORDER + 480], [110, BORDER]))
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ needs: 0, refused: 0, over: 17 })
})

it('locks in a drawn wall far past what a plan sizes, given the painters to carry it', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // Sixty-five painters have the charges for this 3,877-pixel wall.
  const socket = await hosting(65, 64)
  const deep = BORDER + 960
  await draw(
    world(
      [100, BORDER],
      [100, deep],
      [110, deep],
      [110, BORDER],
      [120, BORDER],
      [120, deep],
      [130, deep],
      [130, BORDER],
    ),
  )
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ pixels: 3_877 - 6, needs: 0, over: 0 })
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  expect(lock?.wall).toHaveLength(2 * 3_877)
})

it('keeps the drawn wall while the map is centred off the arena', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // Centred just past the arena's top edge, with most of the view still on it.
  view.centre = { x: 500, y: -50 }
  await hosting()
  await draw(HOOK)
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ id: 'drawn', gained: 21 + 45 })
})

it('plans a redraw saved while the map loads, and locks in nothing older', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // Only the lobby reads this clock; the socket keeps its own, so its pacing is untouched.
  vi.doMock('../src/presence-client.js', async (importOriginal) => {
    const original = await importOriginal<typeof import('../src/presence-client.js')>()
    return { ...original, localClock: () => original.localClock() + ahead.ms }
  })
  const socket = await hosting()
  const { captureItems } = await import('../src/capture-runs.js')
  await draw(HOOK)
  await planned()
  // Wplace refreshes its map: the next pass reads it again, and the answer is slow to come.
  let release = () => {}
  network.held = new Promise((done) => {
    release = done
  })
  ahead.ms = 6_000
  const fetched = network.snapshots
  await vi.advanceTimersByTimeAsync(600)
  expect(network.snapshots).toBe(fetched + 1)
  // The host saves a wider wall while that pass waits with the hook.
  const wide = world([120, BORDER], [120, BORDER + 5], [100, BORDER + 5], [100, BORDER])
  await draw(wide)
  // The hook's plan is stale: the card waits, and the map shows no outline of it.
  expect(card().model?.proposals[0]).toMatchObject({ planning: true })
  expect(captureItems()).toEqual([])
  release()
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  expect(sent(socket, 'capture-lock')).toHaveLength(1)
  expect(sent(socket, 'capture-lock')[0]?.wall).toHaveLength(2 * (31 + 6))
})

it('locks in nothing planned for a removed drawing once another replaces it', {
  timeout: ARENA_WORK_MS,
}, async () => {
  vi.doMock('../src/presence-client.js', async (importOriginal) => {
    const original = await importOriginal<typeof import('../src/presence-client.js')>()
    return { ...original, localClock: () => original.localClock() + ahead.ms }
  })
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  // Wplace refreshes its map, and the pass planning the hook waits on it.
  let release = () => {}
  network.held = new Promise((done) => {
    release = done
  })
  ahead.ms = 6_000
  const fetched = network.snapshots
  await vi.advanceTimersByTimeAsync(600)
  expect(network.snapshots).toBe(fetched + 1)
  // The host removes the hook and draws a wider wall before that pass returns.
  intent({ type: 'remove-wall' })
  await draw(world([120, BORDER], [120, BORDER + 5], [100, BORDER + 5], [100, BORDER]))
  release()
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  expect(sent(socket, 'capture-lock')).toHaveLength(1)
  expect(sent(socket, 'capture-lock')[0]?.wall).toHaveLength(2 * (31 + 6))
})

it('starts a countdown with no wall, its painters grouped by how far their drafts reach', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting(3)
  const third = (2).toString(16).padStart(16, 'd')
  // Planning settles first, so its message can't replace the one the start leaves.
  await vi.waitFor(() => expect(card().model?.message).toContain('No wall fits here'), {
    timeout: ARENA_WORK_MS,
    interval: 100,
  })
  // Until this tab sees every painter's draft, it can't tell who goes when.
  intent({ type: 'go' })
  await vi.waitFor(() => expect(card().model?.message).toContain("Can't see the drafts of"), {
    timeout: ARENA_WORK_MS,
    interval: 100,
  })
  expect(sent(socket, 'capture-go-free')).toEqual([{ type: 'capture-go-free', run: 'run', cut: 0 }])
  // The teammate drafts a row out of Blue's border; the third painter carries it on. This tab
  // drafted nothing, so it paints after both.
  const peer = (sessionId: string, wplaceUserId: number, pixels: readonly number[]) => ({
    sessionId,
    painter: { ...other, wplaceUserId },
    viewport: null,
    team: 0,
    draft: encodePresenceDraft(
      Array.from({ length: pixels.length / 2 }, (_, at) => ({
        x: pixels[2 * at] as number,
        y: pixels[2 * at + 1] as number,
      })),
    ),
  })
  socket.receive({
    type: 'presence-delta',
    online: 3,
    remove: [],
    upsert: [
      peer(TEAMMATE, other.wplaceUserId + 1, world([100, BORDER], [100, BORDER + 3])),
      peer(third, other.wplaceUserId + 2, world([100, BORDER + 4], [100, BORDER + 6])),
    ],
  })
  await vi.advanceTimersByTimeAsync(600)
  expect(card().model).toMatchObject({ locked: false, canStart: true })
  intent({ type: 'go' })
  await vi.waitFor(() => expect(sent(socket, 'capture-go-free')).toHaveLength(2), {
    timeout: ARENA_WORK_MS,
    interval: 100,
  })
  expect(sent(socket, 'capture-go-free')[1]).toEqual({
    type: 'capture-go-free',
    run: 'run',
    cut: 0,
    groups: [[TEAMMATE], [third]],
  })
  expect(sent(socket, 'capture-go')).toEqual([])

  // Started, every painter counts down to their own step.
  const startsAt = Date.now() + 10_000
  socket.receive({
    type: 'capture-runs',
    runs: [{ ...lobby(null, 3), startsAt, steps: [2, 0, 1] }],
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(card().model).toMatchObject({ phase: 'countdown', myTurn: 3, turns: 3 })
})

const HOOK_HELD = arena([110, BORDER], [110, BORDER + 5], [100, BORDER + 5], [100, BORDER])
/** What the hook closes: 9 by 5 inside it. */
const HOOK_CENTRE = Array.from({ length: 45 }, (_, at) => ({
  x: 101 + (at % 9),
  y: BORDER + Math.floor(at / 9),
}))
/** An enemy's channel through Blue, from the arena's edge to behind the hook. */
const CHANNEL = arena([105, 0], [105, BORDER - 1])
/** A hole Blue holds all around, which Wplace fills with or without the hook. */
const HOLE = [{ x: 500, y: 100 }]

/**
 * This tab's lobby with `drawn` locked in, the hook unless a case draws another, its centre noted
 * from a map that also holds `held` and lacks `cut`, from planning on with `planned`, and only
 * from lock-in otherwise; then, with `relock`, locked in again on it, and the countdown over. Returns the lock it sent, and how
 * to show the card Wplace's next map.
 */
const finished = async ({
  cut = [] as readonly ArenaPixel[],
  held = [] as readonly ArenaPixel[],
  drawn = HOOK,
  relock = false,
  planned: fromPlanning = false,
} = {}) => {
  const socket = await hosting()
  if (fromPlanning) {
    network.png = await snapshot(held, cut)
    await vi.advanceTimersByTimeAsync(5_000)
  }
  await draw(drawn)
  await planned()
  const gained = card().model?.proposals[0]?.gained
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  expect(lock.gained).toBe(gained)
  const { centre } = lock
  const wall = { ...lobby(lock.wall ?? null), ...(lock.spur ? { spur: lock.spur } : {}) }
  let locked = { ...wall, gained, centre }
  // Locked in: the tab reads the map for its leg, and notes the centre the wall closes, from
  // Wplace's next map, which it reads once its last read is old enough.
  network.png = await snapshot(held, cut)
  await vi.advanceTimersByTimeAsync(5_000)
  socket.receive({ type: 'capture-runs', runs: [locked] })
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(100)
      expect(sent(socket, 'capture-drafted').at(-1)?.drafted).toBe(3)
    },
    { timeout: ARENA_WORK_MS, interval: 100 },
  )
  // Locked in again on the same map: the new cut learns its centre from that same read.
  if (relock) {
    locked = { ...locked, cut: 1 }
    socket.receive({ type: 'capture-runs', runs: [locked] })
    await vi.waitFor(
      async () => {
        await vi.advanceTimersByTimeAsync(100)
        expect(sent(socket, 'capture-drafted').at(-1)?.cut).toBe(1)
      },
      { timeout: ARENA_WORK_MS, interval: 100 },
    )
  }
  // The closing leg was painted a while ago, on the server's clock, which this tab's matches;
  // nobody's paint has landed on Wplace's map yet.
  const now = Math.round(performance.timeOrigin + performance.now())
  socket.receive({ type: 'clock', sent: now, at: now })
  socket.receive({ type: 'capture-runs', runs: [{ ...locked, startsAt: now - 60_000 }] })
  await vi.advanceTimersByTimeAsync(0)
  expect(card().model).toMatchObject({ phase: 'done', gained })
  /** Wplace's next map, holding `holds` and with `taken` lost from Blue, as the card reads it. */
  const reads = async (
    holds: readonly ArenaPixel[],
    expected: CaptureRunModel['result'],
    taken: readonly ArenaPixel[] = [],
  ) => {
    network.png = await snapshot(holds, taken)
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(card().model?.result).toEqual(expected), {
      timeout: ARENA_WORK_MS,
      interval: 100,
    })
  }
  return { lock, reads }
}

it('reads the map once the countdown is over: whose leg is painted, then whether the centre filled', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const { reads } = await finished()
  // Only each recess, three rows inside Blue's border, is Blue's.
  await reads([], { missing: 21, unfilled: 45, leaks: false })
  expect(card().model?.members.map(({ painted }) => painted)).toEqual([3, 3])
  // Every painter painted: the hook is whole, its centre not filled yet.
  await reads(HOOK_HELD, { missing: 0, unfilled: 45, leaks: false })
  expect(card().model?.members.map(({ painted }) => painted)).toEqual([14, 13])
  // The enemy cuts behind it: the centre won't fill.
  await reads(HOOK_HELD, { missing: 0, unfilled: 45, leaks: true }, CHANNEL)
  // Filled, whatever else on the map waits for a fill.
  await reads([...HOOK_HELD, ...HOOK_CENTRE], { missing: 0, unfilled: 0, leaks: false }, HOLE)
})

it("counts only the hook's own centre when a hole already waits for a fill at lock-in", {
  timeout: ARENA_WORK_MS,
}, async () => {
  const { reads } = await finished({ cut: HOLE })
  await reads([...HOOK_HELD, ...HOOK_CENTRE], { missing: 0, unfilled: 0, leaks: false }, HOLE)
})

it("doesn't know the centre when the border behind the hook was already cut before the start", {
  timeout: ARENA_WORK_MS,
}, async () => {
  const { reads } = await finished({ cut: CHANNEL })
  // Painted whole, the hook closes nothing the card can count: it says only that the wall closed.
  await reads(HOOK_HELD, { missing: 0, unfilled: null, leaks: false }, CHANNEL)
})

it('captures a spur that gains only its own pixels once the team holds them all', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // It closes nothing, so its centre is known to be empty rather than unknown.
  const { reads } = await finished({ drawn: SPUR })
  await reads(arena([100, BORDER], [100, BORDER + 5], [110, BORDER + 5]), {
    missing: 0,
    unfilled: 0,
    leaks: false,
  })
})

it('learns the centre again for a wall locked in again on the same map', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const { reads } = await finished({ relock: true })
  await reads(HOOK_HELD, { missing: 0, unfilled: 45, leaks: false })
})

it('locks in the centre the plan encloses, though an island the map loses cancels its gain', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  // Blue holds 45 pixels cut off from its home, which any fill drops: as many as the hook closes.
  network.png = await snapshot(
    Array.from({ length: 45 }, (_, at) => ({ x: 800 + (at % 9), y: 900 + Math.floor(at / 9) })),
  )
  await vi.advanceTimersByTimeAsync(5_000)
  await draw(HOOK)
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  expect(sent(socket, 'capture-lock')[0]).toMatchObject({ gained: 21, centre: 45 })
})

it('locks in a spur with no centre though a pocket elsewhere waits for a fill, then captures it', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // A hole Blue holds all around, which Wplace fills with or without the spur, and an island
  // cut off from Blue's home, which any fill drops.
  const { lock, reads } = await finished({
    cut: HOLE,
    held: [{ x: 800, y: 900 }],
    drawn: SPUR,
    planned: true,
  })
  expect(lock).toMatchObject({ centre: 0 })
  await reads(arena([100, BORDER], [100, BORDER + 5], [110, BORDER + 5]), {
    missing: 0,
    unfilled: 0,
    leaks: false,
  })
})
