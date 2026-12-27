import {
  LAYOUT_DOCUMENT_VERSION,
  layoutChanges,
  layoutIndex,
  type SavedLayout,
} from '@caelestis/shared'
import { type EditLayoutIntent, registerCaelestisUi } from '@caelestis/ui/elements'
import { installLayout, openEditLayout } from '../src/ui/layout.js'
import { DEFAULT_LAYOUT } from '../src/ui/layout-items.js'
import { installPanel, togglePanel } from '../src/ui/panel.js'

type BrowserInput =
  | {
      readonly screen: {
        readonly width?: number
        readonly height?: number
        readonly touch?: boolean
      }
    }
  | { readonly wheel: { readonly x: number; readonly y: number; readonly deltaY: number } }
  | { readonly touch: readonly { readonly x: number; readonly y: number }[] }
  | {
      readonly mouse: {
        readonly type: 'mousePressed' | 'mouseMoved' | 'mouseReleased'
        readonly x: number
        readonly y: number
      }
    }
  | { readonly key: string }

declare const browserInput: (input: BrowserInput) => Promise<void>

/** A screen this short scrolls the panel's rail. */
const SHORT_SCREEN = 300
/** How far each swipe and wheel moves, in pixels. */
const SWIPE = 30

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })
const until = async (what: string, ready: () => boolean) => {
  for (let frame = 0; frame < 180 && !ready(); frame++) await nextFrame()
  if (!ready()) throw new Error(`Rail scrolling: ${what} never happened`)
}
const settle = async () => {
  for (let frame = 0; frame < 10; frame++) await nextFrame()
}
const center = (el: Element) => {
  const rect = el.getBoundingClientRect()
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
}
/** A finger moving `dy` from `at` in five steps. */
const swipe = (at: { x: number; y: number }, dy: number) =>
  Array.from({ length: 6 }, (_, step) => ({ x: at.x, y: at.y + (dy * step) / 5 }))

/**
 * Wplace's map with Zoom in placed on the panel's rail and Zoom out still on the map, on a screen
 * short enough that the rail scrolls. Layouts are stored in memory, as a userscript manager would.
 */
const mountShortRail = async () => {
  const stored = new Map<string, string>()
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  // Zoom in moves from the default's top-left dock to the head of the rail.
  const { map, panel } = DEFAULT_LAYOUT
  const saved: SavedLayout = {
    id: '01000000-0000-7000-8000-000000000000',
    document: {
      version: LAYOUT_DOCUMENT_VERSION,
      name: 'Short rail',
      stages: {
        map: layoutChanges(
          {
            ...map,
            docks: {
              ...map.docks,
              tl: map.docks.tl.map((row) => row.filter((id) => id !== 'w-zoom-in')),
            },
          },
          map,
        ),
        panel: layoutChanges(
          {
            ...panel,
            docks: { ...panel.docks, rail: [['w-zoom-in', ...panel.docks.rail.flat()]] },
          },
          panel,
        ),
      },
    },
  }
  stored.set(`caelestis.layout.${saved.id}`, JSON.stringify(saved.document))
  stored.set(
    'caelestis.layouts',
    JSON.stringify(layoutIndex({ layouts: [saved], active: saved.id })),
  )
  stored.set('caelestis.local.active-layout', saved.id)

  const style = document.createElement('style')
  style.textContent = `html, body { margin: 0; height: 100%; overflow: hidden }
.disable-pinch-zoom { position: absolute; inset: 0 }
.dock { position: absolute; left: 8px; top: 48px; display: flex; flex-direction: column; gap: 8px }
.dock button { inline-size: 32px; block-size: 32px; padding: 0 }`
  document.head.append(style)
  const stage = document.createElement('div')
  stage.className = 'disable-pinch-zoom'
  const dock = document.createElement('div')
  dock.className = 'dock'
  const clicks = new Map<string, number>()
  for (const label of ['Zoom in', 'Zoom out']) {
    const button = document.createElement('button')
    button.dataset.tooltip = label
    button.textContent = label === 'Zoom in' ? '+' : '-'
    button.addEventListener('click', () => clicks.set(label, (clicks.get(label) ?? 0) + 1))
    dock.append(button)
  }
  stage.append(dock)
  document.body.append(stage)

  registerCaelestisUi()
  installLayout()
  togglePanel()
  await browserInput({ screen: { height: SHORT_SCREEN, touch: true } })
  const zoomIn = document.querySelector<HTMLElement>('button[data-tooltip="Zoom in"]')
  const zoomOut = document.querySelector<HTMLElement>('button[data-tooltip="Zoom out"]')
  if (zoomIn === null || zoomOut === null)
    throw new Error('Rail scrolling: fixture controls missing')
  const nav = () =>
    document.getElementById('caelestis-panel')?.shadowRoot?.querySelector('nav') ?? null
  /** Zoom in shows over the rail, above it, where a finger lands on it rather than on the rail. */
  const overRail = () => {
    const rail = nav()?.getBoundingClientRect()
    const { x, y } = center(zoomIn)
    return (
      rail !== undefined &&
      x > rail.left &&
      x < rail.right &&
      y > rail.top &&
      y < rail.bottom &&
      document.elementFromPoint(x, y) === zoomIn
    )
  }
  // The panel slides in, and the rail's controls with it: wait until they've stopped.
  let last = ''
  let still = 0
  await until('Zoom in placed over a scrolling rail', () => {
    const rail = nav()
    const now = JSON.stringify([center(zoomIn), rail?.getBoundingClientRect()])
    still = now === last ? still + 1 : 0
    last = now
    return rail !== null && rail.scrollHeight > rail.clientHeight && overRail() && still > 10
  })
  const rail = nav() as HTMLElement
  /** Scroll the rail back to its top, where Zoom in shows. */
  const top = async () => {
    rail.scrollTop = 0
    await until('Zoom in shown again', overRail)
    await settle()
  }
  return { rail, zoomIn, zoomOut, clicks, top }
}

