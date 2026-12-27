import type { LayoutDocument } from '@caelestis/shared'
import { type EditLayoutIntent, registerCaelestisUi } from '@caelestis/ui/elements'
import { setFeatureOn } from '../src/feature-switches.js'
import { installKeyboardShortcuts } from '../src/keyboard-shortcuts.js'
import { friendsMenuOpen, startFriends } from '../src/ui/friends-menu.js'
import { installLayout, openEditLayout } from '../src/ui/layout.js'
import { installRail } from '../src/ui/rail.js'

type Point = { readonly x: number; readonly y: number }
type BrowserInput =
  | Point
  | { readonly key: string }
  | { readonly screen: { readonly height?: number; readonly touch?: boolean } }
  | { readonly touch: readonly Point[] }
  | {
      readonly mouse: Point & { readonly type: 'mousePressed' | 'mouseMoved' | 'mouseReleased' }
    }

declare const browserInput: (input: BrowserInput) => Promise<void>

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })
const settle = async () => {
  for (let frame = 0; frame < 25; frame++) await nextFrame()
}
const check = (what: string, passed: boolean) => {
  if (!passed) throw new Error(`Layout groups: ${what}`)
}
const center = (el: Element): Point => {
  const rect = el.getBoundingClientRect()
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
}
const byId = (id: string) => {
  const el = document.getElementById(id)
  if (el === null) throw new Error(`Layout groups: ${id} is missing`)
  return el
}
const onScreen = (id: string) => document.getElementById(id)?.checkVisibility() === true
const button = (host: Element) => {
  const found = host.shadowRoot?.querySelector('button')
  if (found == null) throw new Error(`Layout groups: ${host.id} drew no button`)
  return found
}
/** The points of a straight move from one place to another. */
const path = (from: Point, to: Point) =>
  Array.from({ length: 9 }, (_, step) => ({
    x: Math.round(from.x + ((to.x - from.x) * step) / 8),
    y: Math.round(from.y + ((to.y - from.y) * step) / 8),
  }))
/** Drags through each of `stops` in turn, each read as the drag sets off for it. */
const dragMouse = async (from: Point, ...stops: readonly (() => Point)[]) => {
  await browserInput({ mouse: { type: 'mousePressed', ...from } })
  let at = from
  for (const stop of stops) {
    const to = stop()
    for (const step of path(at, to)) await browserInput({ mouse: { type: 'mouseMoved', ...step } })
    at = to
  }
  await browserInput({ mouse: { type: 'mouseReleased', ...at } })
  await settle()
}
const dragFinger = async (from: Point, to: Point) => {
  await browserInput({ touch: path(from, to) })
  await settle()
}

const MARKERS = [
  'caelestis-colour-mode',
  'caelestis-mismatch-mode',
  'caelestis-target-mode',
  'caelestis-overflow-mode',
]
const MARKER_GROUP = 'caelestis-group-g-markers'
const MEASURE = 'caelestis-measure-mode'
const FRIENDS = 'caelestis-friends-mode'
/** The first group a painter makes. */
const NEW_GROUP = 'caelestis-group-g-1'

