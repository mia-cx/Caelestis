/**
 * What is on WebGL2's canvas, which keeps its pixels from frame to frame: a mistake there
 * shows the wrong picture until something happens to draw over it. Runs the built player
 * (player-browser.ts) on a timelapse that is red all over, then blue, so a picture of two
 * colours shows two moments.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Player } from './player.ts'
import { canRun, openPlayerBrowser, type PlayerBrowser } from './player-browser.ts'

const RED_AT = 1_000_000
const BLUE_AT = 2_000_000

/** Whole pages of one colour, by bytes a sample and segment, written by `SegmentWriter`. */
const segment = (sample: 1 | 4, n: number) =>
  readFileSync(new URL(`./fixtures/two-moments/${sample}-${n}.wpts`, import.meta.url))

/** Timelapses by name: when each segment of theirs starts, and which colour it is. Every page
 * is the same. */
const TIMELAPSES: Record<string, { at: number; colour: number }[]> = {
  data: [
    { at: RED_AT, colour: 0 },
    { at: BLUE_AT, colour: 1 },
  ],
  red: [{ at: RED_AT, colour: 0 }],
  blue: [{ at: BLUE_AT, colour: 1 }],
}

/** The timelapses as directories. */
function serve(url: string) {
  const [, name = '', path = ''] = /^\/(\w+)\/(.*)$/.exec(url) ?? []
  const segments = TIMELAPSES[name]
  if (!segments) return undefined
  if (path === 'manifest.json') {
    return JSON.stringify({
      format: 3,
      palette: [
        [0, 0, 0, 0],
        [255, 0, 0, 255],
        [0, 0, 255, 255],
      ],
      start_ms: segments[0]?.at,
      // Playback stops at the end, where nothing flashes.
      end_ms: name === 'red' ? RED_AT : 2 * BLUE_AT,
      tiles: { x: [0, 2047], y: [0, 2047] },
      activity: { bucket_ms: 60_000, counts: [] },
      unwatched: [],
      journal_offset: 0,
    })
  }
  const [, level, file, n] = /^pages\/(\d+)\/.*\/(index\.json|(\d)\.seg)$/.exec(path) ?? []
  if (file === 'index.json') return JSON.stringify({ segments: segments.map(({ at }) => [at, at]) })
  const played = segments[Number(n)]
  return played && segment(level === '0' ? 1 : 4, played.colour)
}

type Pixel = [number, number, number]
type Scene = {
  sources?: string[]
  /** The canvas's size, in CSS pixels. */
  size?: [number, number]
  zoom?: number
  /** How long each shader takes to link, in milliseconds, in the order they are asked for, egui's
   * own first and then the map's; the last goes for the rest. Below 0, it never will. */
  links?: number[]
  /** Hands over the stage before the map is in. */
  early?: boolean
}
type Stage = {
  player: Player
  canvas: HTMLCanvasElement
  /** From now on, a shader takes this long to link, in milliseconds. */
  linkFor: (ms: number) => void
  /** The canvas's pixel at `x` and `y`, as shares of its sides. */
  pixel: (x: number, y: number) => Pixel
  /** Every colour on the canvas, as `r,g,b`. */
  colours: () => string[]
  /** Until `frames` more have been drawn, or could have been. */
  frames: (frames: number) => Promise<void>
  wait: (ms: number) => Promise<void>
}

/** Runs in the page: the player on the timelapse, its newest moment in view and loaded, a corner
 * between tiles in the middle. */
