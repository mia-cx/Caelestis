// PROTOTYPE, throwaway: answers "does edit layout hold up on real Wplace?" (#1200, map #1195).
// Runs on wplace.live as its own userscript. It moves, sizes and hides Wplace's controls with
// stylesheet rules only, matched by label because Wplace re-creates them, and never reparents,
// clicks or dispatches events to a Wplace node (docs/research/wplace-controls.md on
// research/wplace-controls). Layouts live in this browser's localStorage. Words follow CONTEXT.md.
import brush from '@iconify-icons/pixelarticons/brush'
import check from '@iconify-icons/pixelarticons/check'
import chevronDown from '@iconify-icons/pixelarticons/chevron-down'
import chevronLeft from '@iconify-icons/pixelarticons/chevron-left'
import chevronRight from '@iconify-icons/pixelarticons/chevron-right'
import chevronUp from '@iconify-icons/pixelarticons/chevron-up'
import clock from '@iconify-icons/pixelarticons/clock'
import colorsSwatch from '@iconify-icons/pixelarticons/colors-swatch'
import crop from '@iconify-icons/pixelarticons/crop'
import eyeClosed from '@iconify-icons/pixelarticons/eye-closed'
import flag from '@iconify-icons/pixelarticons/flag'
import heart from '@iconify-icons/pixelarticons/heart'
import infoBox from '@iconify-icons/pixelarticons/info-box'
import layoutIcon from '@iconify-icons/pixelarticons/layout'
import lock from '@iconify-icons/pixelarticons/lock'
import login from '@iconify-icons/pixelarticons/login'
import moon from '@iconify-icons/pixelarticons/moon'
import plus from '@iconify-icons/pixelarticons/plus'
import search from '@iconify-icons/pixelarticons/search'
import shoppingBag from '@iconify-icons/pixelarticons/shopping-bag'
import sliders from '@iconify-icons/pixelarticons/sliders'
import target from '@iconify-icons/pixelarticons/target'
import trophy from '@iconify-icons/pixelarticons/trophy'
import user from '@iconify-icons/pixelarticons/user'
import users from '@iconify-icons/pixelarticons/users'
import zoomIn from '@iconify-icons/pixelarticons/zoom-in'
import zoomOut from '@iconify-icons/pixelarticons/zoom-out'
import {
  clone, type Computed, compute, type Dims, DOCK_NAMES, type DockId, DOCKS, dockOf, EDGE, emptyDocks, GAP,
  type Layout, OVERFLOW_SIZE, place, type Rect, SQUARE, type Size, sideFor, type Target, targetAt,
} from '../edit-layout/model'

type Icon = { body: string; width?: number; height?: number }
const svg = (icon: Icon) =>
  `<svg viewBox="0 0 ${icon.width ?? 24} ${icon.height ?? 24}" fill="currentColor" aria-hidden="true">${icon.body}</svg>`

const ROOT_ID = 'caelestis-layout-prototype'
const BUTTON_ID = 'caelestis-layout-prototype-button'
const STORAGE_KEY = 'caelestis-layout-prototype'

// ---- Items ----------------------------------------------------------------------------------

interface ItemDef {
  readonly id: string
  readonly label: string
  readonly icon: Icon
  readonly owner: 'wplace' | 'caelestis'
  readonly kind: 'control' | 'widget'
  readonly sizes: readonly Size[]
  /** The size it has as its owner draws it; any other size scales it with `zoom`. */
  readonly size: Size
  /** Selects the element the layout positions. */
  readonly box: string
  /** Selects the child that scales, when scaling the whole box would scale its popup too. */
  readonly scales?: string
  readonly locked?: string
  readonly hideable?: false
}

const ANY: readonly Size[] = ['s', 'm', 'l']
/** Wplace's map stage. Its docks are this element's children; the paint drawer is one too. */
const STAGE = '.disable-pinch-zoom'
const byTooltip = (tooltip: string) => `${STAGE} > :not(.game-floating-panel) button[data-tooltip="${tooltip}"]`
const wplace = (id: string, label: string, icon: Icon, size: Size, box = byTooltip(label)): ItemDef =>
  ({ id, label, icon, owner: 'wplace', kind: 'control', sizes: ANY, size, box })
const caelestis = (id: string, label: string, icon: Icon, element: string): ItemDef =>
  ({ id, label, icon, owner: 'caelestis', kind: 'control', sizes: ANY, size: 'm', box: `#${element}` })

