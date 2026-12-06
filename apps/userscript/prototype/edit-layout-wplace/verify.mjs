// PROTOTYPE, throwaway (#1200). Proves the layout userscript on live wplace.live, signed out, in
// headless Chromium: enter edit layout, dock one Wplace control elsewhere, float one, hide one,
// resize one, leave, survive Wplace re-renders, reload, and check the layout persisted.
// Usage: node verify.mjs <out dir> [extra userscript to inject first, such as Caelestis's build]
// Every press is checked to land on this prototype's overlay first. It never clicks the map, a
// swatch or Paint, and never paints.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const [outDir, extra] = process.argv.slice(2)
const script = readFileSync(new URL('caelestis-layout-prototype.user.js', import.meta.url), 'utf8')
mkdirSync(outDir, { recursive: true })
const profile = `${outDir}/.chromium-profile`
const port = 9336
const W = 1440
const H = 900
const chrome = spawn('chromium', [
  '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', `--window-size=${W},${H}`,
  `--user-data-dir=${profile}`, '--enable-unsafe-swiftshader', 'about:blank',
], { stdio: 'ignore' })

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

try {
  let targets
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break } catch { await sleep(200) }
  }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    if (msg.method === 'Runtime.exceptionThrown') console.log('page exception:', msg.params.exceptionDetails.exception?.description?.slice(0, 300))
  })
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const evaluate = async (expression) => {
    const msg = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (msg.result?.exceptionDetails) throw new Error(msg.result.exceptionDetails.exception?.description)
    return msg.result?.result?.value
  }
  const shot = async (name) => {
    const { result } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${outDir}/${name}.png`, Buffer.from(result.data, 'base64'))
    console.log(`  screenshot ${name}.png`)
  }

  /** Throws unless (x, y) is on this prototype's overlay, so no press can reach Wplace. */
  const assertOurs = async (x, y) => {
    const ours = await evaluate(`!!document.elementFromPoint(${x}, ${y})?.closest('#caelestis-layout-prototype')`)
    if (!ours) throw new Error(`refusing to press at ${x},${y}: not the prototype's overlay`)
  }
  const mouse = (type, x, y, buttons = 0) =>
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 })
  const press = async ([x, y]) => {
    await assertOurs(x, y)
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, 1)
    await mouse('mouseReleased', x, y)
    await sleep(400)
  }
  /** Drags in edit layout only, where the overlay covers the whole page. */
  const drag = async ([x0, y0], [x1, y1], { shotMidway } = {}) => {
    if (!(await evaluate(`document.getElementById('caelestis-layout-prototype').classList.contains('editing')`)))
      throw new Error('refusing to drag outside edit layout')
    await assertOurs(x0, y0)
    await mouse('mouseMoved', x0, y0)
    await mouse('mousePressed', x0, y0, 1)
    const steps = 16
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, 1)
      await sleep(30)
    }
    await sleep(350)
    if (shotMidway) await shot(shotMidway)
    await mouse('mouseReleased', x1, y1)
    await sleep(450)
  }
  const centreOf = (selector) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null
    const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]
  })()`)
  const rectOf = (selector) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null
    const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(el).display }
  })()`)
  const handle = (itemId) => centreOf(`#caelestis-layout-prototype .clp-handle[title="${itemId}"]`)
  const row = (text) => evaluate(`(() => {
    const el = [...document.querySelectorAll('#caelestis-layout-prototype button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})
    if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]
  })()`)
  const WPLACE = {
    info: '.disable-pinch-zoom button[data-tooltip="Info"]',
    leaderboard: '.disable-pinch-zoom button[data-tooltip="Leaderboard"]',
    search: '.disable-pinch-zoom button[data-tooltip="Search"]',
    settings: '.disable-pinch-zoom button[data-tooltip="Settings"]',
    favourites: '.disable-pinch-zoom button[data-tooltip="Favorite places"]',
  }
  const parents = () => evaluate(`(${JSON.stringify(Object.values(WPLACE))}).map((s) => document.querySelector(s)?.parentElement?.className ?? null)`)
  const snapshot = async () => Object.fromEntries(await Promise.all(Object.entries(WPLACE).map(async ([k, s]) => [k, await rectOf(s)])))

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36' })
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  if (extra) await send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(extra, 'utf8') })
  // A manager runs it at document-idle; the script waits for the DOM itself when injected earlier.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: script })
  await send('Page.navigate', { url: 'https://wplace.live/' })
  await sleep(14000)

  const before = await snapshot()
  const parentsBefore = await parents()
  console.log('default layout', JSON.stringify(before))
  const caelestis = (await evaluate(`!!document.getElementById('caelestis-rail-button')`)) === true
  if (caelestis) {
    const rail = await rectOf('#caelestis-rail-button')
    check('Caelestis rail sits in the top-right dock, second row', rail.w > 0 && rail.x > W - 200 && rail.x + rail.w < before.search.x && rail.y < 100, JSON.stringify(rail))
  }
  await shot('1-default')

  await press(await centreOf('#caelestis-layout-prototype-button'))
  await shot('2-menu')
  await press(await row('Edit layout'))
  check('edit layout opens', await evaluate(`document.documentElement.classList.contains('clp-editing')`))
  check('Wplace is inert while editing', await evaluate(`document.querySelector('.disable-pinch-zoom').closest('[inert]') !== null`))
  await shot('3-edit')

  // Leaderboard to the bottom-left dock, beside Settings.
  const settings = await rectOf(WPLACE.settings)
  await drag(await handle('Leaderboard'), [settings.x + settings.w + 30, settings.y + settings.h / 2], { shotMidway: '4-dragging-makes-way' })
  // Search out of every dock, to float right of centre.
  await drag(await handle('Search'), [1060, 330])
  // Info into the hidden tray.
  await drag(await handle('Info'), await centreOf('#caelestis-layout-prototype .clp-tray'))
  // A Caelestis rail button to the top-left dock, where Info was.
  if (caelestis) await drag(await handle('Colour mode'), [30, 40])
  // Favorite places to small: tap, then S.
  await press(await handle('Favorite places'))
  await shot('5-toolbar')
  await press(await row('S'))
  await shot('6-edited')
  await press(await row('Done'))
  check('edit layout closes', !(await evaluate(`document.documentElement.classList.contains('clp-editing')`)))
  check('Wplace is not inert after', await evaluate(`document.querySelector('.disable-pinch-zoom').closest('[inert]') === null`))
  await shot('7-after')

  const near = (a, b, tolerance = 2) => Math.abs(a - b) <= tolerance
  const verifyLayout = async (label) => {
    const now = await snapshot()
    const bl = now.leaderboard
    check(`${label}: Leaderboard docked bottom-left`, bl && bl.x < 200 && bl.y > H - 120, JSON.stringify(bl))
    check(`${label}: Search floating near 1060,330`, now.search && near(now.search.x + now.search.w / 2, 1060, 24) && near(now.search.y + now.search.h / 2, 330, 24), JSON.stringify(now.search))
    check(`${label}: Info hidden`, now.info?.display === 'none', JSON.stringify(now.info))
    check(`${label}: Favorite places small (32px)`, now.favourites && near(now.favourites.h, 32, 1), JSON.stringify(now.favourites))
    if (caelestis) {
      const colour = await rectOf('#caelestis-colour-mode')
      check(`${label}: Caelestis colour mode docked top-left`, colour.w > 0 && colour.x < 100 && colour.y < 200, JSON.stringify(colour))
    }
    return now
  }
  const after = await verifyLayout('after Done')
  check('no Wplace control reparented', JSON.stringify(await parents()) === JSON.stringify(parentsBefore))

  // Wplace re-renders: going offline adds its Offline badge to the top-centre dock and coming back
  // removes it; a phone width drops the zoom group, and Wplace moves the top-left dock under top-centre.
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await sleep(4000)
  const offline = await evaluate(`[...document.querySelectorAll('.disable-pinch-zoom > div')].some((d) => /offline/i.test(d.textContent))`)
  await shot('8-offline')
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await sleep(4000)
  check('Offline badge came and went', offline, `seen: ${offline}`)
  await send('Emulation.setDeviceMetricsOverride', { width: 600, height: H, deviceScaleFactor: 1, mobile: false })
  await sleep(1500)
  await shot('9-narrow')
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
  await sleep(1500)
  const rerendered = await verifyLayout('after re-renders')
  check('same spots after re-renders', JSON.stringify(rerendered) === JSON.stringify(after))

  await send('Page.reload')
  await sleep(14000)
  await shot('10-reloaded')
  const reloaded = await verifyLayout('after reload')
  check('same spots after reload', JSON.stringify(reloaded) === JSON.stringify(after), JSON.stringify(reloaded))
  check('no Wplace control reparented after reload', JSON.stringify(await parents()) === JSON.stringify(parentsBefore))
} finally {
  chrome.kill()
  await sleep(500)
  rmSync(profile, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok)
console.log(failed.length === 0 ? `All ${results.length} checks passed.` : `${failed.length} of ${results.length} checks failed.`)
process.exit(failed.length === 0 ? 0 : 1)
