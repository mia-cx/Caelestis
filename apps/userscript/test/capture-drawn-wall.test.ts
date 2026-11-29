import {
  type ArenaPixel,
  arenaToWorld,
  type CaptureRequest,
  encodeIndexedPng,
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
const network = vi.hoisted(() => ({ snapshots: 0, held: null as Promise<void> | null }))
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

const snapshot = async (): Promise<Uint8Array> => {
  const { size } = TERRITORY_ARENA
  const indices = new Uint8Array(size * size).fill(TRANSPARENT_INDEX)
  indices.fill(TERRITORY_TEAMS[0].colour, 0, BORDER * size)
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

/** This tab hosting a lobby of `painters` on an event server, planning against Blue's border. */
const hosting = async (painters = 2) => {
  const connected = await connectPresence({ capture: 1, scope: 'report' })
  dispose = connected.dispose
  const { socket } = connected
  const png = await snapshot()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (!String(url).endsWith('/territory/snapshot')) return Response.json({ regions: [] })
      network.snapshots++
      await network.held
      return new Response(png.slice())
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
  expect(lock).toMatchObject({ type: 'capture-lock', guardZones: [], recess: [3, 3] })
  expect(lock).not.toHaveProperty('spur')
  expect(lock.wall).toHaveLength(2 * (21 + 6))
  expect(lock.wall.slice(0, 6)).toEqual(world([100, BORDER - 3], [100, BORDER - 1]))
  expect(lock.wall.slice(-6)).toEqual(world([110, BORDER - 1], [110, BORDER - 3]))

  // The lobby cuts it like any wall: 27 pixels into a leg for each painter, both at once.
  socket.receive({ type: 'capture-runs', runs: [lobby(lock.wall)] })
  expect(card().model).toMatchObject({ turns: 1, lockedOwn: true })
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
  expect(card().model).toMatchObject({ locked: true, lockedOwn: true, turns: 2, myTurn: 1 })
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

it('removes the drawn wall from the editor, the proposals, and a locked lobby', {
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
  expect(sent(socket, 'capture-unlock')).toEqual([])

  // Locked in: back to choosing, as Cancel proposed shape does, with the drawing gone.
  await draw(HOOK)
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(lock.wall), cut: 1 }] })
  intent({ type: 'remove-wall' })
  expect(sent(socket, 'capture-unlock')).toEqual([{ type: 'capture-unlock', cut: 1 }])
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(null), cut: 2 }] })
  await vi.advanceTimersByTimeAsync(600)
  expect(drawn()).toBe(false)
})

it('unlocks a drawn wall removed before its lock-in comes back', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  // The lock-in hasn't come back, so the lobby still shows the proposal: the unlock waits for it.
  intent({ type: 'remove-wall' })
  expect(sent(socket, 'capture-unlock')).toEqual([])
  const [lock] = sent(socket, 'capture-lock')
  const locked = { ...lobby(lock.wall), cut: 1 }
  socket.receive({ type: 'capture-runs', runs: [locked] })
  // Once per cut, however many updates show it.
  socket.receive({ type: 'capture-runs', runs: [locked] })
  expect(sent(socket, 'capture-unlock')).toEqual([{ type: 'capture-unlock', cut: 1 }])
})

it('unlocks nothing but the drawing’s own lock-in when the drawn wall is removed', {
  timeout: ARENA_WORK_MS,
}, async () => {
  planner.walls = [arena([210, BORDER], [210, BORDER + 5], [200, BORDER + 5], [200, BORDER])]
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  const proposal = card().model?.proposals.find(({ own }) => !own)?.id
  if (proposal === undefined) throw new Error('Expected the planner’s wall')
  // Lock in the drawing, then the planner's wall, and remove the drawing once only the first has
  // come back, while the server already holds the planner's wall.
  intent({ type: 'lock', id: 'drawn' })
  intent({ type: 'lock', id: proposal })
  // Past the socket's send pacing, which holds back events sent in a burst.
  await vi.advanceTimersByTimeAsync(5_000)
  const [drawing, planners] = sent(socket, 'capture-lock')
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(drawing.wall), cut: 1 }] })
  intent({ type: 'remove-wall' })
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(planners.wall), cut: 2 }] })
  await vi.advanceTimersByTimeAsync(5_000)
  // Scoped to the drawing's cut, which the server has moved past: the planner's wall stands.
  expect(sent(socket, 'capture-unlock')).toEqual([{ type: 'capture-unlock', cut: 1 }])

  // Once the drawing locks in again, a wall locked in by someone else since stands too.
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(null), cut: 3 }] })
  await draw(HOOK)
  await planned()
  intent({ type: 'lock', id: 'drawn' })
  const elsewhere = world([300, BORDER - 1], [310, BORDER - 1])
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(elsewhere), cut: 4 }] })
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(null), cut: 5 }] })
  intent({ type: 'remove-wall' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(sent(socket, 'capture-lock')).toHaveLength(3)
  expect(sent(socket, 'capture-unlock')).toHaveLength(1)
})

it('removes the drawn wall the lobby kept when a later lock-in from this tab was refused', {
  timeout: ARENA_WORK_MS,
}, async () => {
  planner.walls = [arena([210, BORDER], [210, BORDER + 5], [200, BORDER + 5], [200, BORDER])]
  const socket = await hosting()
  await draw(HOOK)
  await planned()
  const proposal = card().model?.proposals.find(({ own }) => !own)?.id
  if (proposal === undefined) throw new Error('Expected the planner’s wall')
  intent({ type: 'lock', id: 'drawn' })
  intent({ type: 'lock', id: proposal })
  await vi.advanceTimersByTimeAsync(5_000)
  // The server locks in the drawing and refuses the planner's wall, which no longer fits.
  const [drawing] = sent(socket, 'capture-lock')
  socket.receive({ type: 'capture-runs', runs: [{ ...lobby(drawing.wall), cut: 1 }] })
  expect(card().model?.lockedOwn).toBe(true)
  intent({ type: 'remove-wall' })
  expect(sent(socket, 'capture-unlock')).toEqual([{ type: 'capture-unlock', cut: 1 }])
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

it('says how far a drawn wall runs past what a lock-in carries, however many join', {
  timeout: ARENA_WORK_MS,
}, async () => {
  // Seventeen painters have the charges for 977 pixels; a lock-in carries 960.
  await hosting(17)
  await draw(world([100, BORDER], [100, BORDER + 480], [110, BORDER + 480], [110, BORDER]))
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ needs: 0, refused: 0, over: 17 })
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