// Labels are Wplace's English ones. Store carries its sale in the label, so it matches by prefix.
const ITEMS: ItemDef[] = [
  wplace('w-info', 'Info', infoBox, 's'),
  wplace('w-zoom-in', 'Zoom in', zoomIn, 's'),
  wplace('w-zoom-out', 'Zoom out', zoomOut, 's'),
  // Signed out only, and it has no label, so it matches by place: the top-right dock's first button.
  { ...wplace('w-login', 'Log in', login, 'm', `${STAGE} > .right-safe-2 > .flex-col > button.btn-primary`), sizes: ['m'] },
  // The dropdown moves as a whole so its panel stays under the button; only the button scales.
  { ...wplace('w-profile', 'Profile', user, 'l', `${STAGE} .dropdown:has(> [data-tooltip="Show profile"])`), sizes: ['m', 'l'], scales: '[data-tooltip="Show profile"]' },
  wplace('w-store', 'Store', shoppingBag, 'm', `${STAGE} > :not(.game-floating-panel) button[data-tooltip^="Store"]`),
  wplace('w-leaderboard', 'Leaderboard', trophy, 'm'),
  wplace('w-search', 'Search', search, 'm'),
  wplace('w-alliance', 'Alliance', flag, 'm'),
  wplace('w-overlays', 'Overlays', layoutIcon, 'm'),
  wplace('w-settings', 'Settings', sliders, 'l'),
  wplace('w-favourites', 'Favorite places', heart, 'l'),
  {
    ...wplace('w-paint', 'Paint', brush, 'l', `${STAGE} button:has(> .paint-button-content)`), sizes: ['l'],
    locked: 'Locked to show what a locked control looks like. Research found moving the paint button safe, so whether it stays locked is still to decide.',
  },
  { ...wplace('w-welcome', 'What is Wplace?', infoBox, 'l', `${STAGE} button:has(> .what-is-wplace-globe)`), sizes: ['l'] },
  caelestis('c-menu', 'Caelestis', moon, 'caelestis-rail-button'),
  caelestis('c-colour', 'Colour mode', colorsSwatch, 'caelestis-colour-mode'),
  caelestis('c-mismatch', 'Mismatch markers', target, 'caelestis-mismatch-mode'),
  caelestis('c-painters', 'Painters', users, 'caelestis-presence-mode'),
  caelestis('c-claims', 'Claims', crop, 'caelestis-claim-tool-mode'),
  { ...caelestis('c-countdown', 'Charge countdown', clock, 'caelestis-charge-forecast'), kind: 'widget' },
  { ...caelestis('p-layouts', 'Layouts', layoutIcon, BUTTON_ID), size: 's', hideable: false },
]
const DEF = new Map(ITEMS.map((item) => [item.id, item]))

/** Wplace as it draws itself, plus the Caelestis rail and countdown and this prototype's button. */
const defaultLayout = (name: string): Layout => ({
  name,
  docks: {
    ...emptyDocks(),
    tl: [['w-info', 'w-zoom-in', 'w-zoom-out']],
    tr: [
      ['w-login', 'w-profile', 'w-store', 'w-leaderboard', 'w-search', 'w-alliance', 'w-overlays'],
      ['c-menu', 'c-colour', 'c-mismatch', 'c-painters', 'c-claims'],
    ],
    bl: [['w-settings']],
    br: [['w-favourites']],
    b: [['w-paint', 'w-welcome'], ['c-countdown']],
    l: [['p-layouts']],
  },
  floating: {},
  hidden: [],
  sizes: Object.fromEntries(ITEMS.map((item) => [item.id, item.size])),
})

// ---- State ----------------------------------------------------------------------------------

/** Saved layouts; a missing or unreadable entry starts over from the default layout. */
const load = (): { layouts: Layout[]; active: number } => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { layouts: Layout[]; active: number } | null
    if (saved !== null && saved.layouts.length > 0) return saved
  } catch {
    // A prototype's own data; anything unreadable is replaced on the next save.
  }
  return { layouts: [defaultLayout('My layout')], active: 0 }
}
let { layouts, active } = load()
const persist = () => localStorage.setItem(STORAGE_KEY, JSON.stringify({ layouts, active }))

/** The working copy while in edit layout; null outside it. */
let draft: Layout | null = null
const current = () => draft ?? layouts[active]!
let selected: string | null = null
/** The dock whose overflow menu is open outside edit layout. */
let openDock: DockId | null = null
let dragging: { id: string; x: number; y: number; dx: number; dy: number; target: Target | null } | null = null
let lastComputed: Computed | null = null

// ---- Reading the page -----------------------------------------------------------------------

const element = (def: ItemDef) => document.querySelector<HTMLElement>(def.box)
/** On the page as its owner shows it right now. The layout's own `display: none` doesn't count. */
const shownByOwner = (el: HTMLElement | null) =>
  el !== null && !el.hidden && el.style.visibility !== 'hidden' && el.parentElement?.checkVisibility() === true

/** Each item's size before the layout scales it, read off the page. */
const natural = new Map<string, { w: number; h: number }>()
const zooms = new Map<string, number>()
/** Where each item's containing block starts: a transformed Wplace dock moves `position: fixed`. */
const origins = new Map<string, { x: number; y: number }>()
let onPage = new Set<string>()

const measure = () => {
  let changed = false
  for (const def of ITEMS) {
    const rect = element(def)?.getBoundingClientRect()
    if (rect === undefined || rect.width === 0 || rect.height === 0) continue
    const z = zooms.get(def.id) ?? 1
    const size = { w: Math.round(rect.width / z), h: Math.round(rect.height / z) }
    const old = natural.get(def.id)
    if (old?.w === size.w && old.h === size.h) continue
    natural.set(def.id, size)
    changed = true
  }
  return changed
}

const zoomFor = (def: ItemDef, size: Size) => {
  if (size === def.size) return 1
  if (def.kind === 'widget') return SQUARE[size] / SQUARE[def.size]
  return SQUARE[size] / (natural.get(def.id)?.h ?? SQUARE[def.size])
}

const dims: Dims = (id, layout) => {
  const def = DEF.get(id)
  if (def === undefined || !onPage.has(id)) return null
  const base = natural.get(id) ?? { w: OVERFLOW_SIZE, h: OVERFLOW_SIZE }
  const z = zoomFor(def, layout.sizes[id] ?? def.size)
  return { w: base.w * z, h: base.h * z }
}

