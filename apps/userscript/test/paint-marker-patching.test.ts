import { WPLACE_PALETTE } from '@caelestis/shared'
import { DEFAULT_APPEARANCE } from '@caelestis/ui/elements'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarkList } from '../src/templates/mark-list.js'

vi.mock('../src/map-view.js', () => ({ repaint: () => {}, viewportCentre: () => null }))

/**
 * A painted pixel patches cached marker lists in place instead of rescanning the tile. Patching is
 * only right if the patched lists are exactly what a fresh scan would find, and the GPU copy holds
 * exactly the patched lists. Wplace's page (tile fetch, decode, canvas readback, paint endpoint) is
 * faked; capture, drafts, accepted paint, the mismatch cache and the marker renderer are real.
 */
const TILE = { x: 100, y: 200 }
const SIZE = 1_000
const SIDE = 40
const UNPAINTED = 255
const COLOURS = [1, 2, 3, 4, 5]

/** What the template wants at a tile-local pixel. */
const wantedAt = (x: number, y: number): number => 1 + ((x * 7 + y * 3) % 5)

/** The served tile: correct, wrong or blank in a fixed pattern, with every class present. */
const servedAt = (x: number, y: number): number => {
  const pattern = (x * 13 + y * 29) % 3
  return pattern === 0 ? wantedAt(x, y) : pattern === 1 ? 1 + (wantedAt(x, y) % 5) : UNPAINTED
}

interface FakeBitmap {
  readonly width: number
  readonly height: number
  readonly colours: Uint8Array
  close(): void
}

/** The fakes' tile format: each byte paints the next pixel that colour, 255 leaves it blank. */
const decode = async (source: Blob): Promise<FakeBitmap> => ({
  width: SIZE,
  height: SIZE,
  colours: new Uint8Array(await source.arrayBuffer()),
  close() {},
})

const OffscreenCanvasStub = class {
  getContext() {
    let drawn: FakeBitmap | undefined
    return {
      clearRect() {},
      drawImage(bitmap: FakeBitmap) {
        drawn = bitmap
      },
      getImageData: () => {
        const data = new Uint8ClampedArray(SIZE * SIZE * 4)
        drawn?.colours.forEach((colour, p) => {
          const rgb = WPLACE_PALETTE[colour]?.rgb
          if (rgb === undefined) return
          data.set(rgb, p * 4)
          data[p * 4 + 3] = 255
        })
        return { data }
      },
    }
  }
}

/** A tile drawn whole on the fakes' 2,000-pixel drawing buffer. */
const WHOLE_TILE = { x: 0, y: 0, width: 2_000, height: 2_000, pixelWidth: SIZE, pixelHeight: SIZE }

const STYLE = {
  marker: DEFAULT_APPEARANCE.mismatchMarker,
  colour: [1, 0, 1] as const,
  otherColour: null,
  otherOpacity: 1,
  selected: -1,
}

/** The marker's shape, which these lists and uploads never look at. */
const STAMPS = {
  point: () => ({
    fill: {} as WebGLTexture,
    outline: null,
    size: 4,
    sprite: false,
    bytes: 0,
  }),
}

/**
 * A WebGL2 context that keeps what the marker renderer uploads, so the GPU copy can be read back.
 *
 * Offers `WEBGL_multi_draw` as Chromium and Safari do, or not, as Firefox does not. Each run of a
 * multi-draw is recorded as its own draw; `calls` counts the calls the renderer made.
 */
