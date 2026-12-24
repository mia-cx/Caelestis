import {
  encodeIndexedPng,
  millis,
  PALETTE_RGB,
  type PixelBounds,
  type Template,
  TILE_SIZE,
  TRANSPARENT_INDEX,
  timelapseCaptureRect,
  WORLD_PIXELS,
} from '@caelestis/shared'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { type CanvasHistory, historyBounds, renderTemplateHistory } from './history.js'

const canvas = (colour: number) => new Uint8Array(TILE_SIZE * TILE_SIZE).fill(colour)

const template: Template = {
  id: 'mural',
  nodeId: null,
  name: 'Mural',
  version: 'v2',
  bbox: { minX: 400, minY: 400, maxX: 432, maxY: 418 },
  totalPixels: 1,
  chunks: [{ tile: '0/0', hash: 'art' }],
  published: true,
  finished: false,
  finishedAt: null,
  timelapseFrozen: false,
  createdAt: millis(5_000),
  updatedAt: millis(5_000),
}

/** Blank until 2 s, colour 1 until 6 s, then colour 2; recorded from 4 s to 10 s. */
const history: CanvasHistory = {
  season: 0,
  recorded: async () => ({ from: 4_000, until: 10_000 }),
  tile: async (_tile, at) => (at < 2_000 ? null : canvas(at < 6_000 ? 1 : 2)),
  requests: async () => 1,
}

/** A backend with an import that starts at `importedFrom`, and a live picture in colour 3. */
const backend =
  (importedFrom: number | null, live = true) =>
  async (path: string): Promise<Response> => {
    if (path === 'archive/templates/mural?version=v2')
      return Response.json({
        samples: importedFrom === null ? [] : [{ at: importedFrom / 1_000 }],
        frames: [],
      })
    if (path === 'canvas/0/0?season=0' && live)
      return new Response(new Uint8Array(await encodeIndexedPng(1_000, 1_000, canvas(3))))
    if (path === 'chunks/art')
      return new Response(
        new Uint8Array(await encodeIndexedPng(32, 18, new Uint8Array(32 * 18).fill(4))),
      )
    throw new Error(`${path}: HTTP 502`)
  }

const render = async (options: Partial<Parameters<typeof renderTemplateHistory>[0]>) => {
  const gif = await renderTemplateHistory({
    template,
    season: 0,
    read: backend(null),
    history,
    ...options,
  })
  if (gif === null) throw new Error('Expected a GIF')
  const image = sharp(gif, { animated: true })
  const { width, pageHeight = 0, delay = [] } = await image.metadata()
  const pixels = await image.removeAlpha().raw().toBuffer()
  const at = (frame: number, x: number, y: number) => {
    const offset = ((frame * pageHeight + y) * width + x) * 3
    return [...pixels.subarray(offset, offset + 3)]
  }
  return {
    size: [width, pageHeight],
    delay,
    /** The canvas at the centre of each frame. */
    colours: delay.map((_, frame) => at(frame, 320, 180)),
    /** Whether the label's part naming Wplace Daily Archives covers the first frame. */
    creditsDailyArchives: at(0, 259, 345).every((channel) => channel > 200),
    creditsMuseum: at(0, 88, 345).every((channel) => channel > 200),
  }
}

const [blank, first, second, now, art] = [
  [27, 27, 32],
  ...[1, 2, 3, 4].map((index) => PALETTE_RGB[index]),
]