/** Wplace's map, counting every press that reaches it, with Search and Leaderboard in its dock. */
const mountPage = (arranged: LayoutDocument['stages'][string] = {}) => {
  const stored = new Map([
    [
      'caelestis.layout.a',
      JSON.stringify({ version: 1, name: 'Groups', stages: { map: arranged } }),
    ],
    ['caelestis.layouts', JSON.stringify({ version: 1, ids: ['a'] })],
    ['caelestis.local.active-layout', 'a'],
  ])
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  const style = document.createElement('style')
  style.textContent = `html, body { margin: 0; height: 100%; overflow: hidden }
#map, .disable-pinch-zoom { position: absolute; inset: 0 }
.disable-pinch-zoom { pointer-events: none }
.disable-pinch-zoom button { pointer-events: auto; inline-size: 40px; block-size: 40px; padding: 0 }
/* Wplace's square buttons, which ours wear on the map. */
.btn-square { inline-size: 40px; block-size: 40px }
.dock { position: absolute; right: 8px; top: 8px }`
  document.head.append(style)
  const map = document.createElement('div')
  map.id = 'map'
  const presses: string[] = []
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'mouseup', 'click'])
    map.addEventListener(type, () => presses.push(type))
  const stage = document.createElement('div')
  stage.className = 'disable-pinch-zoom'
  stage.innerHTML =
    '<div class="dock"><button data-tooltip="Search">S</button><button data-tooltip="Leaderboard">L</button></div>'
  document.body.append(map, stage)
  const search = stage.querySelector('button') as HTMLElement
  let searches = 0
  search.addEventListener('click', () => searches++)
  registerCaelestisUi()
  installLayout()
  return { map, presses, search, searches: () => searches, stored }
}

/**
 * Browser contract: the default Markers group opens its toggles beside it and stays open while
 * they're pressed. A press on the map only closes it, and Escape closes nothing else with it.
 */
export const runOpenGroupContract = async () => {
  // Before the layout, as the app starts them.
  installKeyboardShortcuts('windows-linux')
  const { presses } = mountPage()
  // Wplace's paint drawer, open, which Escape closes when there's nothing over it.
  const drawer = document.createElement('section')
  drawer.style.cssText = 'position: fixed; inset: auto 0 0; pointer-events: none'
  drawer.innerHTML = `<header><button aria-label="Undo"></button><button aria-label="Redo"></button>
    <button aria-label="Close"></button></header>
    <button id="color-1" aria-label="Black" class="ring-primary"></button>
    <button class="btn btn-primary">Paint</button>`
  document.body.append(drawer)
  let drawerClosed = 0
  drawer.querySelector('[aria-label="Close"]')?.addEventListener('click', () => drawerClosed++)
  await settle()
  const group = byId(MARKER_GROUP)
  check('the marker toggles show before their group opens', !MARKERS.some(onScreen))
  check('the group has no name', button(group).getAttribute('aria-label') === 'Markers')

  await browserInput(center(group))
  await settle()
  check('pressing the group did not open its controls', MARKERS.every(onScreen))
  check('the group does not say it is open', button(group).ariaExpanded === 'true')
  const box = group.getBoundingClientRect()
  const boxes = MARKERS.map((id) => byId(id).getBoundingClientRect())
  check(
    'the controls are not beside the group, in order',
    boxes.every((rect, i) => rect.left > (boxes[i - 1]?.right ?? box.right)),
  )

  const lit = () => button(group).ariaPressed === 'true'
  const press = async (id: string) => {
    await browserInput(center(byId(id)))
    await settle()
    check('pressing a control closed the group', MARKERS.every(onScreen))
  }
  // Turn off whatever starts on.
  for (const id of MARKERS) if (button(byId(id)).ariaPressed === 'true') await press(id)
  check('the group shows something on with nothing on', !lit())
  await press('caelestis-target-mode')
  check(
    'Target markers did not turn on',
    button(byId('caelestis-target-mode')).ariaPressed === 'true',
  )
  check('the group does not show that something in it is on', lit())

  await browserInput({ x: 640, y: 700 })
  await settle()
  check('a press on the map left the group open', !MARKERS.some(onScreen))
  check(`closing on the map also pressed it: ${presses}`, presses.length === 0)
  let escapes = 0
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') escapes++
  })
  button(group).focus()
  await browserInput({ key: 'Enter' })
  await settle()
  check('Enter did not move focus into the group', document.activeElement?.id === MARKERS[0])
  await browserInput({ key: 'Escape' })
  await settle()
  check('Escape left the group open', !MARKERS.some(onScreen))
  check('Escape did not give focus back to the group', document.activeElement === group)
  check('closing the group let Escape through', escapes === 0 && drawerClosed === 0)
  await browserInput({ key: 'Escape' })
  check('the next Escape left the paint drawer open', drawerClosed === 1)
  await browserInput({ x: 640, y: 700 })
  check('the map takes no press once the group is closed', presses.includes('click'))
  return { opened: MARKERS.length }
}

