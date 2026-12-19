import { startUserscript } from '../src/main.js'

declare global {
  // Installed by the capture build's message module (scripts/context/page.mjs).
  var caelestisContext: {
    snap(name: string, clip?: Element): Promise<void>
    settle(): Promise<void>
    findAll(key: string): HTMLElement[]
  }
}

const values = new Map<string, unknown>()
Object.assign(window, {
  GM_getValue: (key: string, fallback: unknown) => (values.has(key) ? values.get(key) : fallback),
  GM_setValue: (key: string, value: unknown) => values.set(key, value),
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The first element showing message `key`, waiting up to two seconds for it to render. */
const find = async (key: string): Promise<HTMLElement> => {
  const deadline = performance.now() + 2000
  for (;;) {
    const [found] = caelestisContext.findAll(key)
    if (found) return found
    if (performance.now() > deadline) throw new Error(`Nothing shows ${key}`)
    await wait(50)
  }
}

/** Clicks the control showing message `key`. */
const click = async (key: string) => {
  const found = await find(key)
  ;(found.closest('button, a, [role="button"], [role="menuitem"], [role="tab"]') ?? found).click()
  await caelestisContext.settle()
}

const snap = (name: string) => caelestisContext.snap(`userscript/${name}`)

/** One surface; a failure is reported and the run moves on to the next. */
const surface = async (name: string, run: () => Promise<void>) => {
  try {
    await run()
  } catch (error) {
    console.error(`[context] ${name}: ${error}`)
  }
}

const runContextSurfaces = async () => {
  startUserscript()
  await wait(1500)
  await snap('rails')
  await surface('panel', async () => {
    await click('rail_panel_button')
    await snap('panel')
  })
}

Object.assign(window, { runContextSurfaces })
