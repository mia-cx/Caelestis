import {
  arenaToWorld,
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
// The planner's own walls are its tests' concern; here it finds none, so only the drawn one shows.
vi.mock('@caelestis/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@caelestis/shared')>()),
  borderBoxPlanner: () => [],
}))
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
// A map looking at the arena, so the capture card shows.
vi.mock('../src/map-handle.js', async (importOriginal) => {
  const { canvasPixelToLatLng, TERRITORY_ARENA, TILE_SIZE } = await import('@caelestis/shared')
  const left = TERRITORY_ARENA.tileX * TILE_SIZE
  const top = TERRITORY_ARENA.tileY * TILE_SIZE
  const map = {
    getCanvas: () => ({ clientWidth: 1_000, clientHeight: 1_000 }),
    unproject: ([x, y]: [number, number]) => canvasPixelToLatLng({ x: left + x, y: top + y }),
    getCenter: () => canvasPixelToLatLng({ x: left + 500, y: top + 500 }),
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

const lobby = (wall: readonly number[] | null) => ({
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
  members: [SELF_SESSION, TEAMMATE].map((sessionId, index) => ({
    sessionId,
    painter: index === 0 ? painter : other,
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

/** World pixels from one arena point to the next, along a row or column, as flat coordinates. */
const world = (...corners: [number, number][]): number[] =>
  corners.flatMap(([x, y], index) => {
    const [nx, ny] = corners[index + 1] ?? [x, y]
    const steps = Math.max(Math.abs(nx - x), Math.abs(ny - y))
    const last = index === corners.length - 1 ? 1 : 0
    return Array.from({ length: steps + last }, (_, k) => {
      const pixel = arenaToWorld({ x: x + Math.sign(nx - x) * k, y: y + Math.sign(ny - y) * k })
      return [pixel.x, pixel.y]
    }).flat()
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

/** Until the planner offers the drawn wall. */
const planned = () =>
  vi.waitFor(() => expect(card().model?.proposals.some(({ own }) => own)).toBe(true), {
    timeout: 20_000,
    interval: 100,
  })

/** Decoding and simulating the whole arena twice is real work on a loaded machine. */
const ARENA_WORK_MS = 20_000

it('locks in a drawn wall through capture-lock, cut into legs like a proposal', {
  timeout: ARENA_WORK_MS,
}, async () => {
  const connected = await connectPresence({ capture: 1, scope: 'report' })
  dispose = connected.dispose
  const { socket } = connected
  const png = await snapshot()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url).endsWith('/territory/snapshot')
        ? new Response(png.slice())
        : Response.json({ regions: [] }),
    ),
  )
  vi.setSystemTime(TERRITORY_EVENT.startsAt + 3_600_000)
  const { installCaptureRuns } = await import('../src/capture-runs.js')
  installCaptureRuns()
  socket.receive({ type: 'capture-runs', runs: [lobby(null)] })
  await vi.advanceTimersByTimeAsync(0)

  intent({ type: 'draw-wall' })
  const [opened] = editor.opened
  if (opened === undefined) throw new Error('Expected the editor to open')
  expect(opened.initial).toBeUndefined()
  // A hook out of Blue's border, drawn bottom row first: 21 pixels around 9 by 5.
  const hook = world([110, BORDER], [110, BORDER + 5], [100, BORDER + 5], [100, BORDER])
  const shapes: RegionDocument = { items: [] }
  // The editor has the map while the host draws.
  expect(document.getElementById('caelestis-capture-run')).toBeNull()
  await useWall(opened.host as ClaimCaptureHost, hook, shapes)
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
  })
  intent({ type: 'lock', id: 'drawn' })
  const [lock] = sent(socket, 'capture-lock')
  // The mask reads row by row, so A is the hook's left end. Each end reaches three rows into
  // Blue's territory, deepest first at A and last at B.
  expect(lock).toMatchObject({ type: 'capture-lock', guardZones: [] })
  expect(lock.wall).toHaveLength(2 * (21 + 6))
  expect(lock.wall.slice(0, 6)).toEqual(world([100, BORDER - 3], [100, BORDER - 1]))
  expect(lock.wall.slice(-6)).toEqual(world([110, BORDER - 1], [110, BORDER - 3]))

  // The lobby cuts it like any wall: 27 pixels into a leg for each painter.
  socket.receive({ type: 'capture-runs', runs: [lobby(lock.wall)] })
  expect(card().model?.members.map(({ length }) => length)).toEqual([14, 13])

  // Cancel proposed shape plans again with the drawn wall, and Redraw opens it as it was.
  socket.receive({ type: 'capture-runs', runs: [lobby(null)] })
  await planned()
  expect(card().model?.proposals[0]).toMatchObject({ id: 'drawn', own: true })
  intent({ type: 'draw-wall' })
  expect(editor.opened[1]?.initial).toBe(shapes)
})