const containingBlockOrigin = (el: HTMLElement) => {
  for (let node = el.parentElement; node !== null; node = node.parentElement) {
    const s = getComputedStyle(node)
    const contains =
      s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none' ||
      s.perspective !== 'none' || s.filter !== 'none' || s.backdropFilter !== 'none' ||
      /paint|layout|strict|content/.test(s.contain) || /transform|perspective|filter/.test(s.willChange) ||
      s.containerType !== 'normal'
    if (!contains) continue
    const r = node.getBoundingClientRect()
    return { x: r.left + node.clientLeft, y: r.top + node.clientTop }
  }
  return { x: 0, y: 0 }
}

const paintDrawerOpen = () => document.querySelector<HTMLElement>('.game-paint-panel')?.checkVisibility() === true

// ---- Rules ----------------------------------------------------------------------------------

const rulesStyle = document.createElement('style')
rulesStyle.id = 'caelestis-layout-prototype-rules'

/** Fixed rules: Caelestis's own rail overflow gives way to the layout's, and the map dims while editing. */
const BASE_RULES = `
#caelestis-rail-tray[hidden] { display: flex !important; }
#caelestis-rail-more { display: none !important; }
#caelestis-charge-forecast { transform: none !important; }
html.clp-editing #map { filter: brightness(0.4) saturate(0.7) !important; }`

/**
 * Every rule is `!important` in a cascade layer that comes before Wplace's stylesheets. Important
 * declarations in an earlier layer beat later layers and unlayered ones, which is what it takes to
 * outrank Tailwind's layered `[hidden] { display: none !important }`.
 */
const rules = (shown: Layout, rects: Map<string, Rect>) => {
  const out = ['@layer caelestis-layout-prototype {', BASE_RULES]
  for (const def of ITEMS) {
    const rect = rects.get(def.id)
    if (rect === undefined) {
      out.push(`${def.box} { display: none !important; }`)
      continue
    }
    const z = zoomFor(def, shown.sizes[def.id] ?? def.size)
    zooms.set(def.id, z)
    // `zoom` scales the element's own `left` and `top` too, so they're given unscaled.
    const own = def.scales === undefined ? z : 1
    const origin = origins.get(def.id) ?? { x: 0, y: 0 }
    const transition = draft === null ? '' : dragging?.id === def.id ? 'none' : 'left 220ms var(--clp-ease), top 220ms var(--clp-ease)'
    out.push(`${def.box} {
  position: fixed !important; left: ${(rect.x - origin.x) / own}px !important; top: ${(rect.y - origin.y) / own}px !important;
  right: auto !important; bottom: auto !important; margin: 0 !important; max-width: calc(100vw - ${2 * EDGE}px) !important;
  ${own === 1 ? '' : `zoom: ${z} !important;`} ${transition && `transition: ${transition} !important;`}
}`)
    if (def.scales !== undefined && z !== 1) out.push(`${def.box} > ${def.scales} { zoom: ${z} !important; }`)
  }
  out.push(panelRule(rects))
  out.push('}')
  return out.join('\n')
}

// ---- The Caelestis panel follows its button --------------------------------------------------

/** Where the panel's left edge goes while the Caelestis button sits in the left half; null on the right. */
let panelLeft: number | null = null
const PANEL_GAP = 8

const panelRule = (rects: Map<string, Rect>) => {
  const button = rects.get('c-menu')
  panelLeft = button !== undefined && button.x + button.w / 2 < innerWidth / 2 ? button.x + button.w + PANEL_GAP : null
  return panelLeft === null ? '' : `#caelestis-panel { right: auto !important; left: ${panelLeft}px !important; }`
}

/** The panel's pane slides in from the right; on the left it slides in from the left. */
const SLIDE_FROM_LEFT = `
:host([data-clp-side='left']) .pane { transform: translateX(calc(-100% - var(--clp-left, 0px))); }
:host([data-clp-side='left'][data-state='open']) .pane { transform: none; }
:host([data-clp-side='left'][data-state='closing']) .pane { transform: translateX(calc(-100% - var(--clp-left, 0px))); }`

const syncPanelSide = () => {
  const panel = document.getElementById('caelestis-panel')
  if (panel === null) return
  if (panel.shadowRoot !== null && panel.shadowRoot.getElementById('clp-side') === null) {
    const style = document.createElement('style')
    style.id = 'clp-side'
    style.textContent = SLIDE_FROM_LEFT
    panel.shadowRoot.append(style)
  }
  if (panelLeft === null) panel.removeAttribute('data-clp-side')
  else {
    panel.setAttribute('data-clp-side', 'left')
    panel.style.setProperty('--clp-left', `${panelLeft}px`)
  }
}

const writeRules = (text: string) => {
  if (rulesStyle.textContent !== text) rulesStyle.textContent = text
}

// ---- Overlay --------------------------------------------------------------------------------