async function openStage(
  origin: string,
  load: (url: string) => Promise<unknown>,
  { sources = ['data'], size = [600, 400], zoom = 12, links = [0], early = false }: Scene,
): Promise<Stage> {
  // Browsers that link in the background say when they are done; this one is made to.
  const COMPLETION_STATUS = 0x91b1
  const context = WebGL2RenderingContext.prototype
  const { linkProgram, getProgramParameter, getSupportedExtensions, getExtension } = context
  const ready = new WeakMap<WebGLProgram, number>()
  let takes = links
  context.linkProgram = function (program) {
    const ms = takes[0] ?? 0
    ready.set(program, ms < 0 ? ms : performance.now() + ms)
    if (takes.length > 1) takes = takes.slice(1)
    linkProgram.call(this, program)
  }
  context.getProgramParameter = function (program, name) {
    if (name === this.LINK_STATUS && Number(ready.get(program)) < 0) return false
    if (name !== COMPLETION_STATUS) return getProgramParameter.call(this, program, name)
    return performance.now() >= (ready.get(program) ?? 0)
  }
  const NAME = 'KHR_parallel_shader_compile'
  context.getSupportedExtensions = function () {
    return [...new Set([...(getSupportedExtensions.call(this) ?? []), NAME])]
  }
  context.getExtension = function (this: WebGL2RenderingContext, name: string) {
    return name === NAME
      ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS }
      : getExtension.call(this, name as 'WEBGL_multi_draw')
  } as typeof getExtension

  const canvas = document.createElement('canvas')
  canvas.style.cssText = `position: fixed; left: 0; top: 0; width: ${size[0]}px; height: ${size[1]}px`
  document.body.append(canvas)
  const player: Player = (await load(`${origin}/player/wpa_player.js`)) as Player
  await player.default()
  player.setBar(false)
  // The corner of tiles (1036, 704) and (1037, 705), in Paris.
  const [x, y] = [1037 / 2048, 705 / 2048]
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
  player.flyTo(lat, x * 360 - 180, zoom, false)
  player.setLayers(undefined, 'week', 1, false, 1, false)
  let failure: string | undefined
  const at = sources.map((name) => `${origin}/${name}`)
  await player.start(canvas, at, [], (message) => (failure = message))
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const stage: Stage = {
    player,
    canvas,
    linkFor: (ms) => (takes = [ms]),
    pixel(x, y) {
      const gl = canvas.getContext('webgl2')
      const rgba = new Uint8Array(4)
      const [left, bottom] = [x * canvas.width, (1 - y) * canvas.height].map(Math.floor)
      gl?.readPixels(left ?? 0, bottom ?? 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0]
    },
    colours() {
      const gl = canvas.getContext('webgl2')
      const rgba = new Uint8Array(canvas.width * canvas.height * 4)
      gl?.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      const seen = new Set(new Uint32Array(rgba.buffer))
      return [...seen].map((c) => [c & 255, (c >> 8) & 255, (c >> 16) & 255].join())
    },
    async frames(frames) {
      for (let i = 0; i < frames; i++) await new Promise((next) => requestAnimationFrame(next))
    },
    wait,
  }
  const until = performance.now() + 20_000
  const shown = () => player.view()?.loading === false && stage.pixel(0.8, 0.3)[2] === 255
  while (early ? !player.view() : !shown()) {
    if (failure || performance.now() > until) throw new Error(failure ?? 'the map never loads')
    await wait(20)
  }
  return stage
}

/** `play` on a stage set for `scene`, as a function that stands on its own in the page. */
const onStage = <T>(
  play: (stage: Stage, red: number, blue: number) => Promise<T>,
  scene: Scene = {},
) =>
  new Function(
    'origin',
    'load',
    `return (${openStage})(origin, load, ${JSON.stringify(scene)}).then((stage) => (${play})(stage, ${RED_AT}, ${BLUE_AT}))`,
  ) as (origin: string, load: (url: string) => Promise<unknown>) => Promise<T>

const RED: Pixel = [255, 0, 0]
const BLUE: Pixel = [0, 0, 255]

