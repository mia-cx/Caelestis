// PROTOTYPE, throwaway (#1199). Captures Wplace's interface in headless Chromium for build.mjs: the
// map, the profile panel and the paint drawer, as page markup, stylesheet URLs and screenshots.
// Usage: node capture.mjs <out dir> [file holding a Wplace session cookie, to capture signed in]
// It clicks only the profile and Paint buttons by their centres, and Escape between states. It never
// clicks the map, a colour or a paint submit.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const [outDir, cookieFile, width = '1440', height = '900'] = process.argv.slice(2)
const cookie = cookieFile ? readFileSync(cookieFile, 'utf8').trim() : null
mkdirSync(outDir, { recursive: true })
const profile = `${outDir}/.chromium-profile`
const port = 9335
const chrome = spawn('chromium', [
  '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', `--window-size=${width},${height}`,
  `--user-data-dir=${profile}`, '--enable-unsafe-swiftshader', 'about:blank',
], { stdio: 'ignore' })
try {
  let targets
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break } catch { await sleep(200) }
  }
  const page = targets.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
  })
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  const shot = async (name) => {
    const { result } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${outDir}/${name}.png`, Buffer.from(result.data, 'base64'))
  }
  const DUMP = `(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const buttons = [...document.querySelectorAll('button')].filter(visible).map((b) => { const r = b.getBoundingClientRect(); return { label: b.getAttribute('aria-label') || b.dataset.tooltip || b.textContent.trim().slice(0, 40), rect: [r.x, r.y, r.width, r.height].map(Math.round), parent: b.parentElement?.className, html: b.outerHTML } })
    return { sheets: [...document.styleSheets].map((s) => s.href).filter(Boolean), root: [...document.documentElement.attributes].map((a) => a.name + '=' + a.value), buttons, body: document.body.outerHTML }
  })()`
  const capture = async (name) => {
    await shot(name)
    writeFileSync(`${outDir}/${name}.json`, JSON.stringify(await evaluate(DUMP), null, 1))
  }
  const press = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  }
  const escape = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  }
  const centreOf = (expression) => evaluate(`(() => { const el = ${expression}; if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)

  await send('Page.enable')
  await send('Network.enable')
  for (const domain of cookie ? ['.wplace.live', 'backend.wplace.live'] : [])
    await send('Network.setCookie', { name: 'j', value: cookie, domain, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' })
  await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36' })
  await send('Emulation.setDeviceMetricsOverride', { width: Number(width), height: Number(height), deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: 'https://wplace.live/' })
  await sleep(10000)
  await capture('1-map')

  const profileAt = await centreOf(`document.querySelector('[data-tooltip="Show profile"]')`)
  console.log('profile button', profileAt)
  if (profileAt) {
    await press(...profileAt)
    await sleep(1500)
    await capture('2-profile')
    await escape()
    await sleep(800)
  }
  const paintAt = await centreOf(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Paint'))`)
  console.log('paint button', paintAt)
  if (paintAt) {
    await press(...paintAt)
    await sleep(2000)
    await capture('3-paint')
    await escape()
    await sleep(500)
  }
} finally {
  chrome.kill()
  await sleep(500)
  rmSync(profile, { recursive: true, force: true })
}
process.exit(0)