/**
 * Browser contract: Wplace's controls placed on the panel's rail stay in Wplace's dock, outside the
 * rail's scrolling box. A finger swiping on one scrolls the rail, and a tap still clicks it, in
 * normal use and in edit layout. A wheel over the rail scrolls it while edit layout carries a
 * control onto it, so the control can be dropped on a row scrolled out of view.
 */
export const runRailScrollContracts = async () => {
  try {
    const { rail, zoomIn, zoomOut, clicks, top } = await mountShortRail()

    await browserInput({ touch: swipe(center(zoomIn), -SWIPE) })
    await settle()
    if (rail.scrollTop === 0)
      throw new Error('A swipe on a control on the rail left the rail still')
    if (clicks.has('Zoom in')) throw new Error('A swipe on a control on the rail clicked it')
    const swiped = rail.scrollTop

    await top()
    await browserInput({ touch: [center(zoomIn)] })
    await settle()
    if (clicks.get('Zoom in') !== 1)
      throw new Error('A tap on a control on the rail did not click it')

    openEditLayout()
    const editor = document.getElementById('caelestis-edit-layout')
    if (editor === null) throw new Error('Rail scrolling: edit layout has no overlay')
    const intents: EditLayoutIntent['type'][] = []
    editor.addEventListener('caelestis-edit-layout-intent', (event) =>
      intents.push((event as CustomEvent<EditLayoutIntent>).detail.type),
    )
    await settle()
    await browserInput({ touch: swipe(center(zoomIn), -SWIPE) })
    await settle()
    if (rail.scrollTop === 0) throw new Error('In edit layout, a swipe on the rail left it still')
    if (intents.includes('drag'))
      throw new Error('In edit layout, a swipe on the rail carried a control')

    await top()
    const from = center(zoomOut)
    const to = center(rail)
    await browserInput({ mouse: { type: 'mousePressed', ...from } })
    for (let step = 1; step <= 5; step++)
      await browserInput({
        mouse: {
          type: 'mouseMoved',
          x: from.x + ((to.x - from.x) * step) / 5,
          y: from.y + ((to.y - from.y) * step) / 5,
        },
      })
    await settle()
    if (!intents.includes('drag') || document.elementFromPoint(to.x, to.y) !== zoomOut)
      throw new Error('Rail scrolling: Zoom out was never carried over the rail')
    await browserInput({ wheel: { ...to, deltaY: SWIPE } })
    await settle()
    const carried = rail.scrollTop
    await browserInput({ mouse: { type: 'mouseReleased', ...to } })
    if (carried === 0)
      throw new Error('A wheel over the rail left it still while carrying a control')
    return { swiped, carried }
  } finally {
    await browserInput({ screen: {} })
  }
}