const UI_CSS = `
:root { --clp-ease: cubic-bezier(0.2, 0.8, 0.2, 1); }
#${ROOT_ID} {
  --ink: #2a2a3a; --paper: #fff; --shade: rgb(0 0 0 / 0.3); --primary: #0069ff; --caelestis: #6b5cff;
  position: fixed; inset: 0; z-index: 2147483000; pointer-events: none;
  font: 13px/1.35 ui-sans-serif, system-ui, sans-serif; color: var(--ink);
}
#${ROOT_ID} * { box-sizing: border-box; }
#${ROOT_ID}.editing { pointer-events: auto; touch-action: none; user-select: none; }
#${ROOT_ID} .clp-live { pointer-events: auto; }
#${BUTTON_ID} { color: var(--caelestis); }
#${BUTTON_ID} svg, #${ROOT_ID} .clp-overflow svg { width: 20px; height: 20px; }
#${ROOT_ID} .clp-overflow { position: absolute; }
#${ROOT_ID} .clp-zone {
  position: absolute; border: 2px dashed rgb(255 255 255 / 0.4); border-radius: 4px; display: none; pointer-events: none;
  transition: border-color 120ms, background 120ms, left 220ms var(--clp-ease), top 220ms var(--clp-ease), width 220ms var(--clp-ease), height 220ms var(--clp-ease);
}
#${ROOT_ID}.editing .clp-zone { display: block; }
#${ROOT_ID} .clp-zone span { position: absolute; font: 11px/1 ui-monospace, monospace; color: rgb(255 255 255 / 0.75); white-space: nowrap; padding: 3px 4px; }
#${ROOT_ID} .clp-zone.target { border-color: #fff; background: rgb(255 255 255 / 0.12); }
#${ROOT_ID} .clp-handle {
  position: absolute; display: none; cursor: grab; border-radius: 6px;
  transition: left 220ms var(--clp-ease), top 220ms var(--clp-ease), width 220ms var(--clp-ease), height 220ms var(--clp-ease);
}
#${ROOT_ID}.editing .clp-handle.on { display: block; }
#${ROOT_ID} .clp-handle::before { content: ''; position: absolute; left: -5px; top: -5px; width: 10px; height: 10px; border: 2px solid var(--ink); background: #fff; }
#${ROOT_ID} .clp-handle.caelestis::before { background: var(--caelestis); }
#${ROOT_ID} .clp-handle.locked { cursor: not-allowed; }
#${ROOT_ID} .clp-handle .clp-lock { position: absolute; right: -6px; bottom: -6px; width: 16px; height: 16px; background: var(--ink); color: #fff; display: none; place-items: center; }
#${ROOT_ID} .clp-handle.locked .clp-lock { display: grid; }
#${ROOT_ID} .clp-lock svg { width: 12px; height: 12px; }
#${ROOT_ID} .clp-handle.selected { outline: 3px solid #ffd84d; outline-offset: 3px; }
#${ROOT_ID} .clp-handle.dragging { transition: none; cursor: grabbing; box-shadow: 6px 8px 0 var(--shade); }
#${ROOT_ID} .clp-handle.shake { animation: clp-shake 260ms; }
@keyframes clp-shake { 25% { translate: -4px 0; } 75% { translate: 4px 0; } }
#${ROOT_ID} .clp-guide { position: absolute; border: 2px dotted #ffd84d; pointer-events: none; display: none; }
#${ROOT_ID} .clp-pop {
  position: absolute; z-index: 3; background: var(--paper); border: 2px solid var(--ink); box-shadow: 3px 3px 0 var(--shade);
  padding: 6px; min-width: 180px; pointer-events: auto;
}
#${ROOT_ID} h4 { margin: 2px 4px 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.6; }
#${ROOT_ID} button.clp-row { display: flex; gap: 8px; align-items: center; width: 100%; text-align: left; background: none; border: 0; padding: 6px; font: inherit; color: inherit; cursor: pointer; }
#${ROOT_ID} button.clp-row:hover { background: #eef; }
#${ROOT_ID} button.clp-row:disabled { opacity: 0.4; cursor: not-allowed; }
#${ROOT_ID} button.clp-row svg { width: 16px; height: 16px; flex: none; }
#${ROOT_ID} hr { border: 0; border-top: 1px solid #ddd; margin: 4px 0; }
#${ROOT_ID} .clp-seg { display: flex; gap: 4px; }
#${ROOT_ID} .clp-seg button { flex: 1; font: 700 12px/1 ui-monospace, monospace; padding: 6px 8px; border: 2px solid var(--ink); background: #fff; color: var(--ink); cursor: pointer; }
#${ROOT_ID} .clp-seg button[aria-pressed='true'] { background: var(--ink); color: #fff; }
#${ROOT_ID} .clp-seg button:disabled { opacity: 0.3; cursor: not-allowed; }
#${ROOT_ID} .clp-note { font-size: 12px; opacity: 0.7; margin: 6px 4px 2px; max-width: 240px; }
#${ROOT_ID} .clp-panel {
  position: absolute; left: 50%; top: 50%; translate: -50% -50%; z-index: 2; display: none;
  width: min(340px, calc(100% - 140px)); background: var(--paper); border: 2px solid var(--ink); box-shadow: 4px 4px 0 var(--shade); padding: 12px;
}
#${ROOT_ID}.editing .clp-panel { display: block; }
#${ROOT_ID} .clp-panel input { width: 100%; font: 700 15px/1.2 ui-sans-serif, system-ui, sans-serif; color: var(--ink); background: #fff; border: 2px solid var(--ink); padding: 6px 8px; user-select: text; }
#${ROOT_ID} .clp-panel h4 { margin: 12px 0 6px; }
#${ROOT_ID} .clp-tray { min-height: 52px; border: 2px dashed #bbb; padding: 6px; display: flex; flex-wrap: wrap; gap: 6px; transition: background 120ms, border-color 120ms; }
#${ROOT_ID} .clp-tray.target { border-color: var(--ink); background: #f3f3ff; }
#${ROOT_ID} .clp-tray .empty { opacity: 0.5; font-size: 12px; align-self: center; }
#${ROOT_ID} .clp-chip { display: inline-flex; gap: 6px; align-items: center; padding: 4px 8px; border: 2px solid var(--ink); background: #fff; cursor: grab; font-size: 12px; touch-action: none; }
#${ROOT_ID} .clp-chip svg { width: 14px; height: 14px; }
#${ROOT_ID} .clp-chip.caelestis { color: var(--caelestis); }
#${ROOT_ID} .clp-actions { display: flex; gap: 6px; margin-top: 12px; }
#${ROOT_ID} .clp-actions button { flex: 1; font: 700 13px/1 ui-sans-serif, system-ui, sans-serif; padding: 8px; border: 2px solid var(--ink); background: #fff; color: var(--ink); cursor: pointer; box-shadow: 2px 2px 0 var(--shade); }
#${ROOT_ID} .clp-actions button.primary { background: var(--primary); color: #fff; }
#${ROOT_ID} .clp-hint { font-size: 11px; opacity: 0.6; margin-top: 8px; }
#${ROOT_ID} .clp-toast { position: absolute; left: 50%; top: 40%; translate: -50%; background: var(--ink); color: #fff; padding: 6px 10px; font: 12px/1 ui-monospace, monospace; z-index: 4; opacity: 0; transition: opacity 200ms; }
#${ROOT_ID} .clp-toast.show { opacity: 1; }
@media (prefers-reduced-motion: reduce) { #${ROOT_ID} .clp-handle, #${ROOT_ID} .clp-zone { transition: none; } }`

