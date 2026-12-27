/**
 * The built player (`pnpm player`) in headless Chromium (`CHROMIUM_PATH`, or `chromium` on the
 * PATH), for tests of what only a browser shows. Without both, `canRun` is false.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'

const PLAYER = new URL('../../static/player/', import.meta.url).pathname
const build = existsSync(PLAYER) ? readdirSync(PLAYER)[0] : undefined
const chromium = process.env.CHROMIUM_PATH ?? which('chromium')

export const canRun = !!(build && chromium)

function which(command: string) {
  try {
    return execFileSync('which', [command], { encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
}

type Page<T> = (origin: string, load: (url: string) => Promise<unknown>) => Promise<T>

export type PlayerBrowser = {
  /** Runs `page` in a new tab of an empty page, handing it the server's origin, where the player
   * is at `/player/wpa_player.js`, and the page's own `import`, which Vitest would rewrite.
   * `page` can use nothing from outside itself. */
  run: <T>(page: Page<T>) => Promise<T>
  close: () => Promise<void>
}

/** Opens Chromium on a server of the player and of what `serve` answers for a path. */
export async function openPlayerBrowser(
  serve: (url: string) => string | Uint8Array | undefined,
): Promise<PlayerBrowser> {
  const types = new Map([
    ['.js', 'text/javascript'],
    ['.wasm', 'application/wasm'],
  ])
  const root = resolve(PLAYER, String(build))
  const server: Server = createServer(({ url = '/' }, response) => {
    if (url === '/') return response.writeHead(200, { 'Content-Type': 'text/html' }).end()
    const served = serve(url)
    if (served !== undefined) return response.end(served)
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
  const profile = mkdtempSync(join(tmpdir(), 'timelapse-player-'))
  // Drawing in software, which every machine can.
  const browser: ChildProcess = spawn(String(chromium), [
    '--headless=new',
    '--remote-debugging-port=0',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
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
  type Reply = { result?: Record<string, unknown> }
  const replies = new Map<number, (message: Reply) => void>()
  const loaded: (() => void)[] = []
  const socket = new WebSocket(endpoint)
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data))
    if (message.method === 'Page.loadEventFired') loaded.shift()?.()
    const reply = typeof message.id === 'number' ? replies.get(message.id) : undefined
    if (typeof reply === 'function') reply(message)
  }
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))
  let id = 0
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Record<string, unknown>>((resolve) => {
      replies.set(++id, ({ result }) => resolve(result ?? {}))
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })

  return {
    async run<T>(page: Page<T>) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      const session = String(sessionId)
      await send('Page.enable', {}, session)
      // A tab behind others gets no frames without it.
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }, session)
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const load = new Promise<void>((resolve) => loaded.push(resolve))
      await send('Page.navigate', { url: `${origin}/` }, session)
      await load
      const { result, exceptionDetails } = await send(
        'Runtime.evaluate',
        {
          expression: `(${page})(${JSON.stringify(origin)}, (url) => import(url))`,
          awaitPromise: true,
          returnByValue: true,
        },
        session,
      )
      await send('Target.closeTarget', { targetId })
      if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails))
      return (result as { value: T }).value
    },
    async close() {
      socket.close()
      server.close()
      // Chromium can still write to its profile while shutting down.
      if (browser.kill()) await once(browser, 'close')
      rmSync(profile, { recursive: true, force: true })
    },
  }
}