/** Browser contract: a control dropped on the panel's rail takes its first press there. */
export const runRailDropContract = async () => {
  await mountShortRail()
  await browserInput({ screen: {} })
  openEditLayout()
  await settle()
  const measure = document.getElementById('caelestis-measure-mode')
  const rail = document.getElementById('caelestis-panel')?.shadowRoot?.querySelector('nav')
  if (measure == null || rail == null) throw new Error('Rail drop: nothing to drop')
  const from = center(measure)
  const to = center(rail)
  await browserInput({ mouse: { type: 'mousePressed', ...from } })
  for (let step = 1; step <= 8; step++)
    await browserInput({
      mouse: {
        type: 'mouseMoved',
        x: from.x + ((to.x - from.x) * step) / 8,
        y: from.y + ((to.y - from.y) * step) / 8,
      },
    })
  await browserInput({ mouse: { type: 'mouseReleased', ...to } })
  await settle()
  if (measure.parentElement?.id !== 'caelestis-panel')
    throw new Error('Rail drop: Measure did not land on the rail')
  let clicks = 0
  measure.addEventListener('click', () => clicks++)
  const at = center(measure)
  await browserInput({ mouse: { type: 'mousePressed', ...at } })
  await browserInput({ mouse: { type: 'mouseReleased', ...at } })
  await settle()
  if (clicks !== 1) throw new Error('Rail drop: the first press on a dropped control did nothing')
  return { clicks }
}

/** The toggles a phone's rail holds here: the first alone, or all six, which it has to scroll. */
const PHONE_RAIL = [
  ['c-tile-borders', 'caelestis-tile-borders-mode'],
  ['c-measure', 'caelestis-measure-mode'],
  ['c-friends', 'caelestis-friends-mode'],
  ['c-target', 'caelestis-target-mode'],
  ['c-overflow', 'caelestis-overflow-mode'],
  ['c-markers', 'caelestis-mismatch-mode'],
] as const

/**
 * Browser contract: on a phone, edit layout leaves only the panel's rail on screen, clear of the bar
 * and of every dock's drop area. A finger reaches every control on it, carries one off and back, and the
 * panel fills the screen again after.
 */
export const runPhoneRailContract = async (width: number, height: number, count: number) => {
  const fail = (what: string): never => {
    throw new Error(`Phone rail, ${count} on ${width} x ${height}: ${what}`)
  }
  const held = PHONE_RAIL.slice(0, count)
  const away = ['c-painted-art', ...PHONE_RAIL.slice(count).map(([id]) => id)]
  const stages = { panel: { docks: { rail: [held.map(([id]) => id)] }, hidden: away } }
  const stored = new Map([
    ['caelestis.layout.a', JSON.stringify({ version: 1, name: 'Phone', stages })],
    ['caelestis.layouts', JSON.stringify({ version: 1, ids: ['a'] })],
    ['caelestis.local.active-layout', 'a'],
  ])
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  await browserInput({ screen: { width, height, touch: true } })
  registerCaelestisUi()
  installPanel()
  installLayout()
  togglePanel()
  await settle()
  openEditLayout()
  await settle()
  const panel = document.getElementById('caelestis-panel') ?? fail('no panel')
  const editor = document.querySelector('caelestis-edit-layout') ?? fail('no editor')
  const bar = editor.shadowRoot?.querySelector('.bar') ?? fail('no bar')
  const rail = panel.shadowRoot?.querySelector('nav') ?? fail('no rail')

  const box = panel.getBoundingClientRect()
  const barBox = bar.getBoundingClientRect()
  if (barBox.top < box.bottom) fail('the bar covers the rail')
  if (barBox.bottom > height) fail('the bar runs off the screen')
  // A drop within 24px of the rail lands on it. A dock's outline shows 4px past its drop area.
  const reach = 24 - 4
  const covered = editor.model.zones.filter(
    ({ dock, rect }) =>
      dock !== 'rail' &&
      rect.x < box.right &&
      rect.x + rect.w > box.left &&
      rect.y < box.bottom + reach &&
      rect.y + rect.h > box.top - reach + 1,
  )
  if (covered.length > 0) fail(`it takes drops meant for ${covered.map(({ dock }) => dock)}`)

  const last = document.getElementById(held.at(-1)?.[1] ?? '') ?? fail('nothing on the rail')
  const hit = () => {
    const at = center(last)
    return document.elementFromPoint(at.x, at.y) === last
  }
  for (let swipes = 0; swipes < 12 && !hit(); swipes++) {
    const at = center(rail)
    await browserInput({ touch: swipe({ x: at.x, y: at.y + 20 }, -40) })
    await settle()
  }
  if (!hit()) fail('a finger can not reach its last control')
  const from = center(last)
  const to = { x: 28, y: Math.round(height / 2) - 70 }
  await browserInput({
    touch: Array.from({ length: 9 }, (_, step) => ({
      x: from.x + ((to.x - from.x) * step) / 8,
      y: from.y + ((to.y - from.y) * step * step) / 64,
    })),
  })
  await settle()
  if (last.parentElement === panel) fail('a finger did not carry its last control off')
  // Back on, which with one control is onto an empty rail.
  const out = center(last)
  // Below the ones still there, since the middle of one would group with it.
  const back = { x: center(rail).x, y: rail.getBoundingClientRect().bottom - 9 }
  await browserInput({
    touch: Array.from({ length: 9 }, (_, step) => ({
      x: out.x + ((back.x - out.x) * step) / 8,
      y: out.y + ((back.y - out.y) * step) / 8,
    })),
  })
  await settle()
  if (last.parentElement !== panel) fail('a finger did not put it back')
  editor.dispatchEvent(
    new CustomEvent('caelestis-edit-layout-intent', { detail: { type: 'done' } }),
  )
  await settle()
  const filled = panel.getBoundingClientRect().width
  await browserInput({ screen: {} })
  return { filled }
}

