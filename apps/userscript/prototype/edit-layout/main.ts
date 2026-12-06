// PROTOTYPE, throwaway: answers "how should edit layout look and behave?" (#1199, map #1195).
// No tests, no persistence: layouts live in memory and reset on reload. Words follow CONTEXT.md.
import chevronDown from '@iconify-icons/pixelarticons/chevron-down'
import chevronLeft from '@iconify-icons/pixelarticons/chevron-left'
import chevronRight from '@iconify-icons/pixelarticons/chevron-right'
import chevronUp from '@iconify-icons/pixelarticons/chevron-up'
import download from '@iconify-icons/pixelarticons/download'
import upload from '@iconify-icons/pixelarticons/upload'
import brush from '@iconify-icons/pixelarticons/brush'
import chart from '@iconify-icons/pixelarticons/chart'
import check from '@iconify-icons/pixelarticons/check'
import clock from '@iconify-icons/pixelarticons/clock'
import colorsSwatch from '@iconify-icons/pixelarticons/colors-swatch'
import crop from '@iconify-icons/pixelarticons/crop'
import eyeClosed from '@iconify-icons/pixelarticons/eye-closed'
import flag from '@iconify-icons/pixelarticons/flag'
import heart from '@iconify-icons/pixelarticons/heart'
import infoBox from '@iconify-icons/pixelarticons/info-box'
import layoutIcon from '@iconify-icons/pixelarticons/layout'
import lock from '@iconify-icons/pixelarticons/lock'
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

type Icon = { body: string; width?: number; height?: number }
const svg = (icon: Icon) =>
  `<svg viewBox="0 0 ${icon.width ?? 24} ${icon.height ?? 24}" fill="currentColor" aria-hidden="true">${icon.body}</svg>`

import {
  type Computed, clone, compute, DOCK_NAMES, type DockId, DOCKS, dockOf, EDGE, emptyDocks, GAP, type Layout,
  place, type Rect, SQUARE, type Size, sideFor, type Target, targetAt as dockTargetAt, WIDGET_WIDTH,
} from './model'

// ---- Model ----------------------------------------------------------------------------------

interface ItemDef {
  readonly id: string
  readonly label: string
  readonly icon: Icon
  readonly owner: 'wplace' | 'caelestis'
  readonly kind: 'control' | 'widget'
  readonly sizes: readonly Size[]
  readonly size: Size
  /** The aria-label or tooltip of the Wplace control this copies, from the captured page. */
  readonly wplace?: string
  readonly locked?: string
  readonly toggle?: boolean
}