describe('a template share GIF', () => {
  it('plays the canvas from its creation for ten seconds, then holds the live picture for five', async () => {
    const { size, delay, colours, creditsMuseum, creditsDailyArchives } = await render({})
    expect(size).toEqual([640, 360])
    expect(colours).toEqual([first, second, now])
    expect(delay.at(-1)).toBe(5_000)
    expect(delay.reduce((sum, ms) => sum + ms, 0)).toBe(15_000)
    expect([creditsMuseum, creditsDailyArchives]).toEqual([true, false])
  })

  it('starts where imported history does, and credits who took those snapshots', async () => {
    const { colours, creditsDailyArchives } = await render({ read: backend(1_000) })
    // Colour 1 lasted seconds of the years up to now, too short for a frame of its own.
    expect(colours).toEqual([blank, second, now])
    expect(creditsDailyArchives).toBe(true)
  })

  it('ends on the newest recorded canvas when Wplace gives no live picture', async () => {
    expect((await render({ read: backend(null, false) })).colours.at(-1)).toEqual(second)
  })

  it('ends a finished template as it was then, even before the archive reaches that time', async () => {
    const finished = { ...template, finished: true }
    const then = await render({ template: { ...finished, finishedAt: millis(5_900) } })
    expect(then.colours).toEqual([first, first])
    const justNow = await render({ template: { ...finished, finishedAt: millis(11_000) } })
    expect(justNow.colours.at(-1)).toEqual(second)
  })

  it('ends on the recording throughout when it also shows where the artwork used to be', async () => {
    const areas = [{ minX: 500, minY: 400, maxX: 532, maxY: 418 }]
    const read = async (path: string) =>
      path.startsWith('archive/')
        ? Response.json({ samples: [], frames: [], areas })
        : backend(null)(path)
    expect((await render({ read })).colours.at(-1)).toEqual(second)
  })

  it.each([
    ['nobody has painted yet', null],
    ['the archive knows as blank throughout', canvas(TRANSPARENT_INDEX)],
  ])('shows the artwork on a view that %s', async (_case, recorded) => {
    const blankLive = await encodeIndexedPng(1_000, 1_000, canvas(TRANSPARENT_INDEX))
    const read = async (path: string) =>
      path.startsWith('canvas/') ? new Response(new Uint8Array(blankLive)) : backend(null)(path)
    const { colours } = await render({ read, history: { ...history, tile: async () => recorded } })
    expect(new Set(colours.map(String))).toEqual(new Set([String(art)]))
  })

  it('opens on new artwork rather than on the empty map it was painted over', async () => {
    const empty = { ...history, tile: async () => canvas(TRANSPARENT_INDEX) }
    const { colours, delay } = await render({ history: empty })
    expect(colours).toEqual([now])
    expect(delay).toEqual([5_000])
  })

  it('plays fewer moments, not none, when they would take too many requests', async () => {
    const read = new Set<number>()
    const costly: CanvasHistory = {
      ...history,
      tile: (tile, at) => {
        read.add(at)
        return history.tile(tile, at)
      },
      requests: async (_tile, times) => times.length * 250,
    }
    const finished = { ...template, finished: true, finishedAt: millis(9_000) }
    const { colours } = await render({ template: finished, history: costly })
    expect(colours).toEqual([first, second, second])
    expect(read.size).toBeLessThanOrEqual(20)
    expect(read.size).toBeGreaterThan(2)
  })

  it('shows the artwork alone in a season the archive does not cover', async () => {
    const unread = async () => Promise.reject(new Error('The archive has nothing to say here'))
    const { colours } = await render({
      season: 1,
      history: { season: 0, recorded: unread, tile: unread, requests: unread },
    })
    expect(new Set(colours.map(String))).toEqual(new Set([String(art)]))
  })
})

describe('the area a share GIF covers', () => {
  const at = (minX: number, minY: number): PixelBounds => ({
    minX,
    minY,
    maxX: minX + 100,
    maxY: minY + 50,
  })
  it.each([
    ['the artwork alone', at(5_000, 5_000), [], [5_000, 100]],
    ['where the artwork used to be', at(5_000, 5_000), [at(4_000, 5_000)], [4_000, 1_100]],
    [
      'both sides of the seam',
      at(10, 5_000),
      [at(WORLD_PIXELS - 200, 5_000)],
      [WORLD_PIXELS - 200, 310],
    ],
    [
      'only the artwork when it moved across the world',
      at(5_000, 5_000),
      [at(900_000, 5_000)],
      [5_000, 100],
    ],
  ])('is %s', (_case, bbox, areas, [x, width]) => {
    const rect = timelapseCaptureRect(historyBounds(bbox, areas))
    expect([rect.x, rect.width]).toEqual([x, width])
  })
})
