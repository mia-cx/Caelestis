/**
 * The player's decode workers read lossy mip keyframes with the browser's ImageDecoder where it
 * has one (tools/wplace-archive/bins/player/src/webp.js), and with image-webp elsewhere. The
 * Chromium case runs the built player (`pnpm player`) in headless Chromium (`CHROMIUM_PATH`, or
 * `chromium` on the PATH), and is skipped without both.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeWebp } from '../../../../tools/wplace-archive/bins/player/src/webp.js'

/** A segment of a level-4 Tokyo page's 200×200 corner on transparent canvas, its keyframe
 * lossy: 9,223 translucent pixels. */
const SEGMENT = readFileSync(new URL('./fixtures/translucent-mip.wpts', import.meta.url))
/** The segment's keyframe: a WebP file after its 10-byte header, which ends with its length. */
const KEYFRAME = SEGMENT.subarray(10, 10 + SEGMENT.readUInt32LE(6))
/** How far the browser may move a translucent pixel's colour: it premultiplies alpha and
 * divides it back out. */
const TOLERANCE = 31

const PLAYER = new URL('../../static/player/', import.meta.url).pathname
const build = existsSync(PLAYER) ? readdirSync(PLAYER)[0] : undefined
const chromium = process.env.CHROMIUM_PATH ?? which('chromium')

function which(command: string) {
  try {
    return execFileSync('which', [command], { encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
}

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

describe.runIf(build && chromium)('in Chromium', () => {
  let server: Server
  let browser: ChildProcess
  let socket: WebSocket
  let profile: string
  let id = 0
  const replies = new Map<number, (message: { result?: Record<string, unknown> }) => void>()
  const loaded: (() => void)[] = []
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((resolve) => {
      replies.set(++id, ({ result }) => resolve(result ?? {}))
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })

  beforeAll(async () => {
    const types = new Map([
      ['.js', 'text/javascript'],
      ['.wasm', 'application/wasm'],
    ])
    const root = resolve(PLAYER, String(build))
    server = createServer(({ url = '/' }, response) => {
      if (url === '/') return response.writeHead(200, { 'Content-Type': 'text/html' }).end()
      if (url === '/segment') return response.end(SEGMENT)
      // Only files inside the build: a `..` in the path stays out.
      const file = resolve(root, `.${url.replace(/^\/player/, '')}`)
      if (!url.startsWith('/player/') || !file.startsWith(root + sep) || !existsSync(file)) {
        return response.writeHead(404).end()
      }
      response.writeHead(200, {
        'Content-Type': types.get(extname(file)) ?? 'application/octet-stream',
      })
      response.end(readFileSync(file))
    }).listen(0, '127.0.0.1')
    profile = mkdtempSync(join(tmpdir(), 'timelapse-decode-'))
    browser = spawn(String(chromium), [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      'about:blank',
    ])
    // Chromium that can't start fails the suite with its own words, not a timeout.
    const endpoint = await new Promise<string>((resolve, reject) => {
      let output = ''
      browser.stderr?.on('data', (chunk) => {
        output += chunk
        const match = /DevTools listening on (ws:\S+)/.exec(output)
        if (match) resolve(match[1])
      })
      browser.on('error', reject)
      browser.on('exit', (code) =>
        reject(new Error(`Chromium exited (${code}) before listening:\n${output}`)),
      )
    })
    socket = new WebSocket(endpoint)
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data))
      if (message.method === 'Page.loadEventFired') loaded.shift()?.()
      const reply = typeof message.id === 'number' ? replies.get(message.id) : undefined
      if (typeof reply === 'function') reply(message)
    }
    await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
  }, 30_000)

  afterAll(async () => {
    socket?.close()
    server?.close()
    // Chromium can still write to its profile while shutting down.
    if (browser?.kill()) await once(browser, 'close')
    if (profile) rmSync(profile, { recursive: true, force: true })
  })

  it('decodes lossy keyframes within tolerance of image-webp', async () => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const session = String(sessionId)
    await send('Page.enable', {}, session)
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const load = new Promise<void>((resolve) => loaded.push(resolve))
    await send('Page.navigate', { url: `${origin}/` }, session)
    await load
    const { result } = await send(
      'Runtime.evaluate',
      {
        expression: `(${compareInPage})(${JSON.stringify(origin)})`,
        awaitPromise: true,
        returnByValue: true,
      },
      session,
    )
    const found = (result as { value: Awaited<ReturnType<typeof compareInPage>> }).value
    expect(found).toMatchObject({ alpha: 0, solid: 0 })
    // The browser's decoder ran: only it moves translucent colour.
    expect(found.translucent).toBeGreaterThan(0)
    expect(found.worst).toBeLessThanOrEqual(TOLERANCE)
  }, 30_000)
})
