/**
 * The player's decode workers read lossy mip keyframes with the browser's ImageDecoder where it
 * has one (tools/wplace-archive/bins/player/src/webp.js), and with image-webp elsewhere. The
 * Chromium case runs the built player (player-browser.ts).
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeWebp } from '../../../../tools/wplace-archive/bins/player/src/webp.js'
import { canRun, openPlayerBrowser, type PlayerBrowser } from './player-browser.ts'

/** A segment of a level-4 Tokyo page's 200×200 corner on transparent canvas, its keyframe
 * lossy: 9,223 translucent pixels. */
const SEGMENT = readFileSync(new URL('./fixtures/translucent-mip.wpts', import.meta.url))
/** The segment's keyframe: a WebP file after its 10-byte header, which ends with its length. */
const KEYFRAME = SEGMENT.subarray(10, 10 + SEGMENT.readUInt32LE(6))
/** How far the browser may move a translucent pixel's colour: it premultiplies alpha and
 * divides it back out. */
const TOLERANCE = 31

it('leaves keyframes to image-webp where the browser has no ImageDecoder', async () => {
  expect('ImageDecoder' in globalThis).toBe(false)
  expect(await decodeWebp(new Uint8Array(KEYFRAME))).toBeUndefined()
})

/** Runs in the page: the fixture's keyframe through the player's worker path, `open_segment`,
 * once with the browser's ImageDecoder and once with it removed, compared pixel by pixel. */
async function compareInPage(origin: string) {
  const decode = (hide: boolean) =>
    new Promise<Uint8Array>((resolve, reject) => {
      const source = `${hide ? 'delete globalThis.ImageDecoder' : ''}
const { default: init, open_segment } = await import('${origin}/player/wpa_player.js')
await init()
const segment = new Uint8Array(await (await fetch('${origin}/segment')).arrayBuffer())
postMessage((await open_segment(segment, new Uint8Array(0))).arrays[0])`
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
      const worker = new Worker(url, { type: 'module' })
      worker.onmessage = ({ data }) => resolve(data)
      worker.onerror = (event) => reject(event.message)
    })
  const [browser, fallback] = await Promise.all([decode(false), decode(true)])
  const found = { alpha: 0, solid: 0, translucent: 0, worst: 0 }
  for (let i = 0; i < fallback.length; i += 4) {
    if (browser[i + 3] !== fallback[i + 3]) found.alpha++
    const off = Math.max(...[0, 1, 2].map((c) => Math.abs(browser[i + c] - fallback[i + c])))
    if (!off) continue
    if (fallback[i + 3] === 0 || fallback[i + 3] === 255) found.solid++
    else {
      found.translucent++
      found.worst = Math.max(found.worst, off)
    }
  }
  return found
}

describe.runIf(canRun)('in Chromium', () => {
  let browser: PlayerBrowser
  beforeAll(async () => {
    browser = await openPlayerBrowser((url) => (url === '/segment' ? SEGMENT : undefined))
  }, 30_000)
  afterAll(() => browser?.close())

  it('decodes lossy keyframes within tolerance of image-webp', async () => {
    const found = await browser.run(compareInPage)
    expect(found).toMatchObject({ alpha: 0, solid: 0 })
    // The browser's decoder ran: only it moves translucent colour.
    expect(found.translucent).toBeGreaterThan(0)
    expect(found.worst).toBeLessThanOrEqual(TOLERANCE)
  }, 30_000)
})
