import { readFile } from 'node:fs/promises'
import { CDP_PORT } from '../chromium.mjs'

const port = process.env.CDP_PORT ?? String(CDP_PORT)
/** The screen every contract starts on. */
const SCREEN = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }
const bundle = process.env.BROWSER_BUNDLE
if (bundle === undefined) throw new Error('BROWSER_BUNDLE is required')
const browser = await fetch(`http://127.0.0.1:${port}/json/version`, {
  signal: AbortSignal.timeout(5000),
}).then((response) => response.json())
if (!browser.webSocketDebuggerUrl) throw new Error('Could not reach the CDP browser endpoint')

// One browser connection; the contract tab is opened in the background and driven through a
// flattened session, so a run never takes focus from whoever is using that browser.
const socket = new WebSocket(browser.webSocketDebuggerUrl)
const calls = new Map()
const eventWaiters = new Map()
let sequence = 0
let sessionId
let targetId
socket.addEventListener('message', ({ data }) => {
  const response = JSON.parse(data)
  if (response.id !== undefined) calls.get(response.id)?.(response)
  else if (response.method === 'Fetch.requestPaused') {
    // Tiles come from the network the way Wplace serves them: the PNG the page staged, CORS-open.
    void (async () => {
      const staged = await call('Runtime.evaluate', {
        expression: 'window.contractTilePng',
        returnByValue: true,
      })
      const body = staged.result.value
      await call(
        'Fetch.fulfillRequest',
        typeof body === 'string'
          ? {
              requestId: response.params.requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'content-type', value: 'image/png' },
                { name: 'access-control-allow-origin', value: '*' },
              ],
              body,
            }
          : { requestId: response.params.requestId, responseCode: 404, body: '' },
      )
    })()
  } else if (response.method === 'Page.loadEventFired')
    eventWaiters.get('Page.loadEventFired')?.(response.params)
  else if (
    response.method === 'Runtime.bindingCalled' &&
    response.params.name === 'contractInput'
  ) {
    const { id, input } = JSON.parse(response.params.payload)
    void (async () => {
      if (input.screen) {
        // A screen this size, with touch input, until the contract asks for the default back.
        const { width, height, touch } = input.screen
        await call('Emulation.setDeviceMetricsOverride', {
          ...SCREEN,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        })
        await call('Emulation.setTouchEmulationEnabled', { enabled: touch === true })
      } else if (input.wheel) {
        const { x, y, deltaY } = input.wheel
        await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY })
      } else if (input.touch) {
        // One finger: down at the first point, through the rest, up at the last.
        const [first, ...rest] = input.touch
        await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] })
        for (const point of rest)
          await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
        await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else if (input.mouse) {
        // One step of a mouse drag: `mousePressed`, `mouseMoved` with the button held, or `mouseReleased`.
        const { type, x, y } = input.mouse
        await call('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: type === 'mouseMoved' ? 0 : 1,
        })
      } else if (input.key) {
        const code = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 }[
          input.key
        ]
        await call('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: input.key,
          code: input.key,
          windowsVirtualKeyCode: code,
          text: input.key === 'Enter' ? '\r' : undefined,
        })
        await call('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: input.key,
          code: input.key,
          windowsVirtualKeyCode: code,
        })
      } else {
        const { x, y, button = 'left' } = input
        await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await call('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x,
          y,
          button,
          clickCount: 1,
        })
        await call('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button,
          clickCount: 1,
        })
      }
      await call('Runtime.evaluate', { expression: `window.contractInputDone(${id})` })
    })().catch(async (error) => {
      await call('Runtime.evaluate', {
        expression: `window.contractInputDone(${id}, ${JSON.stringify(error.message)})`,
      })
    })
  }
})
/** Commands go to the contract tab once it is attached; before that, to the browser. */
const call = (method, params = {}, session = sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => {
      calls.delete(id)
      reject(new Error(`CDP ${method} timed out`))
    }, 30000)
    calls.set(id, (response) => {
      clearTimeout(timeout)
      calls.delete(id)
      if (response.error !== undefined) reject(new Error(response.error.message))
      else resolve(response.result)
    })
    socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }))
  })
const onceEvent = (method) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      eventWaiters.delete(method)
      reject(new Error(`CDP ${method} timed out`))
    }, 15000)
    eventWaiters.set(method, (params) => {
      clearTimeout(timeout)
      eventWaiters.delete(method)
      resolve(params)
    })
  })

const source = await readFile(bundle, 'utf8')
// Page-side half of the `contractInput` binding: contracts await trusted CDP input through it.
const inputBridge = `
  let inputSequence = 0;
  const inputs = new Map();
  window.browserInput = (input) => new Promise((resolve, reject) => {
    const id = ++inputSequence;
    inputs.set(id, { resolve, reject });
    window.contractInput(JSON.stringify({ id, input }));
  });
  window.contractInputDone = (id, error) => {
    const pending = inputs.get(id);
    inputs.delete(id);
    if (error) pending.reject(new Error(error)); else pending.resolve();
  };
`
const freshPage = async (url) => {
  const loaded = onceEvent('Page.loadEventFired')
  await call('Page.navigate', { url })
  await loaded
  // Navigation drops the binding, so every fresh document needs it again.
  await call('Runtime.addBinding', { name: 'contractInput' })
  await call('Runtime.evaluate', { expression: inputBridge })
  const evaluated = await call('Runtime.evaluate', { expression: source })
  if (evaluated.exceptionDetails !== undefined)
    throw new Error(
      evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text,
    )
}
const runContract = async (expression, url = 'about:blank') => {
  await freshPage(url)
  const result = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails !== undefined)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