const root = document.createElement('div')
root.id = ROOT_ID
root.innerHTML = `
  <button id="${BUTTON_ID}" class="btn btn-square btn-sm shadow-md clp-live" aria-label="Layouts" title="Layouts (Caelestis prototype)">${svg(layoutIcon)}</button>
  <div class="clp-guide"></div>
  <div class="clp-panel">
    <input aria-label="Layout name" />
    <h4>Hidden</h4>
    <div class="clp-tray"></div>
    <div class="clp-hint">Drag an item here to hide it, or drag a hidden one out to a dock. Drop anywhere outside the docks to float it. Tap an item for its size.</div>
    <div class="clp-actions">
      <button data-act="reset">Reset</button>
      <button data-act="cancel">Cancel</button>
      <button data-act="done" class="primary">Done</button>
    </div>
  </div>
  <div class="clp-toast"></div>`
const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
const layoutsButton = $<HTMLButtonElement>(`#${BUTTON_ID}`)
const guide = $('.clp-guide')
const nameInput = $<HTMLInputElement>('.clp-panel input')
const tray = $('.clp-tray')
const handles = new Map<string, HTMLElement>()
const zones = new Map<DockId, HTMLElement>()
const overflowButtons = new Map<DockId, HTMLButtonElement>()
let popover: HTMLElement | null = null

const viewport = () => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })

const setRect = (el: HTMLElement, rect: Rect) => {
  el.style.left = `${rect.x}px`
  el.style.top = `${rect.y}px`
  el.style.width = `${rect.w}px`
  el.style.height = `${rect.h}px`
}

/** Overflow buttons point away from their dock's edge. */
const OVERFLOW_CARET: Record<DockId, Icon> = {
  tl: chevronDown, tr: chevronDown, bl: chevronUp, br: chevronUp, t: chevronDown, b: chevronUp, l: chevronRight, r: chevronLeft,
}

const handleFor = (id: string) => {
  let el = handles.get(id)
  if (el !== undefined) return el
  el = document.createElement('div')
  el.innerHTML = `<span class="clp-lock">${svg(lock)}</span>`
  el.addEventListener('pointerdown', (event) => startDrag(event, id, false))
  root.insertBefore(el, guide)
  handles.set(id, el)
  return el
}

const overflowButtonFor = (dock: DockId) => {
  let el = overflowButtons.get(dock)
  if (el !== undefined) return el
  el = document.createElement('button')
  el.className = 'btn btn-square shadow-md clp-overflow clp-live'
  el.setAttribute('aria-label', `More in ${DOCK_NAMES[dock].toLowerCase()}`)
  el.innerHTML = svg(OVERFLOW_CARET[dock])
  el.addEventListener('click', () => {
    if (draft !== null) return openOverflowChips(dock)
    openDock = openDock === dock ? null : dock
    render()
  })
  root.insertBefore(el, guide)
  overflowButtons.set(dock, el)
  return el
}

const zoneFor = (dock: DockId) => {
  let el = zones.get(dock)
  if (el !== undefined) return el
  el = document.createElement('div')
  el.className = 'clp-zone'
  el.innerHTML = `<span>${DOCK_NAMES[dock]}</span>`
  const label = el.firstElementChild as HTMLElement
  label.style.cssText = `${dock.startsWith('b') ? 'bottom' : 'top'}: 100%; ${dock === 'tr' || dock === 'r' || dock === 'br' ? 'right' : 'left'}: 0`
  root.prepend(el)
  zones.set(dock, el)
  return el
}