const recordingGl = ({ multiDraw = true } = {}) => {
  const stored = new Map<object, Uint32Array>()
  const drawn: { readonly marks: Uint32Array; readonly first: number; readonly count: number }[] =
    []
  let bound: object | null = null
  const uploads = { whole: 0, calls: 0 }
  const record = (first: number, count: number) =>
    drawn.push({ marks: stored.get(bound as object) as Uint32Array, first, count })
  const calls: Record<string, unknown> = {
    getExtension: () =>
      multiDraw
        ? {
            multiDrawArraysWEBGL: (
              _mode: number,
              firsts: readonly number[],
              _firstsOffset: number,
              counts: readonly number[],
              _countsOffset: number,
              drawCount: number,
            ) => {
              uploads.calls++
              for (let run = 0; run < drawCount; run++)
                record(firsts[run] as number, counts[run] as number)
            },
          }
        : null,
    createBuffer: () => ({}),
    bindBuffer: (_target: number, buffer: object | null) => {
      bound = buffer
    },
    bufferData: (_target: number, data: Uint32Array) => {
      uploads.whole++
      stored.set(bound as object, data.slice())
    },
    bufferSubData: (
      _target: number,
      offset: number,
      data: Uint32Array,
      first: number,
      count: number,
    ) => {
      stored.get(bound as object)?.set(data.subarray(first, first + count), offset / 4)
    },
    drawArrays: (_mode: number, first: number, count: number) => {
      uploads.calls++
      record(first, count)
    },
    getShaderParameter: () => true,
    getProgramParameter: () => true,
  }
  const gl = new Proxy(calls, {
    get: (target, name) => {
      if (name in target) return target[name as string]
      if (name === 'drawingBufferWidth' || name === 'drawingBufferHeight') return 2_000
      if (name === 'canvas') return {}
      if (typeof name === 'string' && /^[A-Z_0-9]+$/.test(name)) return 1
      return () => ({})
    },
  }) as unknown as WebGL2RenderingContext
  /** The live marks the last frame's draws would put on screen, in row-major order. */
  const onScreen = (): number[] =>
    drawn
      .flatMap(({ marks, first, count }) => [...marks.subarray(first, first + count)])
      .filter((mark) => mark < 0x8000_0000)
      .sort((left, right) => (left & 0xf_ffff) - (right & 0xf_ffff))
  return { gl, drawn, onScreen, uploads }
}

const setup = async () => {
  vi.stubGlobal('navigator', { deviceMemory: 8 })
  vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub)
  vi.resetModules()
  const pageTaps = {
    ...(await import('../src/page-taps.js')),
    ...(await import('../src/tile-pixels.js')),
    ...(await import('../src/draft-pixels.js')),
    ...(await import('../src/paint-requests.js')),
  }
  const catalog = await import('../src/templates/catalog.js')
  const edits = await import('../src/templates/template-edits.js')
  const { installMismatchAccounting, pixelAccounting } = await import(
    '../src/templates/mismatch.js'
  )
  const { MarkerRenderer } = await import('../src/gl/marker-renderer.js')
  installMismatchAccounting()

  const served = new Uint8Array(SIZE * SIDE).fill(UNPAINTED)
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) served[y * SIZE + x] = servedAt(x, y)
  /** Wplace's backend: the tile, and a paint endpoint that accepts everything it is sent. */
  const backend = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/paint')) return new Response(served)
    const { tiles } = JSON.parse(String(init?.body)) as { tiles: { pixels: { x: number[] } }[] }
    return Response.json({ painted: tiles.reduce((sum, tile) => sum + tile.pixels.x.length, 0) })
  })
  const realm = {
    ...globalThis,
    Object,
    Request,
    URL,
    Response,
    ArrayBuffer,
    Blob,
    crypto: globalThis.crypto,
    fetch: backend,
    createImageBitmap: vi.fn(decode),
    HTMLCanvasElement: class {
      getContext(): null {
        return null
      }
    },
  } as unknown as Window & typeof globalThis
  pageTaps.install(realm)
  pageTaps.captureTilePixels(true)
  stopCapture = () => pageTaps.captureTilePixels(false)
  const tileResponse = await realm.fetch(
    `https://backend.wplace.live/files/s0/tiles/${TILE.x}/${TILE.y}.png`,
  )
  await realm.createImageBitmap(new realm.Blob([await tileResponse.arrayBuffer()]))
  await pageTaps.settledTileCaptures()

  const indices = new Uint8Array(SIDE * SIDE)
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) indices[y * SIDE + x] = wantedAt(x, y)
  let added = 0
  const addTemplate = async (): Promise<string> => {
    const id = `patching-${added++}`
    await edits.addLocalTemplate(
      {
        id,
        name: id,
        source: 'wplace',
        originX: TILE.x * SIZE,
        originY: TILE.y * SIZE,
        width: SIDE,
        height: SIDE,
        indices,
        moved: 0,
        opaque: SIDE * SIDE,
      },
      undefined,
      true,
    )
    // Unpainted pixels are shown too, so the markers are the merged list and are patched as one.
    await edits.setOwnsGroup(id, 'markers', true)
    await edits.setAppearance(id, { markUnpainted: true, unpaintedLimit: 1 })
    return id
  }
  const read = (id: string) => {
    const template = catalog.displayTemplates().find((candidate) => candidate.id === id)
    if (template === undefined) throw new Error(`no template ${id}`)
    const accounting = pixelAccounting.read(template)
    return pixelAccounting.frame(() => {
      const tile = accounting.tile(TILE)
      if (tile === null) throw new Error(`${id} has no answer`)
      return {
        tile,
        colours: COLOURS.map((colour) => accounting.unpainted(TILE, colour) as MarkList),
        progress: accounting.progress,
      }
    })
  }
  const lists = (answer: ReturnType<typeof read>) => ({
    mismatched: [...answer.tile.mismatched.values()],
    unpainted: [...answer.tile.unpainted.values()],
    markers: [...answer.tile.markers.values()],
    colours: answer.colours.map((list) => [...list.values()]),
    progress: answer.progress,
  })
  /** What a scan from nothing finds now, through a second, identical template. */
  const rescan = async () => {
    const id = await addTemplate()
    const fresh = lists(read(id))
    await edits.removeLocalTemplate(id)
    return fresh
  }

  const draft = new Uint8Array(SIZE * SIZE).fill(UNPAINTED)
  /** Native draft writes, one batch at a time, as Wplace's draft canvas reports them. */
  const drafts = (pixels: readonly (readonly [number, number, number])[]) => {
    for (const [x, y, colour] of pixels) draft[y * SIZE + x] = colour
    pageTaps.captureDraftPixels(TILE, draft.slice())
  }
  /** Submit pixels to the faked paint endpoint and wait for Caelestis to accept them. */
  const submit = async (pixels: readonly (readonly [number, number, number])[]) => {
    const accepted = new Promise<void>((resolve) => {
      const stop = pageTaps.onAcceptedPaint(() => {
        stop()
        resolve()
      })
    })
    await realm.fetch('https://backend.wplace.live/paint', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        season: 0,
        tiles: [
          {
            ...TILE,
            pixels: {
              x: pixels.map(([x]) => x),
              y: pixels.map(([, y]) => y),
              colors: pixels.map(([, , colour]) => colour),
            },
          },
        ],
      }),
    })
    await accepted
  }
  return { addTemplate, read, lists, rescan, drafts, submit, MarkerRenderer }
}