/**
 * Browser contract: in edit layout, dropping one control on another groups them, by mouse and by
 * touch, and the open group takes and gives up controls. Wplace's go in where Wplace keeps them.
 */
export const runEditGroupContract = async () => {
  const { search, searches, stored } = mountPage()
  const dock = search.parentElement
  await settle()
  openEditLayout()
  await settle()
  const editor = byId('caelestis-edit-layout')
  const send = async (detail: EditLayoutIntent) => {
    editor.dispatchEvent(new CustomEvent('caelestis-edit-layout-intent', { detail }))
    await settle()
  }

  await dragMouse(center(byId(MEASURE)), () => center(byId(FRIENDS)))
  check('dropping Measure on Friends made no group', onScreen(NEW_GROUP))
  check('the grouped controls still show', !onScreen(MEASURE) && !onScreen(FRIENDS))

  // In from the map, level with the group.
  await dragMouse(
    center(search),
    () => ({ ...center(byId(NEW_GROUP)), x: 900 }),
    () => center(byId(NEW_GROUP)),
  )
  check('Search still shows after going in the group', !search.checkVisibility())
  check('Search was moved in the page', search.parentElement === dock)

  await browserInput(center(byId(NEW_GROUP)))
  await settle()
  check('the group did not open in edit layout', [MEASURE, FRIENDS].every(onScreen))
  check('Search did not open with its group', search.checkVisibility())

  // Out of the group, onto an empty spot of the map, with a finger.
  await browserInput({ screen: { touch: true } })
  await dragFinger(center(byId(MEASURE)), { x: 300, y: 250 })
  await browserInput({ screen: {} })
  const { x, y } = center(byId(MEASURE))
  check(`Measure landed at ${x},${y}`, Math.hypot(x - 300, y - 250) < 16)
  check('the group did not keep its other two', onScreen(NEW_GROUP) && onScreen(FRIENDS))

  const errors: string[] = []
  window.addEventListener('error', (event) => errors.push(event.message))
  await send({ type: 'done' })
  check(`leaving edit layout threw ${errors}`, errors.length === 0)
  await browserInput(center(byId(NEW_GROUP)))
  await settle()
  await browserInput(center(search))
  check('a press on Search in the group did not reach it', searches() === 1)
  const saved = [...stored].find(([key]) => key.startsWith('caelestis.layout.'))?.[1] ?? ''
  check('the group was not saved', saved.includes('"g-1:c-friends,w-search"'))

  openEditLayout()
  await settle()
  await send({ type: 'ungroup', id: 'g-1' })
  check('Ungroup left the group', !onScreen(NEW_GROUP))
  check('Ungroup did not bring its controls back', onScreen(FRIENDS) && search.checkVisibility())
  return { searches: searches() }
}

/**
 * Browser contract: the keyboard goes into a group of Wplace's controls and back out, and a floating
 * group with one control to show has it in the group's own spot.
 */
