import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Cell } from '../demo/artwork.js'
import { Sky, TILE_SIZE, type View } from './sky.js'
import { GALAXIES, UNIVERSE } from './universe.js'

/** A tile as the fake canvas makes it: where it came from, its pixels, and whether it was closed. */
interface FakeTile {
  readonly from: 'built' | 'fetched'
  readonly data?: Uint8ClampedArray
  closed: boolean
  close(): void
}
const tile = (from: FakeTile['from'], data?: Uint8ClampedArray): FakeTile => ({
  from,
  data,
  closed: false,
  close() {
    this.closed = true
  },
})

class FakeImageData {
  constructor(readonly data: Uint8ClampedArray) {}
}
class FakeCanvas {
  private data?: Uint8ClampedArray
  getContext() {
    return { putImageData: (image: FakeImageData) => (this.data = image.data) }
  }
  transferToImageBitmap() {
    return tile('built', this.data)
  }
}

/** Milliseconds `performance.now` moves on each call: 0 builds every tile, 100 builds none. */
let tick = 0
/** Shipped tile responses held back, to arrive when a test says. */
let held: (() => void)[] = []
let holdShipped = false

beforeEach(() => {
  let now = 0
  tick = 0
  held = []
  holdShipped = false
  vi.spyOn(performance, 'now').mockImplementation(() => (now += tick))
  vi.stubGlobal('OffscreenCanvas', FakeCanvas)
  vi.stubGlobal('ImageData', FakeImageData)
  vi.stubGlobal('createImageBitmap', async () => tile('fetched'))
  vi.stubGlobal('fetch', (url: string) => {
    const response = { ok: true, blob: async () => new Blob() }
    // The backdrop always arrives; other shipped levels wait when held.
    if (!holdShipped || url.startsWith('8/')) return Promise.resolve(response)
    return new Promise((resolve) => held.push(() => resolve(response)))
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const tileUrl = (_version: string, level: number, x: number, y: number) => `${level}/${x}/${y}`
/** Let every settled fetch and decode finish. */
const flush = () => new Promise((resolve) => setTimeout(resolve))

/** A canvas context that records what is drawn: each call's tile and source width, if cropped. */
function recorder(ratio: number) {
  const drawn: { tile: FakeTile; sourceWidth?: number }[] = []
  const ctx = {
    imageSmoothingEnabled: true,
    getTransform: () => ({ a: ratio }),
    drawImage: (image: FakeTile, ...rest: number[]) =>
      drawn.push({ tile: image, sourceWidth: rest.length === 8 ? rest[2] : undefined }),
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn }
}

/** A view of `width` × `height` CSS pixels at `cs` CSS pixels a cell, cell (x, y) at its top left. */
const viewAt = (x: number, y: number, cs: number, width = 320, height = 200): View => ({
  cs,
  ox: -x * cs,
  oy: -y * cs,
  width,
  height,
})
const whole = (view: View) => ({ x: 0, y: 0, width: view.width, height: view.height })
const everything = () => true
const noWhite = (cell: Cell) => cell.colour.toUpperCase() !== '#FFFFFF'

/** Somewhere in deep space, away from the home galaxy and the universe's edge. */
const DEEP = { x: UNIVERSE.x + 40_000, y: UNIVERSE.y + 40_000 }

test('a cold close view shows the backdrop for tiles eight levels finer before they build', async () => {
  const sky = new Sky([], tileUrl)
  // Half a CSS pixel a cell at twice the density: level 0, which is never shipped.
  const view = viewAt(DEEP.x, DEEP.y, 0.5, 64, 32)
  tick = 100
  sky.settleFar(view, 2, everything, '')
  await flush()

  const state = sky.settleFar(view, 2, everything, '')
  const { ctx, drawn } = recorder(2)
  sky.drawFar(ctx, view, whole(view), state)

  expect(state).toMatchObject({ level: 0, fresh: true })
  expect(drawn.length).toBeGreaterThan(0)
  for (const { sourceWidth } of drawn) expect(sourceWidth).toBeGreaterThan(0)
})

test('hiding a colour keeps the far view drawn until its filtered tiles swap in whole', () => {
  const sky = new Sky([])
  const view = viewAt(DEEP.x, DEEP.y, 1 / 40)
  const before = recorder(1)
  sky.drawFar(before.ctx, view, whole(view), sky.settleFar(view, 1, everything, ''))

  tick = 100
  const building = recorder(1)
  const waiting = sky.settleFar(view, 1, noWhite, 'white')
  sky.drawFar(building.ctx, view, whole(view), waiting)
  tick = 0
  const after = recorder(1)
  const swapped = sky.settleFar(view, 1, noWhite, 'white')
  sky.drawFar(after.ctx, view, whole(view), swapped)

  expect(before.drawn.length).toBeGreaterThan(0)
  expect(waiting.fresh).toBe(true)
  expect(building.drawn.map(({ tile }) => tile)).toEqual(before.drawn.map(({ tile }) => tile))
  expect(swapped).toMatchObject({ fresh: false })
  expect(swapped.key).not.toBe(waiting.key)
  expect(after.drawn).toHaveLength(before.drawn.length)
  for (const { tile } of after.drawn)
    expect(before.drawn.some((old) => old.tile === tile)).toBe(false)
  for (const { tile } of before.drawn) expect(tile.closed).toBe(true)
})

test('a zoom from a settled view finds the next three levels each way ready', () => {
  const sky = new Sky([])
  const cs = 0.249
  const view = viewAt(DEEP.x, DEEP.y, cs)
  const anchor = { x: 90, y: 150 }
  expect(sky.settleFar(view, 1, everything, '', anchor)).toMatchObject({ level: 2, fresh: false })
  tick = 100

  // Each level at the zoom where it first shows: a finer one just past its coarsest.
  const reached = [0.2501, 0.5001, 0.125, 0.0625, 0.03125].map((next) => {
    const zoomed = {
      ...view,
      cs: next,
      ox: anchor.x - ((anchor.x - view.ox) * next) / cs,
      oy: anchor.y - ((anchor.y - view.oy) * next) / cs,
    }
    const { level, fresh } = sky.settleFar(zoomed, 1, everything, '', anchor)
    return { level, ready: !fresh }
  })

  expect(reached).toEqual([1, 0, 3, 4, 5].map((level) => ({ level, ready: true })))
})

test.each([
  { past: 'into the next level', next: 1 / 120, level: 6 },
  { past: 'within its level', next: 1 / 62, level: 5 },
])(
  'a fast zoom out $past stands in at one resolution, not finer where the last view was',
  async ({ next, level }) => {
    // Each fetched tile remembers its level.
    vi.stubGlobal('fetch', (url: string) => {
      const response = { ok: true, blob: async () => new Blob([url]) }
      if (!holdShipped || url.startsWith('8/')) return Promise.resolve(response)
      return new Promise((resolve) => held.push(() => resolve(response)))
    })
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({
      ...tile('fetched'),
      level: (await blob.text()).split('/')[0],
    }))
    const sky = new Sky([], tileUrl)
    const cs = 1 / 40
    const view = viewAt(DEEP.x, DEEP.y, cs)
    const anchor = { x: 160, y: 100 }
    sky.settleFar(view, 1, everything, '', anchor)
    await flush()
    expect(sky.settleFar(view, 1, everything, '', anchor)).toMatchObject({ level: 5, fresh: false })
    await flush()

    // Out past the tiles made ready around the pointer, the rest still on their way.
    holdShipped = true
    const zoomed = {
      ...view,
      cs: next,
      ox: anchor.x - ((anchor.x - view.ox) * next) / cs,
      oy: anchor.y - ((anchor.y - view.oy) * next) / cs,
    }
    const state = sky.settleFar(zoomed, 1, everything, '', anchor)
    const { ctx, drawn } = recorder(1)
    sky.drawFar(ctx, zoomed, whole(zoomed), state)

    expect(state).toMatchObject({ level, fresh: true })
    expect(drawn.length).toBeGreaterThan(0)
    const levels = new Set(drawn.map(({ tile }) => (tile as FakeTile & { level: string }).level))
    expect(levels.size).toBe(1)
  },
)

test('a shipped tile arriving after a colour is hidden never shows', async () => {
  const sky = new Sky([], tileUrl)
  holdShipped = true
  const view = viewAt(DEEP.x, DEEP.y, 1 / 40)
  tick = 100
  sky.settleFar(view, 1, everything, '')
  await flush()
  tick = 0
  sky.settleFar(view, 1, noWhite, 'white')

  for (const arrive of held) arrive()
  await flush()
  const { ctx, drawn } = recorder(1)
  sky.drawFar(ctx, view, whole(view), sky.settleFar(view, 1, noWhite, 'white'))

  expect(held.length).toBeGreaterThan(0)
  expect(drawn.length).toBeGreaterThan(0)
  expect(drawn.filter(({ tile }) => tile.from === 'fetched')).toEqual([])
})

test('a tile built across frames comes out as one built at once', () => {
  const sky = new Sky([])
  const galaxy = GALAXIES[0]
  if (!galaxy) throw new Error('deep space has no galaxies')
  const level = 6
  const span = TILE_SIZE << level
  const tx = Math.floor(galaxy.x / span)
  const ty = Math.floor(galaxy.y / span)
  // A small view inside that one tile, at a zoom that draws level 6.
  const view = viewAt(tx * span + 10, ty * span + 10, 0.01, 10, 10)
  tick = 1

  let frames = 0
  let state = sky.settleFar(view, 1, noWhite, 'white')
  while (state.fresh && frames < 10_000) {
    frames++
    state = sky.settleFar(view, 1, noWhite, 'white')
  }
  const { ctx, drawn } = recorder(1)
  sky.drawFar(ctx, view, whole(view), state)

  expect(frames).toBeGreaterThan(1)
  expect(drawn.map(({ tile }) => tile.data)).toEqual([sky.pixels(level, tx, ty, noWhite)])
})

test('a second colour hidden before the first swaps in keeps the last whole view', () => {
  const sky = new Sky([])
  const view = viewAt(DEEP.x, DEEP.y, 1 / 40)
  const before = recorder(1)
  sky.drawFar(before.ctx, view, whole(view), sky.settleFar(view, 1, everything, ''))

  // White's tiles part-build over a few frames, then black goes too before white ever shows.
  tick = 1
  let partway = sky.settleFar(view, 1, noWhite, 'white')
  for (let frame = 0; frame < 40; frame++) partway = sky.settleFar(view, 1, noWhite, 'white')
  tick = 100
  const noBlack = (cell: Cell) => noWhite(cell) && cell.colour.toUpperCase() !== '#000000'
  const during = recorder(1)
  sky.drawFar(during.ctx, view, whole(view), sky.settleFar(view, 1, noBlack, 'white,black'))

  expect(partway.fresh).toBe(true)
  expect(during.drawn.map(({ tile }) => tile)).toEqual(before.drawn.map(({ tile }) => tile))
})