describe.runIf(canRun)('on WebGL2', () => {
  let browser: PlayerBrowser
  beforeAll(async () => {
    browser = await openPlayerBrowser(serve)
  }, 30_000)
  afterAll(() => browser?.close())

  it('keeps the active side of Compare while the pinned side gets ready', async () => {
    const seen = await browser.run(
      onStage(async ({ player, linkFor, pixel, wait }, red) => {
        linkFor(500)
        player.compare(red, 0.5, true)
        await wait(250)
        const during = pixel(0.8, 0.3)
        await wait(1500)
        return { during, active: pixel(0.8, 0.3), pinned: pixel(0.2, 0.3) }
      }),
    )
    expect(seen).toEqual({ during: BLUE, active: BLUE, pinned: RED })
  }, 40_000)

  it("shows each side's own moment again once Compare's divider comes back from an edge", async () => {
    const seen = await browser.run(
      onStage(async ({ player, pixel, frames, wait }, red) => {
        const at = async (split: number) => {
          player.compare(red, split, true)
          await frames(4)
          return [pixel(0.01, 0.3), pixel(0.3, 0.3), pixel(0.7, 0.3), pixel(0.99, 0.3)]
        }
        await at(0.5)
        await wait(1500)
        const sides: Record<string, Pixel[]> = {}
        for (const split of [0.5, 0, 0.5, 1, 0.5, 0.02, 0, 0.02, 0.98, 1, 0.98]) {
          sides[`${Object.keys(sides).length}: ${split}`] = await at(split)
        }
        return sides
      }),
    )
    for (const [step, pixels] of Object.entries(seen)) {
      const split = Number(step.split(': ')[1])
      const expected = [0.01, 0.3, 0.7, 0.99].map((x) => (x < split ? RED : BLUE))
      expect({ [step]: pixels }).toEqual({ [step]: expected })
    }
  }, 40_000)

  it.each([
    ['others link', [0, 0, 0, 3000]],
    ['the one with everything links last', [0, 3500, 0]],
  ])(
    'has the grid and a flash right after opening, while %s',
    async (_, links) => {
      const seen = await browser.run(
        onStage(
          async ({ player, pixel, frames, wait }) => {
            await wait(200)
            player.setLayers(undefined, 'week', 1, true, 1, false)
            await frames(3)
            const grid = pixel(0.5, 0.5)
            player.setLayers(undefined, 'week', 1, false, 1, true)
            player.seek(1_800_000)
            await wait(280)
            player.setSpeed(1_000_000)
            player.setPlaying(true)
            // Neither red nor blue has any green: a flash is white.
            let green = 0
            for (let i = 0; i < 120 && green < 100; i++) {
              await frames(1)
              green = Math.max(green, pixel(0.8, 0.3)[1])
            }
            return { grid, green }
          },
          { links },
        ),
      )
      // Light lines over the blue, not the background in its place.
      expect(seen.grid).not.toEqual(BLUE)
      expect(seen.grid[2]).toBe(255)
      expect(seen.green).toBeGreaterThanOrEqual(100)
    },
    40_000,
  )

  it('loads, and holds playback, until the map can draw', async () => {
    const seen = await browser.run(
      onStage(
        async ({ player, colours, frames }) => {
          player.seek(1_800_000)
          player.setSpeed(500_000)
          player.setPlaying(true)
          await frames(3)
          const steps: string[] = []
          while (player.view()?.playing && !steps.at(-1)?.startsWith('0,0,255')) {
            const { clock, loading } = player.view() ?? {}
            const at = clock === 1_800_000 ? 'held' : 'on'
            const step = `${colours().join(' and ')} ${loading ? 'loading' : 'loaded'} ${at}`
            if (step !== steps.at(-1)) steps.push(step)
            await frames(1)
          }
          return steps
        },
        { links: [0, 1500], early: true },
      ),
    )
    const [before, ...after] = seen
    expect(before).toMatch(/ loading held$/)
    expect(before).not.toMatch(/255/)
    // Then from red into blue, as far as it is watched.
    expect(after.find((step) => step.endsWith(' on'))).toMatch(`${RED.join()} `)
    expect(after.at(-1)).toMatch(`${BLUE.join()} `)
  }, 40_000)

  it("says so when the map's shader won't link", async () => {
    const opened = browser.run(onStage(async () => 'opened', { links: [0, -1] }))
    await expect(opened).rejects.toThrow("The map can't draw here")
  }, 40_000)

  // Everything here goes for a machine that can't keep up, told so by `setSlow`.
  it('shows one moment at a time, seeking and playing', async () => {
    const seen = await browser.run(
      onStage(
        async ({ player, colours, frames }, red, blue) => {
          player.setSlow(true)
          const pictures: string[][] = []
          const watch = async (count: number) => {
            for (let i = 0; i < count; i++) {
              await frames(1)
              pictures.push(colours())
            }
          }
          for (let i = 0; i < 6; i++) {
            player.seek(i % 2 ? blue : red)
            await watch(6)
          }
          player.seek(red)
          await watch(10)
          player.setSpeed(5_000_000)
          player.setPlaying(true)
          await watch(40)
          const order = pictures.map((colours) => colours.join(' and '))
          return order.filter((picture, i) => picture !== order[i - 1])
        },
        { size: [1366, 692], zoom: 14 },
      ),
    )
    const [red, blue] = [RED.join(), BLUE.join()]
    expect(seen).toEqual([blue, red, blue, red, blue, red, blue, red, blue])
  }, 40_000)

  it('keeps the old picture until the next timelapse can draw, either way', async () => {
    const seen = await browser.run(
      onStage(
        async ({ player, colours, frames }, red, blue) => {
          player.setSlow(true)
          const pictures: string[] = []
          for (const t of [red, blue, red, blue]) {
            player.seek(t)
            for (let i = 0; i < 45; i++) {
              await frames(1)
              pictures.push(colours().join(' and '))
            }
          }
          return pictures.filter((picture, i) => picture !== pictures[i - 1])
        },
        { sources: ['red', 'blue'], size: [1366, 692], zoom: 14 },
      ),
    )
    const [red, blue] = [RED.join(), BLUE.join()]
    expect(seen).toEqual([blue, red, blue, red, blue])
  }, 40_000)

  it('gets both sides of Compare to their moment with more pages in view than slots', async () => {
    const seen = await browser.run(
      onStage(
        async ({ player, canvas, pixel, frames, wait }, red, blue) => {
          // Slots are made for the screen it starts on.
          canvas.style.width = '2260px'
          canvas.style.height = '1540px'
          player.flyTo(0, 0, 11.06, false)
          player.compare(blue, 0.5, true)
          await wait(2500)
          player.setSlow(true)
          player.seek(red)
          await frames(60)
          return [0.1, 0.4, 0.6, 0.9].map((x) => [pixel(x, 0.1), pixel(x, 0.9)])
        },
        { size: [800, 600] },
      ),
    )
    expect(seen).toEqual([BLUE, BLUE, RED, RED].map((side) => [side, side]))
  }, 60_000)

  it('flashes and fades back to the exact base colour, with Compare open too', async () => {
    const seen = await browser.run(
      onStage(async ({ player, pixel, frames, wait }, red) => {
        player.compare(red, 0.5, true)
        await wait(1200)
        player.setLayers(undefined, 'week', 1, false, 1, true)
        player.seek(1_800_000)
        await frames(4)
        player.setSpeed(5_000_000)
        player.setPlaying(true)
        let peakGreen = 0
        for (let i = 0; i < 45; i++) {
          await frames(1)
          peakGreen = Math.max(peakGreen, pixel(0.8, 0.3)[1])
        }
        // Let the 0.5 s flash finish completely while keeping the camera still.
        await wait(800)
        await frames(4)
        return { peakGreen, pinned: pixel(0.2, 0.3), activeAfter: pixel(0.8, 0.3) }
      }),
    )
    expect(seen.peakGreen).toBeGreaterThanOrEqual(100)
    expect(seen.pinned).toEqual(RED)
    expect(seen.activeAfter).toEqual(BLUE)
  }, 40_000)
})