export const runGroupMembersContract = async () => {
  const spot = { corner: 'tl' as const, dx: 200, dy: 200 }
  const { search, presses } = mountPage({
    docks: { tr: [['g-1:w-search,w-leaderboard', 'w-search', 'w-leaderboard']] },
    floating: { 'g-2:c-measure,c-friends': spot },
  })
  await settle()
  const group = byId(NEW_GROUP)
  button(group).focus()
  await browserInput({ key: 'Enter' })
  await settle()
  check('Enter did not move focus to Search', document.activeElement === search)
  await browserInput({ key: 'Escape' })
  await settle()
  check('Escape did not give focus back from Search', document.activeElement === group)

  // Friends' menu hangs from its control in the group, so a press on the map closes both.
  installRail({
    isOpen: () => false,
    toggleWorld: () => {},
    toggleAlliance: () => {},
    insetAllianceDrawer: () => {},
  })
  startFriends()
  await browserInput(center(byId('caelestis-group-g-2')))
  await settle()
  await browserInput(center(byId(FRIENDS)))
  await settle()
  check('Friends did not open from its group', friendsMenuOpen() && onScreen(FRIENDS))
  await browserInput({ x: 900, y: 700 })
  await settle()
  check('a press on the map left Friends open', !friendsMenuOpen())
  check('a press on the map left its group open', !onScreen(FRIENDS))
  check(`closing both also pressed the map: ${presses}`, presses.length === 0)

  setFeatureOn('measure', false)
  await settle()
  const { x, y } = byId(FRIENDS).getBoundingClientRect()
  setFeatureOn('measure', true)
  check(`Friends alone is at ${x},${y}`, x === 200 && y === 200)
  return { x }
}

/**
 * Browser contract: on a screen too short for its dock, a group opens from the dock's overflow menu,
 * and Wplace's Search from the group. Each Escape closes the top one only, and a press closes every
 * one it lands outside of.
 */
export const runStackedLayersContract = async () => {
  const tl = [
    'c-tile-borders',
    'c-painted-art',
    'c-measure',
    'c-friends',
    'g-1:w-search,w-leaderboard',
    'w-search',
    'w-leaderboard',
  ]
  // Across the screen from the menu, which would otherwise open over it.
  const markers = ['c-colour', 'c-markers', 'c-target', 'c-overflow']
  const { search, presses } = mountPage({
    docks: { tl: [tl], l: [], r: [[`g-markers:${markers}`, ...markers]] },
  })
  const dialog = document.createElement('dialog')
  dialog.innerHTML = '<input />'
  document.body.append(dialog)
  search.addEventListener('click', () => dialog.showModal())
  await browserInput({ screen: { height: 260 } })
  await settle()
  const editor = document.querySelector('caelestis-edit-layout')
  const more = () => {
    const rect = editor?.model.overflow[0]?.rect
    if (rect === undefined) throw new Error('Layout groups: no dock overflows')
    return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }
  }
  /** What's open, top first. */
  const layers = () =>
    [dialog.open && 'Search', search.checkVisibility() && 'group', onScreen(NEW_GROUP) && 'menu']
      .filter((layer) => layer !== false)
      .join(' ')
  const open = async (at: Point, expected: string) => {
    await browserInput(at)
    await settle()
    check(`"${expected}" should be open, not "${layers()}"`, layers() === expected)
  }
  const pressEscape = async (left: string) => {
    await browserInput({ key: 'Escape' })
    await settle()
    check(`Escape should leave "${left}" open, not "${layers()}"`, layers() === left)
  }
  await open(more(), 'menu')
  await open(center(byId(NEW_GROUP)), 'group menu')
  await open(center(search), 'Search group menu')
  await pressEscape('group menu')
  await pressEscape('menu')
  await pressEscape('')

  await open(more(), 'menu')
  await open(center(byId(NEW_GROUP)), 'group menu')
  await open({ x: 900, y: 130 }, '')
  check(`closing the group also pressed the map: ${presses}`, presses.length === 0)

  await open(more(), 'menu')
  await open(center(byId(MARKER_GROUP)), '')
  check('Markers did not open with the menu closing', MARKERS.every(onScreen))
  await open(more(), 'menu')
  check('opening the menu left Markers open', !MARKERS.some(onScreen))
  // From the keyboard too, where no press comes first.
  button(byId(MARKER_GROUP)).focus()
  await browserInput({ key: 'Enter' })
  await settle()
  check('Enter on Markers left the menu open', layers() === '' && MARKERS.every(onScreen))
  await browserInput({ screen: {} })
  return { layers: 3 }
}

Object.assign(window, {
  runOpenGroupContract,
  runEditGroupContract,
  runGroupMembersContract,
  runStackedLayersContract,
})
