import {
  LAYOUT_DOCUMENT_VERSION,
  layoutChanges,
  layoutIndex,
  type SavedLayout,
} from '@caelestis/shared'
import { type EditLayoutIntent, registerCaelestisUi } from '@caelestis/ui/elements'
import { installLayout, openEditLayout } from '../src/ui/layout.js'
import { DEFAULT_LAYOUT } from '../src/ui/layout-items.js'
import { togglePanel } from '../src/ui/panel.js'

type BrowserInput =
  | { readonly screen: { readonly height?: number; readonly touch?: boolean } }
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

Object.assign(window, { runRailScrollContracts, runRailDropContract })
