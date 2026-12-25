/**
 * What stays on WebGL2's canvas, which keeps its pixels from frame to frame: a mistake there
 * shows the wrong picture until something happens to draw over it. Runs the built player
 * (player-browser.ts) on a timelapse that is red all over, then blue.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Player } from './player.ts'
import { canRun, openPlayerBrowser, type PlayerBrowser } from './player-browser.ts'

const RED_AT = 1_000_000
const BLUE_AT = 2_000_000

const MANIFEST = JSON.stringify({
  format: 3,
  palette: [
    [0, 0, 0, 0],
    [255, 0, 0, 255],
    [0, 0, 255, 255],
  ],
  start_ms: RED_AT,
  // Playback stops at the end, where nothing flashes.
  end_ms: 2 * BLUE_AT,
  tiles: { x: [0, 2047], y: [0, 2047] },
  activity: { bucket_ms: 60_000, counts: [] },
  unwatched: [],
  journal_offset: 0,
})
const INDEX = JSON.stringify({
  segments: [
    [RED_AT, RED_AT],
    [BLUE_AT, BLUE_AT],
  ],
})
/** Whole pages of one colour, by bytes a sample and segment, written by `SegmentWriter`. */
const segment = (sample: 1 | 4, n: string) =>
  readFileSync(new URL(`./fixtures/two-moments/${sample}-${n}.wpts`, import.meta.url))

/** The timelapse as a directory at `/data`: every page is the same. */
function serve(url: string) {
  if (url === '/data/manifest.json') return MANIFEST
  const page = /^\/data\/pages\/(\d+)\/.*\/(index\.json|(\d)\.seg)$/.exec(url)
  if (!page) return undefined
  const [, level, file, n] = page
  return file === 'index.json' ? INDEX : segment(level === '0' ? 1 : 4, n)
}

type Pixel = [number, number, number]
type Stage = {
  player: Player
  /** From now on, a shader takes this long to link, in milliseconds. */
  linkFor: (ms: number) => void
  /** The canvas's pixel at `x` and `y`, as shares of its sides. */
  pixel: (x: number, y: number) => Pixel
  /** Until `frames` more have been drawn, or could have been. */
  frames: (frames: number) => Promise<void>
  wait: (ms: number) => Promise<void>
}

/** Runs in the page: the player on the timelapse, its newest moment in view and loaded, a corner
 * between tiles in the middle. */
async function openStage(
  origin: string,
  load: (url: string) => Promise<unknown>,
  linkMs: number,
): Promise<Stage> {
  // Browsers that link in the background say when they are done; this one is made to.
  const COMPLETION_STATUS = 0x91b1
  const context = WebGL2RenderingContext.prototype
  const { linkProgram, getProgramParameter, getSupportedExtensions, getExtension } = context
  const ready = new WeakMap<WebGLProgram, number>()
  let takes = linkMs
  context.linkProgram = function (program) {
    ready.set(program, performance.now() + takes)
    linkProgram.call(this, program)
  }
  context.getProgramParameter = function (program, name) {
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
  canvas.style.cssText = 'position: fixed; left: 0; top: 0; width: 600px; height: 400px'
  document.body.append(canvas)
  const player: Player = (await load(`${origin}/player/wpa_player.js`)) as Player
  await player.default()
  player.setBar(false)
  // The corner of tiles (1036, 704) and (1037, 705), in Paris.
  const [x, y] = [1037 / 2048, 705 / 2048]
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
  player.flyTo(lat, x * 360 - 180, 12, false)
  player.setLayers(undefined, 'week', 1, false, 1, false)
  let failure: string | undefined
  await player.start(canvas, [`${origin}/data`], [], (message) => (failure = message))
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const stage: Stage = {
    player,
    linkFor: (ms) => (takes = ms),
    pixel(x, y) {
      const gl = canvas.getContext('webgl2')
      const rgba = new Uint8Array(4)
      const [left, bottom] = [x * canvas.width, (1 - y) * canvas.height].map(Math.floor)
      gl?.readPixels(left ?? 0, bottom ?? 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0]
    },
    async frames(frames) {
      for (let i = 0; i < frames; i++) await new Promise((next) => requestAnimationFrame(next))
    },
    wait,
  }
  const until = performance.now() + 20_000
  while (player.view()?.loading !== false || stage.pixel(0.8, 0.3)[2] !== 255) {
    if (failure || performance.now() > until) throw new Error(failure ?? 'the map never loads')
    await wait(20)
  }
  return stage
}

/** `scene` played on a stage whose shaders take `linkMs` to link, as a function that stands on
 * its own in the page. */
const onStage = <T>(scene: (stage: Stage, red: number) => Promise<T>, linkMs = 0) =>
  new Function(
    'origin',
    'load',
    `return (${openStage})(origin, load, ${linkMs}).then((stage) => (${scene})(stage, ${RED_AT}))`,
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

  it('has the grid and the first flash ready, however long their shader takes to link', async () => {
    const seen = await browser.run(
      onStage(async ({ player, pixel, frames, wait }, red) => {
        await wait(1200)
        const plain = pixel(0.5, 0.5)
        player.setLayers(undefined, 'week', 1, true, 1, false)
        await frames(4)
        const grid = pixel(0.5, 0.5)
        player.setLayers(undefined, 'week', 1, false, 1, true)
        player.seek(red)
        await wait(600)
        player.setSpeed(1_000_000)
        player.setPlaying(true)
        // Neither red nor blue has any green: a flash is white.
        let green = 0
        for (let i = 0; i < 240 && green < 100; i++) {
          await frames(1)
          green = Math.max(green, pixel(0.8, 0.3)[1])
        }
        return { plain, grid, green }
      }, 800),
    )
    expect(seen.plain).toEqual(BLUE)
    expect(seen.grid).not.toEqual(BLUE)
    expect(seen.green).toBeGreaterThanOrEqual(100)
  }, 40_000)
})