let stopCapture: (() => void) | undefined

afterEach(() => {
  stopCapture?.()
  stopCapture = undefined
  vi.unstubAllGlobals()
})

/** Every pixel of the template whose served state is `kind`, in a stable order. */
const pixelsWhere = (kind: 'correct' | 'wrong' | 'blank'): [number, number][] => {
  const found: [number, number][] = []
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const served = servedAt(x, y)
      const state = served === UNPAINTED ? 'blank' : served === wantedAt(x, y) ? 'correct' : 'wrong'
      if (state === kind) found.push([x, y])
    }
  }
  return found
}

const right = ([x, y]: [number, number]) => [x, y, wantedAt(x, y)] as const
const wrongColour = ([x, y]: [number, number]) => [x, y, 1 + ((wantedAt(x, y) + 1) % 5)] as const
const erased = ([x, y]: [number, number]) => [x, y, UNPAINTED] as const

it('keeps patched marker lists identical to a full rescan through paint, erase and accepted paint', async () => {
  // This checks list contents, not scheduling. Keep the scan budget available even if the test
  // process is descheduled mid-frame; a real elapsed budget correctly defers the first answer.
  vi.spyOn(performance, 'now').mockReturnValue(0)
  const { addTemplate, read, lists, rescan, drafts, submit, MarkerRenderer } = await setup()
  const id = await addTemplate()
  const patched = read(id)
  const { gl, drawn, onScreen } = recordingGl()
  const renderer = new MarkerRenderer(gl, STAMPS)
  const expectMatchesRescan = async (step: string) => {
    const answer = read(id)
    // Patching keeps the same lists; a rescan would have replaced them.
    expect(answer.tile.mismatched, step).toBe(patched.tile.mismatched)
    expect(answer.tile.markers, step).toBe(patched.tile.markers)
    expect(lists(answer), step).toEqual(await rescan())
    drawn.length = 0
    renderer.beginFrame()
    renderer.draw(WHOLE_TILE, [answer.tile.markers, ...answer.colours], STYLE, 1)
    renderer.endFrame()
    expect(onScreen(), step).toEqual(
      [answer.tile.markers, ...answer.colours]
        .flatMap((list) => [...list.values()])
        .sort((left, right) => (left & 0xf_ffff) - (right & 0xf_ffff)),
    )
  }
  await expectMatchesRescan('scanned')

  const wrong = pixelsWhere('wrong')
  const blank = pixelsWhere('blank')
  const correct = pixelsWhere('correct')
  // Every batch stays at or under the 32 pixels a tile patches before it rescans instead.
  drafts([...wrong.slice(0, 10).map(right), ...blank.slice(0, 10).map(right)])
  await expectMatchesRescan('fixed wrong and blank pixels')
  drafts([...blank.slice(10, 20).map(wrongColour), ...correct.slice(0, 10).map(wrongColour)])
  await expectMatchesRescan('painted the wrong colour on blank and correct pixels')
  drafts([...wrong.slice(0, 10), ...blank.slice(0, 20), ...correct.slice(0, 2)].map(erased))
  await expectMatchesRescan('erased the drafts again')

  // Enough small fixes to drop dead slots and fold appended marks back into one sorted run.
  for (let start = 0; start < blank.length; start += 30) {
    drafts(blank.slice(start, start + 30).map(right))
  }
  await expectMatchesRescan('fixed every blank pixel in small batches')

  // Accepted paint keeps counting after its draft is gone, until a newer tile read shows it.
  const submitted = wrong.slice(20, 30).map(right)
  drafts(submitted)
  await submit(submitted)
  drafts(wrong.slice(20, 30).map(erased))
  await expectMatchesRescan('accepted paint whose draft was cleared')
})