// Wplace's controls render from markup captured off wplace.live at build time (see build.mjs), so
// they're Wplace's own buttons and styles. Nothing of Wplace's is committed.
const ITEMS: ItemDef[] = [
  { id: 'w-info', label: 'Info', wplace: 'Info', icon: infoBox, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 's' },
  { id: 'w-zoom-in', label: 'Zoom in', wplace: 'Zoom in', icon: zoomIn, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 's' },
  { id: 'w-zoom-out', label: 'Zoom out', wplace: 'Zoom out', icon: zoomOut, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 's' },
  { id: 'w-profile', label: 'Profile', wplace: 'Show profile', icon: user, owner: 'wplace', kind: 'control', sizes: ['m', 'l'], size: 'l' },
  { id: 'w-store', label: 'Store', wplace: 'Store - Sale: 15% off', icon: shoppingBag, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'w-leaderboard', label: 'Leaderboard', wplace: 'Leaderboard', icon: trophy, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'w-search', label: 'Search', wplace: 'Search', icon: search, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'w-alliance', label: 'Alliance', wplace: 'Alliance', icon: flag, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'w-overlays', label: 'Overlays', wplace: 'Overlays', icon: layoutIcon, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'w-settings', label: 'Settings', wplace: 'Settings', icon: sliders, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'l' },
  { id: 'w-favourites', label: 'Favorite places', wplace: 'Favorite places', icon: heart, owner: 'wplace', kind: 'control', sizes: ['s', 'm', 'l'], size: 'l' },
  { id: 'w-paint', label: 'Paint', wplace: 'Paint', icon: brush, owner: 'wplace', kind: 'control', sizes: ['l'], size: 'l', locked: 'Locked to show what a locked control looks like. Research found moving the paint button safe, so whether it stays locked is still to decide.' },
  { id: 'c-menu', label: 'Caelestis', icon: moon, owner: 'caelestis', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm' },
  { id: 'c-colour', label: 'Colour mode', icon: colorsSwatch, owner: 'caelestis', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm', toggle: true },
  { id: 'c-mismatch', label: 'Mismatch markers', icon: target, owner: 'caelestis', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm', toggle: true },
  { id: 'c-painters', label: 'Painters', icon: users, owner: 'caelestis', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm', toggle: true },
  { id: 'c-claims', label: 'Claims', icon: crop, owner: 'caelestis', kind: 'control', sizes: ['s', 'm', 'l'], size: 'm', toggle: true },
  { id: 'c-countdown', label: 'Charge countdown', icon: clock, owner: 'caelestis', kind: 'widget', sizes: ['s', 'm', 'l'], size: 's' },
  { id: 'c-level', label: 'Level progress', icon: chart, owner: 'caelestis', kind: 'widget', sizes: ['m', 'l'], size: 'm' },
]
const DEF = new Map(ITEMS.map((item) => [item.id, item]))

/** Wplace exactly as it draws itself when signed in, plus the Caelestis rail and countdown. */
const defaultLayout = (name: string): Layout => ({
  name,
  docks: {
    ...emptyDocks(),
    tl: [['w-info', 'w-zoom-in', 'w-zoom-out']],
    tr: [
      ['w-profile', 'w-store', 'w-leaderboard', 'w-search', 'w-alliance', 'w-overlays'],
      ['c-menu', 'c-colour', 'c-mismatch', 'c-painters', 'c-claims'],
    ],
    bl: [['w-settings']],
    br: [['w-favourites']],
    b: [['w-paint'], ['c-countdown']],
  },
  floating: {},
  hidden: ['c-level'],
  sizes: Object.fromEntries(ITEMS.map((item) => [item.id, item.size])),
})

let layouts: Layout[] = [defaultLayout('My layout')]
let active = 0
/** The working copy while in edit layout; null outside it. */
let draft: Layout | null = null
const pressed = new Set<string>()
const current = () => draft ?? layouts[active]!

// ---- Geometry -------------------------------------------------------------------------------

const WPLACE = (window as unknown as { WPLACE: Record<string, string> }).WPLACE

/** DaisyUI's button sizes, as Wplace uses them: btn-sm is 32px, the default 40px, btn-xl 56px. */
const BUTTON_SIZE: Record<Size, string> = { s: 'btn-sm', m: '', l: 'btn-xl' }
const resize = (html: string, size: Size) =>
  html.replace(/class="([^"]*)"/, (_, classes: string) => {
    if (!/\bbtn\b/.test(classes)) return `class="${classes}"`
    const kept = classes.replace(/\b(?:sm:)?btn-(?:xs|sm|md|lg|xl)\b/g, '').replace(/\s+/g, ' ').trim()
    return `class="${kept} ${BUTTON_SIZE[size]}"`
  })

/** A control's markup: Wplace's own captured button, or a Caelestis button in Wplace's button style. */
const controlHtml = (id: string, size: Size) => {
  if (id.startsWith('overflow:'))
    return `<button class="btn btn-square shadow-md" aria-label="More">${svg(OVERFLOW_ARROW[id.slice(9) as DockId]).replace('<svg', '<svg class="size-5"')}</button>`
  const def = DEF.get(id)!
  if (def.wplace !== undefined) {
    const html = WPLACE[def.wplace] ?? `<button class="btn btn-square shadow-md">${svg(def.icon)}</button>`
    // The profile is a round avatar, not a DaisyUI button, so it scales as a whole.
    if (def.id === 'w-profile') return size === 'l' ? html : `<div style="zoom: 0.8">${html}</div>`
    return resize(html, size)
  }
  return `<button class="btn btn-square shadow-md ${BUTTON_SIZE[size]} ${pressed.has(id) ? 'btn-primary' : ''}" aria-label="${def.label}" style="${pressed.has(id) ? '' : 'color: var(--caelestis)'}">${svg(def.icon).replace('<svg', '<svg class="size-5"')}</button>`
}

const measured = new Map<string, { w: number; h: number }>()
let measureBox: HTMLElement | null = null
const measure = (html: string) => {
  const cached = measured.get(html)
  if (cached) return cached
  if (measureBox === null) {
    measureBox = document.createElement('div')
    measureBox.style.cssText = 'position: absolute; left: -9999px; top: 0; visibility: hidden'
    document.getElementById('stage')!.append(measureBox)
  }
  measureBox.innerHTML = html
  const box = (measureBox.firstElementChild as HTMLElement).getBoundingClientRect()
  const result = { w: Math.ceil(box.width), h: Math.ceil(box.height) }
  measured.set(html, result)
  return result
}

const dims = (id: string, layout: Layout) => {
  const def = DEF.get(id)
  if (def === undefined) return measure(controlHtml(id, 'm'))
  const size = layout.sizes[id] ?? def.size
  return def.kind === 'widget' ? { w: WIDGET_WIDTH[size], h: SQUARE[size] } : measure(controlHtml(id, size))
}

const OVERFLOW_ARROW: Record<DockId, Icon> = {
  tl: chevronDown, tr: chevronDown, bl: chevronUp, br: chevronUp, t: chevronDown, b: chevronUp, l: chevronRight, r: chevronLeft,
}

// ---- Rendering ------------------------------------------------------------------------------

const stage = document.getElementById('stage')!
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const elements = new Map<string, HTMLElement>()
const zones = new Map<DockId, HTMLElement>()
let selected: string | null = null
let popover: HTMLElement | null = null
let dragging: { id: string; ghost: HTMLElement; dx: number; dy: number; target: Target | null } | null = null
let countdown = 12 * 60 + 4

const stageSize = () => ({ w: stage.clientWidth, h: stage.clientHeight })

const widgetHtml = (id: string, size: Size) => {
  const time = `${Math.floor(countdown / 60)}:${String(countdown % 60).padStart(2, '0')}`
  if (id === 'c-countdown')
    return size === 's'
      ? `${svg(clock)}<span>${time}</span>`
      : size === 'm'
        ? `${svg(clock)}<span>Full in ${time}</span>`
        : `${svg(clock)}<span>Full in ${time} <span class="sub">18/40</span></span>`
  return size === 'm' ? `${svg(chart)}<span>Lv 12 · 54%</span>` : `${svg(chart)}<span>Level 12 · 54% <span class="sub">2h to 13</span></span>`
}

const itemHtml = (id: string, layout: Layout) => {
  const def = DEF.get(id)
  const size = def ? (layout.sizes[id] ?? def.size) : 'm'
  const inner = def?.kind === 'widget' ? widgetHtml(id, size) : controlHtml(id, size)
  return `${inner}<span class="owner"></span><span class="lock">${svg(lock)}</span>`
}

const elementFor = (id: string) => {
  let el = elements.get(id)
  if (el === undefined) {
    el = document.createElement('div')
    el.dataset.id = id
    el.addEventListener('pointerdown', (event) => onItemPointerDown(event, id))
    stage.append(el)
    elements.set(id, el)
  }
  return el
}

const position = (el: HTMLElement, rect: Rect) => {
  el.style.transform = `translate(${rect.x}px, ${rect.y}px)`
  el.style.width = `${rect.w}px`
  el.style.height = `${rect.h}px`
}

let lastComputed: Computed | null = null

const render = () => {
  const layout = current()
  const { w, h } = stageSize()
  let shown = layout
  // While dragging, every other item makes way for the proposed spot.
  if (dragging?.target) {
    shown = clone(layout)
    place(shown, dragging.id, dragging.target, { w, h }, dims)
  }
  const computed = compute(shown, w, h, dims)
  lastComputed = computed
  const ids = new Set([...ITEMS.map((item) => item.id), ...DOCKS.map((dock) => `overflow:${dock}`)])
  for (const id of ids) {
    const rect = computed.rects.get(id)
    const el = elementFor(id)
    const def = DEF.get(id)
    const size = def ? (shown.sizes[id] ?? def.size) : 'm'
    el.className = [
      'item', `size-${size}`,
      def?.owner ?? 'wplace',
      def?.kind === 'widget' ? 'widget' : '',
      id.startsWith('overflow:') ? 'overflow' : '',
      def?.locked ? 'locked' : '',
      selected === id ? 'selected' : '',
    ].join(' ')
    el.title = def?.label ?? 'More'
    const html = itemHtml(id, shown)
    if (el.dataset.html !== html) {
      el.innerHTML = html
      el.dataset.html = html
    }
    if (dragging?.id === id) continue
    if (rect === undefined) {
      el.style.opacity = '0'
      el.style.pointerEvents = 'none'
      continue
    }
    el.style.opacity = '1'
    el.style.pointerEvents = ''
    position(el, rect)
  }
  for (const dock of DOCKS) {
    let zone = zones.get(dock)
    if (zone === undefined) {
      zone = document.createElement('div')
      zone.className = 'dock-zone'
      zone.innerHTML = `<span>${DOCK_NAMES[dock]}</span>`
      stage.insertBefore(zone, $('edit-panel'))
      zones.set(dock, zone)
    }
    const geometry = computed.docks[dock]
    position(zone, { x: geometry.zone.x - 4, y: geometry.zone.y - 4, w: geometry.zone.w + 8, h: geometry.zone.h + 8 })
    zone.classList.toggle('target', dragging?.target?.kind === 'dock' && dragging.target.dock === dock)
    const label = zone.firstElementChild as HTMLElement
    label.style.cssText = dock.startsWith('b') ? 'bottom: 100%; left: 0' : 'top: 100%; left: 0'
    if (dock === 'tr' || dock === 'r' || dock === 'br') label.style.cssText += '; left: auto; right: 0'
  }
  renderHidden()
  renderState()
}

const renderHidden = () => {
  const tray = $('hidden-tray')
  const layout = current()
  tray.innerHTML = layout.hidden.length ? '' : '<span class="empty">Nothing hidden</span>'
  for (const id of layout.hidden) tray.append(chip(id))
  tray.classList.toggle('target', dragging?.target?.kind === 'hidden')
}

const chip = (id: string) => {
  const def = DEF.get(id)!
  const el = document.createElement('span')
  el.className = `chip ${def.owner}`
  el.innerHTML = `${def.wplace ? (WPLACE[def.wplace]?.match(/<svg[\s\S]*?<\/svg>/)?.[0] ?? svg(def.icon)) : svg(def.icon)}${def.label}`
  el.addEventListener('pointerdown', (event) => startDrag(event, id, true))
  return el
}

const renderState = () => {
  const box = $('state')
  if (!box.classList.contains('show')) return
  box.textContent = JSON.stringify(
    { editing: draft !== null, active: layouts[active]!.name, layouts: layouts.map((each) => each.name), target: dragging?.target ?? null, layout: current() },
    null,
    1,
  )
}

// ---- Normal mode ----------------------------------------------------------------------------

const toast = (text: string) => {
  const el = $('toast')
  el.textContent = text
  el.classList.add('show')
  clearTimeout(Number(el.dataset.timer))
  el.dataset.timer = String(setTimeout(() => el.classList.remove('show'), 1200))
}

const closePopover = () => {
  popover?.remove()
  popover = null
}

/** Opens a popover beside a rect, on the side away from its dock's edge. */
const openPopover = (anchor: Rect, html: string, side: 'down' | 'up' | 'left' | 'right') => {
  closePopover()
  const pop = document.createElement('div')
  pop.className = 'pop'
  pop.innerHTML = html
  stage.append(pop)
  const { w, h } = stageSize()
  const pw = pop.offsetWidth
  const ph = pop.offsetHeight
  let x = side === 'left' ? anchor.x - pw - GAP : side === 'right' ? anchor.x + anchor.w + GAP : anchor.x + anchor.w / 2 - pw / 2
  let y = side === 'up' ? anchor.y - ph - GAP : side === 'down' ? anchor.y + anchor.h + GAP : anchor.y + anchor.h / 2 - ph / 2
  x = Math.min(Math.max(x, EDGE), w - EDGE - pw)
  y = Math.min(Math.max(y, EDGE), h - EDGE - ph)
  pop.style.left = `${x}px`
  pop.style.top = `${y}px`
  pop.addEventListener('pointerdown', (event) => event.stopPropagation())
  popover = pop
  return pop
}

const activate = (id: string) => {
  const rect = lastComputed?.rects.get(id)
  if (id.startsWith('overflow:')) return openOverflow(id.slice(9) as DockId)
  if (id === 'c-menu' && rect) return openMenu(rect, dockOf(current(), id))
  const def = DEF.get(id)!
  if (def.kind === 'widget') return
  if (def.toggle) {
    if (pressed.has(id)) pressed.delete(id)
    else pressed.add(id)
    render()
    return
  }
  toast(`${def.owner === 'wplace' ? 'Wplace' : 'Caelestis'}: ${def.label}`)
}

const openOverflow = (dock: DockId) => {
  const geometry = lastComputed!.docks[dock]
  const pop = openPopover(
    geometry.overflowAt!,
    `<h4>${DOCK_NAMES[dock]}: more</h4>${geometry.overflow
      .map((id) => `<button class="row" data-id="${id}">${svg(DEF.get(id)!.icon)}${DEF.get(id)!.label}</button>`)
      .join('')}`,
    sideFor(dock),
  )
  if (draft !== null) {
    // In edit layout, overflowed items come out as chips you can drag back onto the screen.
    pop.querySelectorAll<HTMLElement>('button.row').forEach((button) => button.replaceWith(chip(button.dataset.id!)))
    return
  }
  pop.querySelectorAll<HTMLElement>('button.row').forEach((button) =>
    button.addEventListener('click', () => {
      closePopover()
      activate(button.dataset.id!)
    }),
  )
}

const openMenu = (rect: Rect, dock: DockId | null) => {
  const pop = openPopover(
    rect,
    `<h4>Caelestis</h4>
     <button class="row" data-act="edit">${svg(layoutIcon)}Edit layout</button>
     <hr><h4>Layouts</h4>
     ${layouts.map((each, i) => `<button class="row" data-act="switch" data-i="${i}">${i === active ? svg(check) : '<svg></svg>'}${each.name}</button>`).join('')}
     <button class="row" data-act="new">${svg(plus)}New layout</button>
     <hr>
     <button class="row" data-act="export">${svg(upload)}Export layout</button>
     <button class="row" data-act="import">${svg(download)}Import layout</button>`,
    dock ? sideFor(dock) : 'down',
  )
  pop.querySelectorAll<HTMLElement>('button.row').forEach((button) =>
    button.addEventListener('click', () => {
      closePopover()
      const act = button.dataset.act
      if (act === 'edit') enterEdit()
      else if (act === 'switch') {
        active = Number(button.dataset.i)
        render()
        toast(`Layout: ${layouts[active]!.name}`)
      } else if (act === 'new') {
        layouts.push({ ...clone(layouts[active]!), name: `Layout ${layouts.length + 1}` })
        active = layouts.length - 1
        enterEdit()
      } else if (act === 'export') openIo('export')
      else if (act === 'import') openIo('import')
    }),
  )
}

const openIo = (mode: 'export' | 'import') => {
  const dialog = $<HTMLDialogElement>('io')
  $('io-title').textContent = mode === 'export' ? `Export "${layouts[active]!.name}"` : 'Paste a layout to import it'
  $<HTMLTextAreaElement>('io-text').value = mode === 'export' ? JSON.stringify(layouts[active], null, 1) : ''
  $('io-apply').style.display = mode === 'import' ? '' : 'none'
  dialog.showModal()
}
$('io-close').addEventListener('click', () => $<HTMLDialogElement>('io').close())
$('io-apply').addEventListener('click', () => {
  try {
    const layout = JSON.parse($<HTMLTextAreaElement>('io-text').value) as Layout
    layouts.push({ ...layout, name: `${layout.name} (imported)` })
    active = layouts.length - 1
    $<HTMLDialogElement>('io').close()
    render()
  } catch {
    toast('That isn’t a layout')
  }
})

// ---- Edit layout ----------------------------------------------------------------------------

const enterEdit = () => {
  draft = clone(layouts[active]!)
  selected = null
  stage.classList.add('editing')
  $<HTMLInputElement>('layout-name').value = draft.name
  render()
}

const leaveEdit = (save: boolean) => {
  if (draft === null) return
  if (save) layouts[active] = draft
  draft = null
  selected = null
  closePopover()
  stage.classList.remove('editing')
  render()
}

$('done').addEventListener('click', () => leaveEdit(true))
$('cancel').addEventListener('click', () => leaveEdit(false))
$('reset').addEventListener('click', () => {
  if (draft === null) return
  draft = { ...defaultLayout(draft.name) }
  selected = null
  closePopover()
  render()
})
$<HTMLInputElement>('layout-name').addEventListener('input', (event) => {
  if (draft) draft.name = (event.target as HTMLInputElement).value
  renderState()
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (popover) closePopover()
  else leaveEdit(true)
})
stage.addEventListener('pointerdown', () => {
  closePopover()
  if (selected) {
    selected = null
    render()
  }
})

const openToolbar = (id: string) => {
  const def = DEF.get(id)!
  const layout = draft!
  const rect = lastComputed!.rects.get(id)!
  const { w, h } = stageSize()
  // Toward the centre, so the toolbar never covers the edge it belongs to.
  const side = Math.abs(rect.x + rect.w / 2 - w / 2) / w > Math.abs(rect.y + rect.h / 2 - h / 2) / h
    ? rect.x < w / 2 ? 'right' : 'left'
    : rect.y < h / 2 ? 'down' : 'up'
  const size = layout.sizes[id] ?? def.size
  // Open past the whole dock, so the toolbar never covers the item's neighbours.
  const dock = dockOf(layout, id)
  const zone = dock ? lastComputed!.docks[dock].zone : null
  const anchor =
    zone === null
      ? rect
      : side === 'left' || side === 'right'
        ? { ...rect, x: zone.x, w: zone.w }
        : { ...rect, y: zone.y, h: zone.h }
  const pop = openPopover(
    anchor,
    `<h4>${def.owner === 'wplace' ? 'Wplace' : 'Caelestis'} ${def.kind}</h4>
     <div style="font-weight:700;margin:0 4px 8px">${def.label}</div>
     <div class="seg">${(['s', 'm', 'l'] as const)
       .map((each) => `<button data-size="${each}" aria-pressed="${each === size}" ${def.sizes.includes(each) && !def.locked ? '' : 'disabled'}>${each.toUpperCase()}</button>`)
       .join('')}</div>
     <hr>
     <button class="row" data-act="hide" ${def.locked ? 'disabled style="opacity:.4"' : ''}>${svg(eyeClosed)}Hide</button>
     ${def.locked ? `<div class="note">${svg(lock).replace('<svg', '<svg width="12" height="12"')} ${def.locked}</div>` : ''}`,
    side,
  )
  pop.querySelectorAll<HTMLButtonElement>('[data-size]').forEach((button) =>
    button.addEventListener('click', () => {
      layout.sizes[id] = button.dataset.size as Size
      render()
      openToolbar(id)
    }),
  )
  pop.querySelector<HTMLButtonElement>('[data-act="hide"]')?.addEventListener('click', () => {
    if (def.locked) return
    place(layout, id, { kind: 'hidden' }, stageSize(), dims)
    selected = null
    closePopover()
    render()
  })
}

// ---- Dragging -------------------------------------------------------------------------------

const DRAG_THRESHOLD = 4

const onItemPointerDown = (event: PointerEvent, id: string) => {
  event.stopPropagation()
  if (draft === null) {
    // Normal mode: a press is a click.
    const up = () => {
      window.removeEventListener('pointerup', up)
      activate(id)
    }
    window.addEventListener('pointerup', up)
    return
  }
  if (id.startsWith('overflow:')) {
    const up = () => {
      window.removeEventListener('pointerup', up)
      openOverflow(id.slice(9) as DockId)
    }
    window.addEventListener('pointerup', up)
    return
  }
  startDrag(event, id, false)
}

const startDrag = (event: PointerEvent, id: string, fromChip: boolean) => {
  event.stopPropagation()
  event.preventDefault()
  const def = DEF.get(id)!
  const origin = { x: event.clientX, y: event.clientY }
  const box = stage.getBoundingClientRect()
  let started = false

  const move = (moveEvent: PointerEvent) => {
    const px = moveEvent.clientX - box.left
    const py = moveEvent.clientY - box.top
    if (!started) {
      if (Math.hypot(moveEvent.clientX - origin.x, moveEvent.clientY - origin.y) < DRAG_THRESHOLD) return
      if (def.locked) {
        const el = elements.get(id)!
        el.classList.remove('shake')
        void el.offsetWidth
        el.classList.add('shake')
        cleanup()
        return
      }
      started = true
      closePopover()
      selected = null
      const el = elementFor(id)
      const { w, h } = dims(id, draft!)
      const rect = lastComputed!.rects.get(id)
      // A chip or an overflowed item has no spot yet, so it grows out of the pointer.
      const from = !fromChip && rect ? rect : { x: px - w / 2, y: py - h / 2, w, h }
      dragging = { id, ghost: el, dx: px - from.x, dy: py - from.y, target: null }
      el.style.opacity = '1'
      el.style.pointerEvents = 'none'
      el.classList.add('dragging')
      position(el, from)
    }
    const drag = dragging!
    const { w, h } = dims(id, draft!)
    const x = px - drag.dx
    const y = py - drag.dy
    drag.ghost.style.transform = `translate(${x}px, ${y}px)`
    drag.target = targetAt(px, py, x, y, w, h)
    const guide = $('float-guide')
    if (drag.target.kind === 'float') {
      guide.style.display = 'block'
      position(guide, { x: drag.target.x, y: drag.target.y, w, h })
    } else guide.style.display = 'none'
    render()
  }

  const up = () => {
    if (started && dragging?.target) place(draft!, id, dragging.target, stageSize(), dims)
    const wasStarted = started
    const el = dragging?.ghost
    dragging = null
    el?.classList.remove('dragging')
    $('float-guide').style.display = 'none'
    cleanup()
    if (!wasStarted && !fromChip) {
      selected = id
      render()
      openToolbar(id)
      return
    }
    render()
  }

  const cleanup = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

/** Where a drop would land: the hidden tray, a dock row and index, or a floating spot. */
const targetAt = (px: number, py: number, x: number, y: number, w: number, h: number): Target => {
  const tray = $('hidden-tray').getBoundingClientRect()
  const box = stage.getBoundingClientRect()
  if (px >= tray.left - box.left && px <= tray.right - box.left && py >= tray.top - box.top && py <= tray.bottom - box.top)
    return { kind: 'hidden' }
  const { w: W, h: H } = stageSize()
  return dockTargetAt(draft!, dragging!.id, dims, W, H, px, py, x, y, w, h)
}

// ---- Prototype chrome -----------------------------------------------------------------------

const tiles = (window as unknown as { TILES: Record<string, string> }).TILES
const map = $('map')
// Tiles keyed "x-y", laid out around the middle of the stage at one map pixel per screen pixel.
const keys = Object.keys(tiles).map((key) => key.split('-').map(Number) as [number, number])
const [x0, x1] = [Math.min(...keys.map(([x]) => x)), Math.max(...keys.map(([x]) => x))]
const [y0, y1] = [Math.min(...keys.map(([, y]) => y)), Math.max(...keys.map(([, y]) => y))]
map.innerHTML = keys
  .map(([x, y]) => `<img src="${tiles[`${x}-${y}`]}" style="position:absolute;left:calc(50% + ${(x - x0) * 1000 - ((x1 - x0 + 1) * 1000) / 2}px);top:calc(50% + ${(y - y0) * 1000 - ((y1 - y0 + 1) * 1000) / 2}px);width:1000px;height:1000px;image-rendering:pixelated" alt="">`)
  .join('')

$<HTMLSelectElement>('screen').addEventListener('change', (event) => {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'fit') stage.classList.remove('sized')
  else {
    const [w, h] = value.split('x')
    stage.classList.add('sized')
    stage.style.setProperty('--w', `${w}px`)
    stage.style.setProperty('--h', `${h}px`)
  }
})
$('toggle-state').addEventListener('click', () => {
  $('state').classList.toggle('show')
  renderState()
})
new ResizeObserver(() => render()).observe(stage)
setInterval(() => {
  countdown = countdown > 0 ? countdown - 1 : 12 * 60 + 4
  render()
}, 1000)
render()