/** Outside edit layout, an open overflow menu shows the real controls in a line away from its dock. */
const showOverflow = (computed: Computed, shown: Layout, W: number, H: number) => {
  if (openDock === null || draft !== null) return
  const geometry = computed.docks[openDock]
  const at = geometry.overflowAt
  if (at === null) {
    openDock = null
    return
  }
  const side = sideFor(openDock)
  let cursor = 0
  for (const id of geometry.overflow) {
    const { w, h } = dims(id, shown)!
    const along = side === 'up' || side === 'down'
    const x = side === 'left' ? at.x - GAP - cursor - w : side === 'right' ? at.x + at.w + GAP + cursor : at.x + at.w / 2 - w / 2
    const y = side === 'up' ? at.y - GAP - cursor - h : side === 'down' ? at.y + at.h + GAP + cursor : at.y + at.h / 2 - h / 2
    computed.rects.set(id, { x: Math.min(Math.max(x, EDGE), W - EDGE - w), y: Math.min(Math.max(y, EDGE), H - EDGE - h), w, h })
    cursor += (along ? h : w) + GAP
  }
}

let trayKey = ''

const render = () => {
  if (draft !== null && paintDrawerOpen()) leaveEdit(false)
  onPage = new Set(ITEMS.filter((def) => shownByOwner(element(def))).map((def) => def.id))
  measure()
  const { w: W, h: H } = viewport()
  const layout = current()
  let shown = layout
  // While dragging, every other item makes way for the proposed spot.
  if (dragging?.target) {
    shown = clone(layout)
    place(shown, dragging.id, dragging.target, { w: W, h: H }, dims)
  }
  const computed = compute(shown, W, H, dims)
  lastComputed = computed
  showOverflow(computed, shown, W, H)
  const rects = new Map(computed.rects)
  if (dragging !== null) {
    const size = dims(dragging.id, shown)
    if (size !== null) rects.set(dragging.id, { x: dragging.x, y: dragging.y, ...size })
  }

  // Write, then correct for any containing block the write revealed: a dock that collapses once its
  // controls are fixed, or a transformed one, moves where `left` and `top` count from.
  writeRules(rules(shown, rects))
  let moved = false
  for (const def of ITEMS) {
    const el = element(def)
    if (el === null || !onPage.has(def.id)) continue
    const origin = containingBlockOrigin(el)
    const old = origins.get(def.id)
    if (old?.x === origin.x && old.y === origin.y) continue
    origins.set(def.id, origin)
    moved = true
  }
  if (moved) writeRules(rules(shown, rects))
  syncPanelSide()
  if (measure()) schedule()

  for (const def of ITEMS) {
    const el = handleFor(def.id)
    const rect = rects.get(def.id)
    el.className = [
      'clp-handle', def.owner, rect === undefined ? '' : 'on', def.locked ? 'locked' : '',
      selected === def.id ? 'selected' : '', dragging?.id === def.id ? 'dragging' : '',
    ].join(' ')
    el.title = def.label
    if (rect !== undefined) setRect(el, rect)
  }
  for (const dock of DOCKS) {
    const geometry = computed.docks[dock]
    const button = overflowButtonFor(dock)
    button.style.display = geometry.overflowAt === null ? 'none' : ''
    if (geometry.overflowAt !== null) setRect(button, geometry.overflowAt)
    button.classList.toggle('btn-primary', openDock === dock)
    const zone = zoneFor(dock)
    setRect(zone, { x: geometry.zone.x - 4, y: geometry.zone.y - 4, w: geometry.zone.w + 8, h: geometry.zone.h + 8 })
    zone.classList.toggle('target', dragging?.target?.kind === 'dock' && dragging.target.dock === dock)
  }
  const key = `${layout.hidden.join()}|${dragging?.target?.kind === 'hidden'}`
  if (key !== trayKey) {
    trayKey = key
    tray.replaceChildren(...layout.hidden.map(chip))
    if (layout.hidden.length === 0) tray.innerHTML = '<span class="empty">Nothing hidden</span>'
    tray.classList.toggle('target', dragging?.target?.kind === 'hidden')
  }
}

let scheduled = false
const schedule = () => {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    render()
  })
}

const chip = (id: string) => {
  const def = DEF.get(id)!
  const el = document.createElement('span')
  el.className = `clp-chip ${def.owner}`
  const live = element(def)?.querySelector('svg')?.outerHTML
  el.innerHTML = `${live ?? svg(def.icon)}${def.label}`
  el.addEventListener('pointerdown', (event) => startDrag(event, id, true))
  return el
}

// ---- Popovers -------------------------------------------------------------------------------

const toast = (text: string) => {
  const el = $('.clp-toast')
  el.textContent = text
  el.classList.add('show')
  clearTimeout(Number(el.dataset.timer))
  el.dataset.timer = String(setTimeout(() => el.classList.remove('show'), 1600))
}

const closePopover = () => {
  popover?.remove()
  popover = null
}

/** Opens a popover beside a rect, on the given side, kept on screen. */
const openPopover = (anchor: Rect, html: string, side: 'down' | 'up' | 'left' | 'right') => {
  closePopover()
  const pop = document.createElement('div')
  pop.className = 'clp-pop'
  pop.innerHTML = html
  root.append(pop)
  const { w, h } = viewport()
  const pw = pop.offsetWidth
  const ph = pop.offsetHeight
  const x = side === 'left' ? anchor.x - pw - GAP : side === 'right' ? anchor.x + anchor.w + GAP : anchor.x + anchor.w / 2 - pw / 2
  const y = side === 'up' ? anchor.y - ph - GAP : side === 'down' ? anchor.y + anchor.h + GAP : anchor.y + anchor.h / 2 - ph / 2
  pop.style.left = `${Math.min(Math.max(x, EDGE), w - EDGE - pw)}px`
  pop.style.top = `${Math.min(Math.max(y, EDGE), h - EDGE - ph)}px`
  pop.addEventListener('pointerdown', (event) => event.stopPropagation())
  popover = pop
  return pop
}