/** Browser contract: on a screen too short for edit layout's bar, a wheel over the bar scrolls it. */
export const runShortBarContract = async () => {
  const stored = new Map<string, string>()
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  await browserInput({ screen: { height: 160 } })
  registerCaelestisUi()
  installPanel()
  installLayout()
  openEditLayout()
  await settle()
  const editor = document.querySelector('caelestis-edit-layout')
  const bar = editor?.shadowRoot?.querySelector('.bar')
  if (editor == null || bar == null) throw new Error('Short bar: no bar')
  if (bar.scrollHeight <= bar.clientHeight)
    throw new Error('Short bar: the bar fits, so nothing scrolls')
  await browserInput({ wheel: { ...center(bar), deltaY: SWIPE } })
  await settle()
  const scrolled = bar.scrollTop
  // Every step of a drag redraws the bar.
  const { x, y } = center(bar)
  editor.dispatchEvent(
    new CustomEvent('caelestis-edit-layout-intent', {
      detail: {
        type: 'drag',
        id: 'w-overlays',
        from: 'chip',
        grab: { x: 0, y: 0 },
        x,
        y,
        overTray: true,
      },
    }),
  )
  await settle()
  if (bar.scrollTop !== scrolled)
    throw new Error(
      `Short bar: a drag scrolled it back: ${scrolled} to ${bar.scrollTop}, ${bar.scrollHeight} in ${bar.clientHeight}`,
    )
  await browserInput({ screen: {} })
  return { scrolled }
}

/** Browser contract: a phone's rail pushed far down by a full top dock never pushes the bar off the screen. */
export const runCrowdedBarContract = async () => {
  const rows = [['c-measure'], ['c-friends'], ['c-target'], ['c-overflow'], ['c-markers']]
  const stages = { map: { docks: { t: rows } } }
  const stored = new Map([
    ['caelestis.layout.a', JSON.stringify({ version: 1, name: 'Crowded', stages })],
    ['caelestis.layouts', JSON.stringify({ version: 1, ids: ['a'] })],
    ['caelestis.local.active-layout', 'a'],
  ])
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  await browserInput({ screen: { width: 568, height: 320, touch: true } })
  registerCaelestisUi()
  installPanel()
  installLayout()
  togglePanel()
  await settle()
  openEditLayout()
  await settle()
  const root = document.querySelector('caelestis-edit-layout')?.shadowRoot
  const bar = root?.querySelector('.bar')
  const done = [...(bar?.querySelectorAll('button') ?? [])].at(-1)
  if (bar == null || done === undefined) throw new Error('Crowded bar: no bar')
  bar.scrollTop = bar.scrollHeight
  const at = center(done)
  if (root?.elementFromPoint(at.x, at.y)?.closest('button') !== done)
    throw new Error('Crowded bar: Done is out of reach')
  await browserInput({ screen: {} })
  return { reached: done.textContent?.trim() }
}

Object.assign(window, {
  runRailScrollContracts,
  runRailDropContract,
  runPhoneRailContract,
  runShortBarContract,
  runCrowdedBarContract,
})