try {
  await new Promise((resolve, reject) => {
    // Reading the bundle can outlast the handshake, and a missed `open` event never repeats.
    if (socket.readyState === WebSocket.OPEN) {
      resolve()
      return
    }
    const timeout = setTimeout(() => reject(new Error('CDP connection timed out')), 5000)
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timeout)
        resolve()
      },
      { once: true },
    )
    socket.addEventListener(
      'error',
      (error) => {
        clearTimeout(timeout)
        reject(error)
      },
      { once: true },
    )
  })
  // A background tab keeps an interactive browser's focus where it is. The disposable headless
  // instance `run.mjs` starts has no focus to take, and stalls trusted input in a background tab, so
  // the tab is a foreground one there. Headless Chromium does not reliably say so in `/json/version`.
  const owned = process.env.CDP_OWNED_BROWSER === '1'
  ;({ targetId } = await call('Target.createTarget', { url: 'about:blank', background: !owned }))
  ;({ sessionId } = await call('Target.attachToTarget', { targetId, flatten: true }))
  await call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await call('Emulation.setDeviceMetricsOverride', SCREEN)
  await call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  })
  await call('Page.enable')
  await call('Fetch.enable', { patterns: [{ urlPattern: 'https://backend.wplace.live/files/*' }] })

  // Wplace renders in standards mode, where `html` is the scroller; about:blank is quirks mode.
  const menu = await runContract(
    'runOpenMenuBoundary()',
    'data:text/html,<!doctype html><title>open menu</title>',
  )
  if (typeof menu?.innerHeight !== 'number')
    throw new Error('open menu contract returned an incomplete result')

  const overlay = await runContract(
    'runOverlayMenuContracts()',
    'data:text/html,<!doctype html><title>overlay menu</title>',
  )
  if (typeof overlay?.menuHeight !== 'number')
    throw new Error('overlay menu contract returned an incomplete result')

  const rail = await runContract(
    'runRailScrollContracts()',
    'data:text/html,<!doctype html><title>rail scroll</title>',
  )
  if (!(rail?.swiped > 0) || !(rail?.carried > 0))
    throw new Error('rail scroll contract returned an incomplete result')
  const dropped = await runContract(
    'runRailDropContract()',
    'data:text/html,<!doctype html><title>rail drop</title>',
  )
  if (dropped?.clicks !== 1) throw new Error('rail drop contract returned an incomplete result')
  for (const [width, height] of [
    [390, 844],
    [360, 640],
    [320, 568],
  ])
    for (const count of [1, 6]) {
      const phone = await runContract(
        `runPhoneRailContract(${width}, ${height}, ${count})`,
        'data:text/html,<!doctype html><title>phone rail</title>',
      )
      if (phone?.filled !== width)
        throw new Error('phone rail contract returned an incomplete result')
    }
  const shortBar = await runContract(
    'runShortBarContract()',
    'data:text/html,<!doctype html><title>short bar</title>',
  )
  if (!(shortBar?.scrolled > 0)) throw new Error("a wheel didn't scroll edit layout's bar")
  const crowded = await runContract(
    'runCrowdedBarContract()',
    'data:text/html,<!doctype html><title>crowded bar</title>',
  )
  if (crowded?.reached !== 'Done')
    throw new Error('crowded bar contract returned an incomplete result')

  const page = 'data:text/html,<!doctype html><title>event layout</title>'
  const countdown = await runContract('runEventCountdownContract()', page)
  const placement = await runContract('runEventPlacementContract()', page)
  if (!(countdown?.cleared > 0) || placement?.clicks !== 1)
    throw new Error('event layout contracts returned an incomplete result')

  const groups = 'data:text/html,<!doctype html><title>layout groups</title>'
  const opened = await runContract('runOpenGroupContract()', groups)
  const edited = await runContract('runEditGroupContract()', groups)
  const members = await runContract('runGroupMembersContract()', groups)
  const stacked = await runContract('runStackedLayersContract()', groups)
  const ran = opened?.opened === 4 && edited?.searches === 1 && members?.x === 200
  if (!ran || stacked?.layers !== 3)
    throw new Error('layout group contracts returned an incomplete result')

  const production = await runContract('runProductionBrowserBoundaries()')
  if (
    production?.canvasCaptured !== true ||
    production?.scans?.length !== 3 ||
    production?.fontStacks !== true
  )
    throw new Error('production browser contracts returned an incomplete result')
  if (production?.surfaces?.nativeDialogExits !== 4)
    throw new Error('panel surface contracts returned an incomplete result')
} finally {
  if (targetId !== undefined)
    await call('Target.closeTarget', { targetId }, null).catch(() => undefined)
  socket.close()
}

console.log('production CDP browser contracts passed')