const openMenu = () => {
  const rect = lastComputed?.rects.get('p-layouts')
  if (rect === undefined) return
  const dock = dockOf(current(), 'p-layouts')
  const pop = openPopover(
    rect,
    `<h4>Caelestis · prototype</h4>
     <button class="clp-row" data-act="edit">${svg(layoutIcon)}Edit layout</button>
     <hr><h4>Layouts</h4>
     ${layouts.map((each, i) => `<button class="clp-row" data-act="switch" data-i="${i}">${i === active ? svg(check) : '<svg></svg>'}${each.name.replace(/</g, '&lt;')}</button>`).join('')}
     <button class="clp-row" data-act="new">${svg(plus)}New layout</button>`,
    dock ? sideFor(dock) : 'right',
  )
  pop.querySelectorAll<HTMLElement>('button.clp-row').forEach((button) =>
    button.addEventListener('click', () => {
      closePopover()
      const act = button.dataset.act
      if (act === 'edit') enterEdit()
      else if (act === 'switch') {
        active = Number(button.dataset.i)
        persist()
        render()
        toast(`Layout: ${layouts[active]!.name}`)
      } else if (act === 'new') {
        layouts.push({ ...clone(layouts[active]!), name: `Layout ${layouts.length + 1}` })
        active = layouts.length - 1
        persist()
        enterEdit()
      }
    }),
  )
}
layoutsButton.addEventListener('click', () => (popover ? closePopover() : openMenu()))

/** In edit layout, an overflow menu lists its items as chips to drag back onto the screen. */
const openOverflowChips = (dock: DockId) => {
  const geometry = lastComputed!.docks[dock]
  const pop = openPopover(geometry.overflowAt!, `<h4>${DOCK_NAMES[dock]}: more</h4>`, sideFor(dock))
  pop.append(...geometry.overflow.map(chip))
}

const openToolbar = (id: string) => {
  const def = DEF.get(id)!
  const layout = draft!
  const rect = lastComputed!.rects.get(id)!
  const { w, h } = viewport()
  // Toward the centre, so the toolbar never covers the edge it belongs to.
  const side = Math.abs(rect.x + rect.w / 2 - w / 2) / w > Math.abs(rect.y + rect.h / 2 - h / 2) / h
    ? rect.x < w / 2 ? 'right' : 'left'
    : rect.y < h / 2 ? 'down' : 'up'
  const size = layout.sizes[id] ?? def.size
  // Open past the whole dock, so the toolbar never covers the item's neighbours.
  const dock = dockOf(layout, id)
  const zone = dock ? lastComputed!.docks[dock].zone : null
  const anchor = zone === null ? rect : side === 'left' || side === 'right' ? { ...rect, x: zone.x, w: zone.w } : { ...rect, y: zone.y, h: zone.h }
  const hideable = !def.locked && def.hideable !== false
  const pop = openPopover(
    anchor,
    `<h4>${def.owner === 'wplace' ? 'Wplace' : 'Caelestis'} ${def.kind}</h4>
     <div style="font-weight:700;margin:0 4px 8px">${def.label}</div>
     <div class="clp-seg">${(['s', 'm', 'l'] as const)
       .map((each) => `<button data-size="${each}" aria-pressed="${each === size}" ${def.sizes.includes(each) && !def.locked ? '' : 'disabled'}>${each.toUpperCase()}</button>`)
       .join('')}</div>
     <hr>
     <button class="clp-row" data-act="hide" ${hideable ? '' : 'disabled'}>${svg(eyeClosed)}Hide</button>
     ${def.locked ? `<div class="clp-note">${def.locked}</div>` : ''}
     ${def.hideable === false ? '<div class="clp-note">Opens edit layout, so it always shows.</div>' : ''}`,
    side,
  )
  pop.querySelectorAll<HTMLButtonElement>('[data-size]').forEach((button) =>
    button.addEventListener('click', () => {
      layout.sizes[id] = button.dataset.size as Size
      render()
      openToolbar(id)
    }),
  )
  pop.querySelector<HTMLButtonElement>('[data-act="hide"]')!.addEventListener('click', () => {
    place(layout, id, { kind: 'hidden' }, viewport(), dims)
    selected = null
    closePopover()
    render()
  })
}

// ---- Edit layout ----------------------------------------------------------------------------

/** Body children made inert while editing, so Wplace and Caelestis take no pointer or focus. */
let inerted: Element[] = []

const enterEdit = () => {
  if (paintDrawerOpen()) {
    toast('Close the paint drawer to edit the layout')
    return
  }
  draft = clone(layouts[active]!)
  selected = null
  openDock = null
  closePopover()
  inerted = [...document.body.children].filter((el) => el !== root && !el.hasAttribute('inert'))
  for (const el of inerted) el.setAttribute('inert', '')
  if (document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)) document.activeElement.blur()
  document.documentElement.classList.add('clp-editing')
  root.classList.add('editing')
  nameInput.value = draft.name
  render()
}

const leaveEdit = (save: boolean) => {
  if (draft === null) return
  if (save) {
    layouts[active] = draft
    persist()
  }
  draft = null
  dragging = null
  selected = null
  closePopover()
  for (const el of inerted) el.removeAttribute('inert')
  inerted = []
  document.documentElement.classList.remove('clp-editing')
  root.classList.remove('editing')
  render()
}

