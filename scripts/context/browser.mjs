/**
 * The capture driver: a disposable headless Chromium, one tab at a time over CDP, and the output
 * directory each `snap` lands in (one PNG and one render per surface, and `manifest.json`).
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { toImageBox } from './markers.mjs'
import { ASSET_DIR } from './render.mjs'

/** Where renders go, relative to the capture directory. */
const RENDERS = 'renders'

/** The screen every surface renders on: 1280×800 CSS pixels, shot at twice that. */
export const SCREEN = { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false }
/** How long one CDP command may take, in milliseconds. */
const CALL_TIMEOUT = 60_000
/** The tallest page `snapPage` shoots whole, in CSS pixels. */
const MAX_PAGE = 4000
const EXECUTABLE =
  process.env.CHROMIUM_PATH ??
  (process.platform === 'darwin'
    ? '/Applications/Chromium.app/Contents/MacOS/Chromium'
    : 'chromium')

/** A PNG's pixel size, from its IHDR chunk. */
const pngSize = (png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) })

/** Starts a headless Chromium on a fresh profile. `close` stops it and deletes the profile. */
export const launchBrowser = async () => {
  const profile = await mkdtemp(join(tmpdir(), 'caelestis-context-'))
  const child = spawn(
    EXECUTABLE,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--hide-scrollbars',
      // Emulating the scale alone leaves canvases that size themselves in device pixels at 1x.
      `--force-device-scale-factor=${SCREEN.deviceScaleFactor}`,
      // The museum's player needs WebGL2, which Chrome otherwise refuses on a machine without a GPU.
      '--enable-unsafe-swiftshader',
      '--no-first-run',
      // GitHub's Ubuntu runners forbid the unprivileged namespaces Chromium's sandbox needs.
      ...(process.env.CI ? ['--no-sandbox'] : []),
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), 3000)
      await exited.finally(() => clearTimeout(force))
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
  try {
    let port
    const deadline = Date.now() + 15000
    while (port === undefined) {
      if (child.exitCode !== null) throw new Error(`Chromium exited ${child.exitCode}`)
      if (Date.now() > deadline) throw new Error('Chromium did not expose its CDP port')
      port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(
        (text) => text.split('\n')[0],
        () => undefined,
      )
      if (port === undefined) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json())
    return { endpoint: version.webSocketDebuggerUrl, close }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * Removes what an earlier capture wrote to `dir`, and nothing else: the files its `manifest.json`
 * lists, which a capture updates before writing each screenshot, so even one stopped halfway lists
 * everything it wrote. A non-empty directory without a manifest holds someone else's files and is
 * refused, so a mistyped path never loses work.
 */
const clearOutput = async (dir) => {
  const files = await readdir(dir)
  if (files.length === 0) return
  if (!files.includes('manifest.json'))
    throw new Error(`${dir} holds files a capture didn't write. Pick an empty or new directory.`)
  const { screenshots, assets = [] } = JSON.parse(
    await readFile(join(dir, 'manifest.json'), 'utf8'),
  )
  const written = [
    ...screenshots.flatMap((shot) => [
      basename(shot.file),
      ...(shot.render ? [join(RENDERS, basename(shot.render.file))] : []),
    ]),
    ...assets.map((path) => join(ASSET_DIR, basename(path))),
    'manifest.json',
    'uncovered.txt',
  ]
  await Promise.all(written.map((file) => rm(join(dir, file), { force: true })))
}

/**
 * Collects the screenshots, their messages, and their renders into `dir`. `add` takes what a tab's
 * `contextShot` binding reported, with its PNG; `finish` writes `manifest.json`. `keys` are the
 * catalog's keys in marker order, which a render's markers number.
 *
 * Renders share their stylesheets and images as `assets/<hash>.<ext>`, each written once.
 */
export const createOutput = async (dir, commit, keys) => {
  await mkdir(dir, { recursive: true })
  await clearOutput(dir)
  await mkdir(join(dir, RENDERS), { recursive: true })
  await mkdir(join(dir, ASSET_DIR), { recursive: true })
  const screenshots = []
  const assets = new Set()
  const writeManifest = () =>
    writeFile(
      join(dir, 'manifest.json'),
      `${JSON.stringify({ commit, keys, assets: [...assets].sort(), screenshots }, null, 2)}\n`,
    )
  // Claims the directory before the first screenshot.
  await writeManifest()
  return {
    screenshots,
    async add({ name, clip, messages, render }, png) {
      if (screenshots.some((shot) => shot.name === name))
        throw new Error(`Two surfaces are named ${name}`)
      const { width, height } = pngSize(png)
      const scale = width / clip.width
      const base = name.replaceAll('/', '-')
      const file = `${base}.png`
      const shot = {
        name,
        file,
        width,
        height,
        messages: messages.flatMap(({ key, ...box }) => {
          const placed = toImageBox(box, clip, scale)
          return placed ? [{ key, ...placed }] : []
        }),
      }
      if (render) shot.render = { file: `${RENDERS}/${base}.html`, viewport: render.viewport, clip }
      screenshots.push(shot)
      const fresh = (render?.assets ?? []).filter(({ path }) => !assets.has(path))
      for (const { path } of fresh) assets.add(path)
      // Listed before it's written, so a stopped capture's manifest names every file it left.
      await writeManifest()
      await writeFile(join(dir, file), png)
      for (const { path, text, base64 } of fresh)
        await writeFile(join(dir, path), text ?? Buffer.from(base64, 'base64'))
      if (render) await writeFile(join(dir, shot.render.file), render.html)
      console.log(`  ${name}: ${shot.messages.length} messages${render ? '' : ', no render'}`)
    },
    finish: writeManifest,
  }
}

/**
 * Opens a tab in the browser at `endpoint`, sized to `screen`, whose snaps go to `output`.
 * `close` closes the tab and its connection.
 */
export const openTab = async (endpoint, output, screen = SCREEN) => {
  const socket = new WebSocket(endpoint)
  await once(socket, 'open')
  const calls = new Map()
  const listeners = new Map()
  let sequence = 0
  let sessionId
  /** Sends `method` to the tab (or, with `session` null, the browser), failing after `timeout` ms. */
  const call = (method, params = {}, session = sessionId, timeout = CALL_TIMEOUT) =>
    new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => {
        calls.delete(id)
        reject(new Error(`CDP ${method} timed out`))
      }, timeout)
      calls.set(id, (response) => {
        clearTimeout(timer)
        calls.delete(id)
        if (response.error) reject(new Error(`${method}: ${response.error.message}`))
        else resolve(response.result)
      })
      socket.send(
        JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }),
      )
    })
  /** Runs `expression` in the page and resolves to its value; a surface script may take `timeout`. */
  const evaluate = async (expression, timeout = CALL_TIMEOUT) => {
    const result = await call(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
      timeout,
    )
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
      )
    return result.result.value
  }
  /** Runs `work` for the binding call `id`, then answers the page; a closed page gets no answer. */
  const answer = async (id, work) => {
    let failure
    try {
      await work()
    } catch (error) {
      failure = String(error)
    }
    const args = failure === undefined ? `${id}` : `${id}, ${JSON.stringify(failure)}`
    await evaluate(`caelestisContext.done(${args})`).catch(() => undefined)
  }
  const shoot = (payload) => {
    const shot = JSON.parse(payload)
    return answer(shot.id, async () => {
      const { data } = await call('Page.captureScreenshot', {
        format: 'png',
        clip: { ...shot.clip, scale: 1 },
      })
      await output.add(shot, Buffer.from(data, 'base64'))
    })
  }
  /** Virtual key codes for the keys surface scripts press. */
  const KEY_CODES = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Tab: 9 }
  const input = (payload) => {
    const { id, key, x, y, button } = JSON.parse(payload)
    return answer(id, async () => {
      if (key !== undefined) {
        const code = { key, code: key, windowsVirtualKeyCode: KEY_CODES[key] }
        await call('Input.dispatchKeyEvent', { type: 'keyDown', ...code })
        await call('Input.dispatchKeyEvent', { type: 'keyUp', ...code })
        return
      }
      await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      for (const type of ['mousePressed', 'mouseReleased'])
        await call('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 })
    })
  }
  const bindings = new Map([
    ['contextShot', shoot],
    ['contextInput', input],
  ])
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.id !== undefined) {
      const respond = calls.get(message.id)
      if (typeof respond === 'function') respond(message)
    } else if (message.method === 'Runtime.bindingCalled') {
      const { name, payload } = message.params
      const handle = bindings.get(name)
      if (typeof handle === 'function') void handle(payload)
    } else {
      const listener = listeners.get(message.method)
      if (typeof listener === 'function') listener(message.params)
    }
  })
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' })
  ;({ sessionId } = await call('Target.attachToTarget', { targetId, flatten: true }))
  await call('Page.enable')
  await call('Runtime.enable')
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await call('Emulation.setDeviceMetricsOverride', screen)
  await call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  for (const name of bindings.keys()) await call('Runtime.addBinding', { name })
  const errors = []
  // Surface scripts report a surface they could not reach as `[context] ...` and move on.
  listeners.set('Runtime.consoleAPICalled', ({ args }) => {
    const text = args.map((arg) => arg.value ?? arg.description).join(' ')
    if (text.startsWith('[context]')) console.warn(`  ${text}`)
  })
  listeners.set('Runtime.exceptionThrown', ({ exceptionDetails }) =>
    errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text),
  )
  return {
    call,
    evaluate,
    /** Handles the CDP event `method`, replacing any earlier handler. */
    on: (method, handler) => listeners.set(method, handler),
    /** Uncaught page errors since the last navigation, for diagnosing a surface that won't render. */
    errors,
    /**
     * Snaps the whole page as `name`: the viewport grows to the page's height (up to `MAX_PAGE`
     * CSS pixels) for the shot, then returns to `screen`.
     */
    async snapPage(name) {
      try {
        // Twice, since spacing that follows the viewport's height makes the page grow with it.
        for (let pass = 0; pass < 2; pass++) {
          const height = await evaluate('document.documentElement.scrollHeight')
          await call('Emulation.setDeviceMetricsOverride', {
            ...screen,
            height: Math.min(Math.max(height, screen.height), MAX_PAGE),
          })
        }
        await evaluate(`caelestisContext.snap(${JSON.stringify(name)})`)
      } finally {
        await call('Emulation.setDeviceMetricsOverride', screen)
      }
    },
    /**
     * Waits for the page's marked messages to load, which a dev server can hold up while it
     * optimizes dependencies and reloads, then for the page to go quiet.
     */
    async ready() {
      const deadline = Date.now() + 60000
      while (!(await evaluate('Boolean(globalThis.caelestisContext)').catch(() => false))) {
        if (Date.now() > deadline)
          throw new Error(`The page never loaded its marked messages. ${errors.join('\n')}`)
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      await evaluate('new Promise((resolve) => setTimeout(resolve, 1000))')
    },
    /** Loads `url` and waits for its load event. */
    async navigate(url) {
      errors.length = 0
      const loaded = new Promise((resolve) => listeners.set('Page.loadEventFired', resolve))
      const { errorText } = await call('Page.navigate', { url })
      if (errorText) throw new Error(`${url}: ${errorText}`)
      await loaded
    },
    async close() {
      await call('Target.closeTarget', { targetId }, null).catch(() => undefined)
      socket.close()
    },
  }
}