it('keeps patching the GPU copy of a list drawn every frame, however long the painting goes on', async () => {
  const { MarkerRenderer } = await import('../src/gl/marker-renderer.js')
  const { MarkList } = await import('../src/templates/mark-list.js')
  const { gl, onScreen, drawn, uploads } = recordingGl()
  const renderer = new MarkerRenderer(gl, STAMPS)
  const list = MarkList.of(
    Uint32Array.from({ length: 50_000 }, (_, at) => at),
    0,
  )
  const frame = () => {
    drawn.length = 0
    renderer.beginFrame()
    renderer.draw(WHOLE_TILE, [list], STYLE, 1)
    renderer.endFrame()
  }
  frame()
  // Fixing and undoing the same hundred pixels: thousands of changes, ten per frame.
  for (let change = 0; change < 5_000; change++) {
    const coordinate = change % 100
    if (list.has(coordinate)) list.remove(coordinate)
    else list.add(coordinate)
    if (change % 10 === 9) frame()
  }
  expect(uploads.whole).toBe(1)
  expect(onScreen()).toEqual([...list.values()])
})

describe('the marker budget', () => {
  const BUDGET = 16_384
  /** Every pixel of a tile marked: a million marks, built once, as no case changes them. */
  let dense: Promise<MarkList> | undefined
  const denseTile = () => {
    dense ??= import('../src/templates/mark-list.js').then(({ MarkList }) =>
      MarkList.of(
        Uint32Array.from(
          { length: SIZE * SIZE },
          (_, at) => (at % SIZE) | (Math.floor(at / SIZE) << 10),
        ),
        7,
      ),
    )
    return dense
  }
  const submit = async (
    list: MarkList,
    projection: typeof WHOLE_TILE,
    sampleRate: number,
    multiDraw = true,
  ): Promise<{ readonly submitted: number; readonly drawn: number[]; readonly calls: number }> => {
    const { MarkerRenderer, sampleThreshold } = await import('../src/gl/marker-renderer.js')
    const { markHash } = await import('../src/templates/mark-list.js')
    const { gl, onScreen, uploads } = recordingGl({ multiDraw })
    const submitted = new MarkerRenderer(gl, STAMPS).draw(projection, [list], STYLE, 1, sampleRate)
    // What the shader keeps of what was submitted: its hash test, as `markHash` mirrors it.
    const threshold = sampleThreshold(sampleRate)
    const drawn = onScreen().filter((mark) => markHash(mark & 0xf_ffff, list.seed) < threshold)
    return { submitted, drawn, calls: uploads.calls }
  }

  it('draws a dense tile in a call per row of blocks where there is no multi-draw', async () => {
    const list = await denseTile()
    const rate = BUDGET / list.live
    const blocks = await submit(list, WHOLE_TILE, rate)
    const rows = await submit(list, WHOLE_TILE, rate, false)
    expect(rows.drawn).toEqual(blocks.drawn)
    // A thousand-pixel tile is 32 rows of blocks.
    expect(rows.calls).toBeLessThanOrEqual(32)
  })

  it('never keeps a larger share than the rate asks for', async () => {
    const { sampleThreshold } = await import('../src/gl/marker-renderer.js')
    for (let rate = 0.000_01; rate < 1; rate *= 1.001)
      expect(sampleThreshold(rate) / 2 ** 22).toBeLessThanOrEqual(rate)
  })

  it('submits about the budget of a dense tile on screen, not every mark', async () => {
    const list = await denseTile()
    const { submitted } = await submit(list, WHOLE_TILE, BUDGET / list.live)
    expect(submitted).toBeGreaterThan(0.9 * BUDGET)
    expect(submitted).toBeLessThan(1.1 * BUDGET)
  })

  it('keeps marks painted since the scan to a bounded share of what is submitted', async () => {
    const { MarkList } = await import('../src/templates/mark-list.js')
    const { visibleListPoints, visibleSourceRect, markerSampleRate } = await import(
      '../src/gl/marker-density.js'
    )
    const coordinate = (at: number) => (at % SIZE) | (Math.floor(at / SIZE) << 10)
    const list = MarkList.of(
      Uint32Array.from({ length: 800_000 }, (_, at) => coordinate(at)),
      7,
    )
    // A hundred thousand new marks painted one at a time, with no rescan in between.
    for (let at = 800_000; at < 900_000; at++) list.add(coordinate(at))
    const budget = 4_096
    const visible = visibleListPoints(list, visibleSourceRect(WHOLE_TILE, 2_000, 2_000))
    const { submitted } = await submit(list, WHOLE_TILE, markerSampleRate(visible, budget))
    expect(submitted).toBeGreaterThan(0.9 * budget)
    expect(submitted).toBeLessThanOrEqual(1.1 * budget + 16_384)
  })

  it('bases the rate on what a clipped view submits, so a partial block cannot overrun it', async () => {
    const { visibleListPoints, visibleSourceRect, markerSampleRate } = await import(
      '../src/gl/marker-density.js'
    )
    const list = await denseTile()
    // The screen shows source pixels [31, 95) on both axes: 4,096 marks, inside nine 32-pixel
    // blocks that hold 9,216.
    const scale = 2_000 / 64
    const clipped = {
      ...WHOLE_TILE,
      x: -31 * scale,
      y: -31 * scale,
      width: SIZE * scale,
      height: SIZE * scale,
    }
    const budget = 4_096
    const counted = visibleListPoints(list, visibleSourceRect(clipped, 2_000, 2_000))
    const { submitted } = await submit(list, clipped, markerSampleRate(counted, budget))
    expect(submitted).toBeGreaterThan(0)
    expect(submitted).toBeLessThan(1.1 * budget)
  })

  it('submits only the blocks on screen when zoomed into a dense tile', async () => {
    const list = await denseTile()
    // Twenty screen pixels per tile pixel: the top-left 100 × 100 of the tile fills the screen,
    // fewer marks than the budget, so all of them are drawn.
    const zoomed = { ...WHOLE_TILE, width: 20 * SIZE, height: 20 * SIZE }
    const { submitted, drawn } = await submit(list, zoomed, 1)
    const visible = drawn.filter((mark) => (mark & 0x3ff) < 100 && mark >>> 10 < 100)
    expect(visible).toHaveLength(100 * 100)
    // The blocks that cover the view, not the tile's million marks.
    expect(submitted).toBeLessThan(2 * 100 * 100)
  })

  it('keeps the same pixels sampled when the list is rebuilt without one of them', async () => {
    const { MarkList } = await import('../src/templates/mark-list.js')
    const marks = Uint32Array.from({ length: 200_000 }, (_, at) => at)
    const rate = BUDGET / marks.length
    const before = (await submit(MarkList.of(marks, 0), WHOLE_TILE, rate)).drawn
    expect(before.length).toBeGreaterThan(BUDGET / 2)
    const removed = before[before.length >> 1] as number
    const rebuilt = MarkList.of(
      marks.filter((mark) => mark !== removed),
      0,
    )
    const after = (await submit(rebuilt, WHOLE_TILE, rate)).drawn
    expect(after).toEqual(before.filter((mark) => mark !== removed))
  })
})