$('[data-act="done"]').addEventListener('click', () => leaveEdit(true))
$('[data-act="cancel"]').addEventListener('click', () => leaveEdit(false))
$('[data-act="reset"]').addEventListener('click', () => {
  if (draft === null) return
  draft = defaultLayout(draft.name)
  selected = null
  closePopover()
  render()
})
nameInput.addEventListener('input', () => {
  if (draft) draft.name = nameInput.value
})

// While editing, no input reaches Wplace: the overlay stops what lands on it, and keys stop at the
// window before Wplace's document listeners see them.
for (const type of [
  'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick',
  'contextmenu', 'touchstart', 'touchmove', 'touchend', 'keydown', 'keyup', 'keypress',
])
  root.addEventListener(type, (event) => {
    if (draft !== null) event.stopPropagation()
  })
root.addEventListener('wheel', (event) => {
  if (draft === null) return
  event.stopPropagation()
  event.preventDefault()
}, { passive: false })
for (const type of ['keydown', 'keyup', 'keypress'])
  window.addEventListener(type, (event) => {
    const key = (event as KeyboardEvent).key
    if (draft === null) {
      if (type === 'keydown' && key === 'Escape' && (popover !== null || openDock !== null)) {
        closePopover()
        openDock = null
        render()
      }
      return
    }
    event.stopImmediatePropagation()
    if (type !== 'keydown' || key !== 'Escape') return
    if (popover !== null) closePopover()
    else leaveEdit(true)
  }, true)
root.addEventListener('pointerdown', (event) => {
  if (draft === null || event.target !== root) return
  closePopover()
  if (selected !== null) {
    selected = null
    render()
  }
})
// Outside edit layout, a click anywhere else closes our menus after the click has done its job.
window.addEventListener('click', (event) => {
  if (draft !== null) return
  const inside = (el: Element | null) => el !== null && el.contains(event.target as Node)
  if (popover !== null && !inside(popover) && !inside(layoutsButton)) closePopover()
  if (openDock !== null && !inside(overflowButtons.get(openDock) ?? null)) {
    openDock = null
    schedule()
  }
}, true)

// ---- Dragging -------------------------------------------------------------------------------

const DRAG_THRESHOLD = 4

const startDrag = (event: PointerEvent, id: string, fromChip: boolean) => {
  if (draft === null) return
  event.stopPropagation()
  event.preventDefault()
  const def = DEF.get(id)!
  const origin = { x: event.clientX, y: event.clientY }
  let started = false

  const move = (moveEvent: PointerEvent) => {
    const px = moveEvent.clientX
    const py = moveEvent.clientY
    if (!started) {
      if (Math.hypot(px - origin.x, py - origin.y) < DRAG_THRESHOLD) return
      if (def.locked) {
        const el = handleFor(id)
        el.classList.remove('shake')
        void el.offsetWidth
        el.classList.add('shake')
        cleanup()
        return
      }
      started = true
      closePopover()
      selected = null
      const { w, h } = dims(id, draft!) ?? { w: OVERFLOW_SIZE, h: OVERFLOW_SIZE }
      const rect = lastComputed!.rects.get(id)
      // A chip or an overflowed item has no spot yet, so it grows out of the pointer.
      const from = !fromChip && rect ? rect : { x: px - w / 2, y: py - h / 2 }
      dragging = { id, x: from.x, y: from.y, dx: px - from.x, dy: py - from.y, target: null }
    }
    const drag = dragging!
    const { w, h } = dims(id, draft!) ?? { w: OVERFLOW_SIZE, h: OVERFLOW_SIZE }
    drag.x = px - drag.dx
    drag.y = py - drag.dy
    drag.target = hiddenTrayAt(px, py)
      ? { kind: 'hidden' }
      : targetAt(draft!, id, dims, viewport().w, viewport().h, px, py, drag.x, drag.y, w, h)
    if (drag.target.kind === 'float') {
      guide.style.display = 'block'
      setRect(guide, { x: drag.target.x, y: drag.target.y, w, h })
    } else guide.style.display = 'none'
    render()
  }

  const up = () => {
    cleanup()
    if (started && dragging?.target) {
      if (dragging.target.kind === 'hidden' && def.hideable === false) toast(`${def.label} always shows`)
      else place(draft!, id, dragging.target, viewport(), dims)
    }
    dragging = null
    guide.style.display = 'none'
    if (!started && !fromChip) {
      selected = id
      render()
      openToolbar(id)
      return
    }
    render()
  }

  // On the window's capture phase: the overlay stops these from bubbling, and a chip being dragged
  // is rebuilt under the pointer.
  const cleanup = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', up, true)
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', up, true)
}

const hiddenTrayAt = (px: number, py: number) => {
  const box = tray.getBoundingClientRect()
  return px >= box.left && px <= box.right && py >= box.top && py <= box.bottom
}

// ---- Start ----------------------------------------------------------------------------------

const start = () => {
  const ui = document.createElement('style')
  ui.id = 'caelestis-layout-prototype-ui'
  ui.textContent = UI_CSS
  document.head.append(ui)
  document.head.prepend(rulesStyle)
  document.body.append(root)
  // Wplace re-creates its controls and moves its docks; every change outside the map and this
  // overlay re-reads the page.
  new MutationObserver((records) => {
    if (records.some((record) => !root.contains(record.target) && !(record.target as Element).closest?.('#map'))) schedule()
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-label', 'data-tooltip'] })
  window.addEventListener('resize', schedule)
  render()
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
else start()
