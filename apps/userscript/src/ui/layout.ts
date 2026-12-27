import * as m from '@caelestis/i18n/messages'
import {
  activeLayout,
  addLayout,
  applyLayoutDocument,
  awayFromDock,
  DOCKS,
  type DockId,
  type DropTarget,
  dockOfItem,
  dropTarget,
  duplicateLayout,
  type Extent,
  ITEM_SIZE_PX,
  type ItemSize,
  isMenuDock,
  type Layout,
  type LayoutDocument,
  type LayoutLibrary,
  type LayoutRect,
  layoutChanges,
  layoutGeometry,
  layoutIndex,
  MENU_DOCKS,
  type MenuDockId,
  moveItem,
  OVERFLOW_BUTTON,
  parseLayoutDocument,
  parseLayoutIndex,
  pressMotion,
  readLayoutLibrary,
  removeLayout,
  renameLayout,
  resizeItem,
  type Stage,
  type StageDockId,
  type StageGeometry,
  type StageLayout,
  setLayoutStages,
  stageOfItem,
  switchLayout,
  untouchedItems,
  uuidV7,
} from '@caelestis/shared'
import type {
  CaelestisElement,
  EditLayoutIntent,
  EditLayoutModel,
  EditLayoutSide,
} from '@caelestis/ui/elements'
import { PANEL_ID } from '../chrome-ids.js'
import { onClaimEditorChange } from '../claim-editor.js'
import { log } from '../debug.js'
import { errorText } from '../error-text.js'
import { featureOn, onFeatureChange } from '../feature-switches.js'
import { hasServer } from '../server-connections.js'
import { onStateChange } from '../settings.js'
import {
  deleteStoredValue,
  onStoredValueChange,
  storedValue,
  storeValue,
} from '../stored-values.js'
import { isWplaceMutation } from '../wplace-dom.js'
import { isPaintOpen } from '../wplace-paint.js'
import { keepChargeForecastAbove, positionChargeForecast } from './charge-forecast.js'
import {
  drawnEventControls,
  eventPlacePicker,
  followEventControls,
  writeEventRules,
} from './event-controls.js'
import {
  DEFAULT_LAYOUT,
  LAYOUT_ITEMS,
  type LayoutItem,
  layoutItem,
  OWNER_PLACEMENT,
  PROFILE_DROPDOWN,
  PROFILE_RING,
  type StageName,
} from './layout-items.js'
import { LEVEL_CALCULATOR_ID } from './level-calculator.js'
import { EDGE, EDITOR_LAYER, PANEL_CONTROL_LAYER } from './metrics.js'
import { showAmbientToast } from './notification-host.js'
import { MENU_SPOT, menuDockLists, menuSpots, shownWithin, uncovered } from './profile-menu.js'
import { positionRail, railContainer } from './rail.js'
import { wearWplaceButton } from './rail-button.js'
import { applyWplaceTheme, wplaceUiGap } from './theme.js'

/**
 * The active layout on Wplace's map stage and the Caelestis panel's stage, and edit layout, which
 * changes it and manages the saved layouts: which one is active, and making, naming, copying and
 * deleting them. Each layout is stored under its own key beside an index of their order; which
 * one is active is stored per device.
 *
 * Map items are moved, sized and hidden with stylesheet rules only, matched by selector because
 * Wplace re-creates its controls at will. Nothing here reparents, clicks or dispatches events to a
 * Wplace node: Svelte removes nodes by range, and Pawtect watches input. The rules sit in a cascade
 * layer declared before Wplace's stylesheets, where `!important` outranks Tailwind's own layered
 * `!important` rules such as `[hidden]`.
 *
 * An item still at its default spot and size gets no rule at all, so the default layout leaves
 * Wplace exactly as Wplace draws it; the geometry reads such an item's real rect instead.
 *
 * A Wplace event's controls sit in a shadow root, so their rules go in a stylesheet of their own
 * there. The default layout gives them no place at all: one without a place stays where Wplace draws
 * it, and the bottom dock's rows and the countdown keep clear of it.
 *
 * The panel's stage has one dock, its button rail, which the panel draws as a column. Our own
 * toggles sit in it as themselves. Anything else on the rail gets an empty slot its size there,
 * and a rule places it over the slot, lifting its dock above the panel. The popped-out panel isn't
 * modal, so this holds there too; the lifted dock's other controls hide while it's popped out.
 *
 * Wplace's profile menu is a stage too, with a dock before each of its parts and one at its end:
 * containers of ours that the menu shows while it's open, between Wplace's own children. Only
 * Caelestis's items go there, moved into them as themselves, so they share the menu's focus and
 * typing in one keeps the menu open; each spans the menu's width, as Wplace's menu buttons do.
 * Wplace's own controls stay out: one placed over a slot there would take the focus the menu needs
 * to stay open.
 */

type EditLayoutHost = CaelestisElement<'caelestis-edit-layout'>
type StagedLayout = Layout<StageName>
type DragIntent = Extract<EditLayoutIntent, { type: 'drag' }>

const HOST_ID = 'caelestis-edit-layout'
const RULES_ID = 'caelestis-layout-rules'
/** On `<html>` while edit layout is open, which dims the map. */
const EDITING = 'data-caelestis-edit-layout'
/** The active layout's id, per device: it never moves between builds. */
const ACTIVE_KEY = 'caelestis.local.active-layout'
/** One key per layout, so each can sync on its own. */
const LAYOUT_KEY_PREFIX = 'caelestis.layout.'
/** The saved layouts' order. */
const INDEX_KEY = 'caelestis.layouts'
/** How far a dock's zone shows past its items in edit layout. */
const ZONE_MARGIN = 4
/** How near the panel's rail or the profile menu's dock the pointer has to be for a drop to join it. */
const DOCK_REACH = 24
const RAIL_SLOT_PREFIX = 'caelestis-rail-slot-'
/**
 * How long renders keep following a panel after its rail comes back from the popout, or the
 * profile menu while it opens or closes.
 */
const DOCK_SETTLE_MS = 300
/** Wplace's profile menu, which shows while focus is inside its dropdown. */
const PROFILE_MENU = `${PROFILE_DROPDOWN} > .dropdown-content`
/** The end of the profile menu's dock, by the id it had while it was the menu's only one. */
const MENU_DOCK_ID = 'caelestis-profile-dock'
/** On each of our items while it sits in a profile menu dock, spanning the menu's width. */
const MENU_ITEM = 'data-caelestis-menu-item'

// ---- The saved layouts ------------------------------------------------------------------------

const layoutKey = (id: string): string => `${LAYOUT_KEY_PREFIX}${id}`

const readJson = (key: string): unknown => {
  const text = storedValue(key)
  return text === null ? null : JSON.parse(text)
}

/** Layout `id` as stored, or null when it's missing or can't be read. */
const readDocument = (id: string): LayoutDocument | null => {
  try {
    return parseLayoutDocument(readJson(layoutKey(id)))
  } catch (error) {
    log(`layout ${id} unreadable: ${errorText(error)}`)
    return null
  }
}

/**
 * The saved layouts. A layout saved before layouts had names, with no index, is the first; with
 * nothing readable, one layout matches the default until edit layout saves it.
 */
const loadLibrary = (): LayoutLibrary => {
  let index = null
  let active = null
  try {
    index = parseLayoutIndex(readJson(INDEX_KEY))
    active = storedValue(ACTIVE_KEY)
  } catch (error) {
    log(`layout index unreadable: ${errorText(error)}`)
  }
  return readLayoutLibrary({ index, active, read: readDocument, newId: uuidV7 })
}

/**
 * Store `next` over `before`: each changed layout under its own key, the removed ones deleted,
 * then the order, then this device's active layout.
 */
const saveLibrary = (next: LayoutLibrary, before: LayoutLibrary): void => {
  try {
    for (const { id, document } of next.layouts) {
      const text = JSON.stringify(document)
      if (storedValue(layoutKey(id)) !== text) storeValue(layoutKey(id), text)
    }
    const kept = new Set(next.layouts.map(({ id }) => id))
    for (const { id } of before.layouts) if (!kept.has(id)) deleteStoredValue(layoutKey(id))
    storeValue(INDEX_KEY, JSON.stringify(layoutIndex(next)))
    storeValue(ACTIVE_KEY, next.active)
  } catch (error) {
    log(`layouts not saved: ${errorText(error)}`)
    showAmbientToast(m.layout_save_failed(), 'error')
  }
}

/** The arrangement of the layout `library` shows. */
const arrangementOf = (library: LayoutLibrary): StagedLayout =>
  applyLayoutDocument(DEFAULT_LAYOUT, activeLayout(library).document.stages, (id) =>
    layoutItem.has(id),
  )

/** What each stage of `layout` changes from the default, as a saved layout holds it. */
const stagesOf = (layout: StagedLayout): LayoutDocument['stages'] => ({
  map: layoutChanges(layout.map, DEFAULT_LAYOUT.map),
  panel: layoutChanges(layout.panel, DEFAULT_LAYOUT.panel),
  profile: layoutChanges(layout.profile, DEFAULT_LAYOUT.profile),
})

// ---- State ------------------------------------------------------------------------------------

/** The saved layouts, read when the layout installs. */
let library: LayoutLibrary | null = null
let saved: StagedLayout = DEFAULT_LAYOUT
/**
 * While edit layout is open: the layouts as edited so far, and the working copy of the one it
 * shows. Done saves both; Cancel drops both. Null outside it.
 */
let session: LayoutLibrary | null = null
let draft: StagedLayout | null = null
/**
 * The item the pointer carries, where the pointer holds it, as a fraction of its width and height,
 * and where it would land: a spot on the `to` stage. The fraction holds as the item changes shape,
 * as a menu's full-width row does once it's carried out.
 */
let drag: {
  readonly id: string
  readonly grip: { readonly x: number; readonly y: number }
  readonly at: { readonly x: number; readonly y: number }
  readonly to: StageName
  readonly target: DropTarget | null
  /** The pointer's last report, carried again when a dock scrolls under it. */
  readonly intent: DragIntent
} | null = null
let selected: string | null = null
/** The dock whose overflow menu is open. */
let openDock: DockId | null = null
let geometry: StageGeometry | null = null
let host: EditLayoutHost | null = null
let rulesStyle: HTMLStyleElement | null = null
/**
 * What edit layout makes inert, so it takes no pointer or focus: the map, and every body child
 * that holds no item. Items stay live, so a click does what it always does; the overlay keeps the
 * rest of their containers from responding.
 */
let inerted: Element[] = []

const current = (): StagedLayout => draft ?? saved

/** Whether edit layout is open, so other keyboard handlers stand aside. */
export const isEditingLayout = (): boolean => draft !== null

const editListeners = new Set<() => void>()

/** Follow edit layout opening and closing. */
export const onEditLayoutChange = (listener: () => void): void => {
  editListeners.add(listener)
}

/** The stage an item is on; one the layout doesn't know yet starts on the map. */
const homeOf = (layout: StagedLayout, id: string): StageName => stageOfItem(layout, id) ?? 'map'

const onRail = (layout: StagedLayout, id: string): boolean =>
  layout.panel.docks.rail.some((row) => row.includes(id))

const inMenu = (layout: StagedLayout, id: string): boolean =>
  MENU_DOCKS.some((dock) => layout.profile.docks[dock].some((row) => row.includes(id)))

// ---- Reading the page -------------------------------------------------------------------------

/**
 * Whether an item takes part in the layout: its feature, if it has one, is switched on, and the
 * server it needs, if it needs one, is saved. Any other item keeps its place in every layout, but
 * isn't on screen or in the hidden tray.
 */
const live = (item: LayoutItem): boolean =>
  (item.feature === undefined || featureOn(item.feature)) &&
  (item.needsServer?.() !== true || hasServer())

/** The item `id` names, while it takes part in the layout. */
const liveItem = (id: string): LayoutItem | undefined => {
  const item = layoutItem.get(id)
  return item !== undefined && live(item) ? item : undefined
}

/** Every item taking part in the layout now. */
const liveItems = (): LayoutItem[] => LAYOUT_ITEMS.filter(live)

const element = (item: LayoutItem): HTMLElement | null =>
  item.element?.() ??
  (item.within === undefined ? document : item.within())?.querySelector<HTMLElement>(item.box) ??
  null

/** Our own element for an item of ours, which we may move; null for Wplace's, which we never do. */
const ownElement = (item: LayoutItem): HTMLElement | null =>
  item.owner === 'caelestis' ? element(item) : null

/** On the page as its owner shows it right now. The layout's own `display: none` doesn't count. */
const shownByOwner = (el: HTMLElement | null): boolean =>
  el?.isConnected === true &&
  !el.hidden &&
  el.style.visibility !== 'hidden' &&
  el.parentElement?.checkVisibility() === true

let onPage = new Set<string>()
/** Each item's size before the layout scales it, read off the page. */
const natural = new Map<string, Extent>()
/** How far each event item draws above its own box at its natural size. */
const overs = new Map<string, number>()
/** The zoom each item's rule applies now. */
const zooms = new Map<string, number>()
/** Where each item's containing block starts: a transformed Wplace dock moves `position: fixed`. */
const origins = new Map<string, { x: number; y: number }>()
/** Items placed by a rule of ours now; the rest sit where their owner draws them. */
let ruled = new Set<string>()

/** Reads each item's natural size; true when one changed. */
const measure = (): boolean => {
  let changed = false
  for (const item of LAYOUT_ITEMS) {
    // Event items are measured as Wplace draws them, on screen or not; see `readEvent`.
    if (!onPage.has(item.id) || item.within !== undefined) continue
    const rect = element(item)?.getBoundingClientRect()
    if (rect === undefined || rect.width === 0 || rect.height === 0) continue
    const zoom = zooms.get(item.id) ?? 1
    const size = { w: Math.round(rect.width / zoom), h: Math.round(rect.height / zoom) }
    const old = natural.get(item.id)
    if (old?.w === size.w && old.h === size.h) continue
    natural.set(item.id, size)
    changed = true
  }
  return changed
}

/** A control scales to the button height of its size; a widget scales from its own size. */
const zoomFor = (item: LayoutItem, size: ItemSize): number => {
  if (size === item.size) return 1
  if (item.kind === 'widget') return ITEM_SIZE_PX[size] / ITEM_SIZE_PX[item.size]
  return ITEM_SIZE_PX[size] / (natural.get(item.id)?.h ?? ITEM_SIZE_PX[item.size])
}

const sizeIn = (layout: StageLayout, item: LayoutItem): ItemSize =>
  layout.sizes[item.id] ?? item.size

/** An item's size on its own stage. */
const sizeOf = (layout: StagedLayout, item: LayoutItem): ItemSize =>
  sizeIn(layout[homeOf(layout, item.id)], item)

/** An item's size on screen at `size`. */
const extentAt = (item: LayoutItem, size: ItemSize): Extent => {
  const base = natural.get(item.id) ?? { w: ITEM_SIZE_PX[item.size], h: ITEM_SIZE_PX[item.size] }
  const zoom = zoomFor(item, size)
  return { w: base.w * zoom, h: (base.h + (overs.get(item.id) ?? 0)) * zoom }
}

const dims: Stage['measure'] = (id, layout) => {
  const item = liveItem(id)
  return item === undefined || !onPage.has(id) ? null : extentAt(item, sizeIn(layout, item))
}

/** Where the owner draws an item: readable only while it has no rule and isn't being dragged. */
const drawn = (id: string): LayoutRect | null => {
  const item = liveItem(id)
  if (item === undefined || ruled.has(id) || drag?.id === id) return null
  const rect = element(item)?.getBoundingClientRect()
  if (rect === undefined) return null
  const over = (overs.get(id) ?? 0) * (zooms.get(id) ?? 1)
  return { x: rect.x, y: rect.y - over, w: rect.width, h: rect.height + over }
}

// ---- A Wplace event's controls ----------------------------------------------------------------

/** The items on the page that `layout` gives no place, so they stay where their owner draws them. */
const unplacedItems = (layout: StagedLayout): LayoutItem[] =>
  liveItems().filter((item) => onPage.has(item.id) && stageOfItem(layout, item.id) === null)

/** Where Wplace draws each event item while none is moved, for a drop to put one back. */
const eventSpots = new Map<string, LayoutRect>()
/** The strip of the screen the event's unmoved controls cover above Paint, from top to bottom. */
let eventStrip: { readonly top: number; readonly bottom: number } | null = null
/** Half the width of the column above Paint kept clear of the event: the countdown's, at its widest. */
const STRIP_REACH = 80

/**
 * Reads the event's controls: their sizes, their spots, and the strip that the ones `layout` leaves
 * in place cover. The strip spans the row and the village button alike, whichever shows, so what
 * sits above it stays still as the painter's village comes and goes.
 */
const readEvent = (layout: StagedLayout): void => {
  followEventControls(render, schedule)
  const items = LAYOUT_ITEMS.filter((item) => item.within !== undefined)
  eventSpots.clear()
  const all = drawnEventControls([])
  for (const { id, box } of items) {
    const control = all.get(box)
    if (control === undefined) continue
    const { rect, over } = control
    natural.set(id, { w: Math.round(rect.w), h: Math.round(rect.h) })
    overs.set(id, over)
    eventSpots.set(id, { ...rect, y: rect.y - over, h: rect.h + over })
  }
  const covered: { top: number; bottom: number }[] = []
  if (items.some(({ id }) => onPage.has(id))) {
    const unplaced = items.filter(({ id }) => stageOfItem(layout, id) === null)
    const placed = items.filter((item) => !unplaced.includes(item))
    const left = drawnEventControls(placed.map(({ box }) => box))
    const centre = document.documentElement.clientWidth / 2
    for (const item of unplaced) {
      const rect = left.get(item.box)?.rect
      if (rect === undefined) continue
      if (rect.x > centre + STRIP_REACH || rect.x + rect.w < centre - STRIP_REACH) continue
      const bottom = rect.y + rect.h
      covered.push({ top: bottom - extentAt(item, sizeOf(layout, item)).h, bottom })
    }
  }
  covered.push(...[eventPlacePicker()].filter((rect) => rect !== null))
  eventStrip =
    covered.length === 0
      ? null
      : {
          top: Math.min(...covered.map(({ top }) => top)),
          bottom: Math.max(...covered.map(({ bottom }) => bottom)),
        }
  // With no room to clear it, the countdown goes back to Paint with the rest of the bottom dock.
  // Judged without `owners`, so where the countdown sits now doesn't change the answer.
  const { owners: _, ...unowned } = stage()
  if (!layoutGeometry(layout.map, unowned).clear) eventStrip = null
}

const stage = (): Stage => ({
  width: document.documentElement.clientWidth,
  height: document.documentElement.clientHeight,
  edge: EDGE,
  gap: wplaceUiGap(),
  measure: dims,
  owners: { defaults: OWNER_PLACEMENT, drawn },
  taken:
    eventStrip === null
      ? null
      : {
          near: document.documentElement.clientHeight - eventStrip.bottom,
          far: document.documentElement.clientHeight - eventStrip.top,
        },
  stays: (id) => layoutItem.get(id)?.hideable === false,
  shrunk: geometry?.shrunk ?? {},
})

/** The element around `node`, out through the shadow root it's in. */
const parentOf = (node: Element): Element | null =>
  node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null)

const containingBlockOrigin = (el: HTMLElement): { x: number; y: number } => {
  for (let node = parentOf(el); node !== null; node = parentOf(node)) {
    const style = getComputedStyle(node)
    const contains =
      style.transform !== 'none' ||
      style.translate !== 'none' ||
      style.scale !== 'none' ||
      style.rotate !== 'none' ||
      style.perspective !== 'none' ||
      style.filter !== 'none' ||
      style.backdropFilter !== 'none' ||
      /paint|layout|strict|content/.test(style.contain) ||
      /transform|perspective|filter/.test(style.willChange) ||
      style.containerType !== 'normal'
    if (!contains) continue
    const rect = node.getBoundingClientRect()
    return { x: rect.left + node.clientLeft, y: rect.top + node.clientTop }
  }
  return { x: 0, y: 0 }
}

// ---- The panel's rail -------------------------------------------------------------------------

/** The popped-out panel fading as it docks, whose rail is on its way back to the docked panel. */
const CLOSING_POPOUT = 'dialog:not([open])'

const popoutClosing = (): boolean =>
  document.getElementById(PANEL_ID)?.shadowRoot?.querySelector(CLOSING_POPOUT) != null

/** The panel's rail while the panel is open, docked or popped out. */
const railDock = (): HTMLElement | null => {
  const dock = document
    .getElementById(PANEL_ID)
    ?.shadowRoot?.querySelector<HTMLElement>('[data-layout-dock="rail"]')
  return dock == null || dock.closest(CLOSING_POPOUT) !== null ? null : dock
}

/**
 * The Wplace docks lifted above the panel for the rail items they hold, while the panel is popped
 * out: its other controls are then under the popout, where the lift would put them over it.
 */
const liftedOverPopout = (layout: StagedLayout): HTMLElement[] => {
  if (railDock()?.closest('dialog') == null) return []
  return layout.panel.docks.rail.flat().flatMap((id) => {
    const lift = liveItem(id)?.lift
    const dock = lift === undefined ? null : document.querySelector<HTMLElement>(lift)
    return dock === null ? [] : [dock]
  })
}

/** The empty slots that hold a place on the rail for items placed over them. */
const slots = new Map<string, HTMLElement>()

const slotFor = (id: string, size: Extent): HTMLElement => {
  let slot = slots.get(id)
  if (slot === undefined) {
    slot = document.createElement('div')
    slot.id = `${RAIL_SLOT_PREFIX}${id}`
    slot.setAttribute('aria-hidden', 'true')
    slots.set(id, slot)
  }
  slot.style.width = `${size.w}px`
  slot.style.height = `${size.h}px`
  slot.style.flex = 'none'
  return slot
}

// ---- The profile menu's docks -----------------------------------------------------------------

const menuDocks = new Map<MenuDockId, HTMLElement>()

/** Our container for one of the profile menu's docks, created once. */
const menuDock = (dock: MenuDockId): HTMLElement => {
  let el = menuDocks.get(dock)
  if (el === undefined) {
    el = document.createElement('div')
    el.id = dock === 'menu' ? MENU_DOCK_ID : `${MENU_DOCK_ID}-${dock}`
    el.setAttribute(MENU_SPOT, dock)
    menuDocks.set(dock, el)
  }
  return el
}

/** Wplace's profile menu while it's open. */
const openMenuElement = (): HTMLElement | null => {
  const menu = document.querySelector<HTMLElement>(PROFILE_MENU)
  return menu?.checkVisibility() ? menu : null
}

/** A menu dock while the menu is open and shows it. */
const shownMenuDock = (dock: MenuDockId): HTMLElement | null => {
  const el = menuDocks.get(dock)
  return el?.isConnected && el.parentElement !== document.body && el.checkVisibility() ? el : null
}

/** Only Caelestis's items that can hide go in the menu, which leaves the screen when it closes. */
const fitsMenu = (item: LayoutItem): boolean => item.owner === 'caelestis' && item.hideable

const isSlot = (el: Element): boolean => el.id.startsWith(RAIL_SLOT_PREFIX)

/**
 * Call before `el` moves. Moving takes focus out of it, and the profile menu shows only while it
 * holds focus, so focus inside it passes to the menu first; `arrange` gives it back after.
 */
const releaseFocus = (el: Element): void => {
  const focused = document.activeElement
  if (focused !== null && el.contains(focused))
    el.closest<HTMLElement>(PROFILE_MENU)?.focus({ preventScroll: true })
}

/**
 * Puts `listed` in `dock` in order. Widgets move only when their own order changes, and slots
 * move around them, so a widget that stays keeps its focus and the menu stays open. What else was
 * in the dock goes back to the page, where its owner placed it, unless another dock `wanted` it.
 */
const fillMenuDock = (
  dock: HTMLElement,
  listed: readonly HTMLElement[],
  wanted: ReadonlySet<Element>,
  carried: HTMLElement | null,
): void => {
  for (const child of [...dock.children]) {
    if (child === carried || listed.some((each) => each === child)) continue
    if (isSlot(child)) child.remove()
    else if (!wanted.has(child)) {
      releaseFocus(child)
      document.body.append(child)
    }
  }
  const widgets = listed.filter((each) => !isSlot(each))
  for (const [i, each] of widgets.entries()) {
    const at = [...dock.children].filter((child) => child !== carried && !isSlot(child))[i]
    if (at === each) continue
    releaseFocus(each)
    dock.insertBefore(each, at ?? null)
  }
  for (const [i, slot] of listed.entries()) {
    const next = listed[i + 1] ?? null
    if (isSlot(slot) && (slot.parentElement !== dock || slot.nextElementSibling !== next))
      dock.insertBefore(slot, next)
  }
}

/**
 * Puts each of our items in its profile menu dock, in order, with a slot where the carried item
 * would land, and each dock in its spot in the open menu. Items of a dock whose spot isn't drawn
 * go to the end. Outside edit layout, an empty dock leaves the menu, so the default layout leaves
 * it as Wplace draws it. While the menu is closed, docks with items wait, hidden, in the body:
 * their items stay on the page, where their owners expect them.
 */
const arrangeMenu = (layout: StagedLayout, carried: HTMLElement | null): void => {
  const menu = openMenuElement()
  const spots = menu === null ? null : menuSpots(menu)
  const lists = menuDockLists(
    (dock) =>
      layout.profile.docks[dock].flat().flatMap((id) => {
        const item = liveItem(id)
        const own = item === undefined ? null : ownElement(item)
        if (item === undefined || own === null) return []
        return own === carried ? slotFor(id, extentAt(item, sizeIn(layout.profile, item))) : own
      }),
    spots,
  )
  const wanted = new Set([...lists.values()].flat())
  for (const item of LAYOUT_ITEMS) {
    const own = ownElement(item)
    own?.toggleAttribute(MENU_ITEM, own !== carried && wanted.has(own))
  }
  for (const dock of MENU_DOCKS)
    fillMenuDock(menuDock(dock), lists.get(dock) ?? [], wanted, carried)
  for (const dock of MENU_DOCKS) {
    const el = menuDock(dock)
    const spot = spots?.[dock] ?? null
    const shown = spot !== null && (draft !== null || el.childElementCount > 0)
    const [parent, before] = shown
      ? [spot.parent, spot.before]
      : el.childElementCount > 0
        ? [document.body, null]
        : [null, null]
    if (el.parentElement === parent && (!shown || el.nextElementSibling === before)) continue
    releaseFocus(el)
    if (parent === null) el.remove()
    else parent.insertBefore(el, before)
  }
}

/**
 * Puts back in the body each menu dock with items that left the page, as when Wplace removes the
 * closed menu, before any owner's timer can find its item off the page.
 */
const parkLostMenuDocks = (): void => {
  for (const el of menuDocks.values())
    if (!el.isConnected && el.childElementCount > 0) document.body.append(el)
}

/**
 * Puts each item where `layout` says it lives: the panel's rail in order, our items in the profile
 * menu, our toggles in our rail container on the map, and hidden toggles off the page. The carried
 * item stays where it is, and a slot marks where it would land on the rail or in the menu.
 */
const arrange = (layout: StagedLayout): void => {
  const focused = document.activeElement
  arrangeItems(layout)
  // A focused item that moved within the menu takes back the focus it passed to the menu.
  const menu = document.activeElement
  if (focused instanceof HTMLElement && menu?.matches(PROFILE_MENU) && menu.contains(focused))
    focused.focus({ preventScroll: true })
}

const arrangeItems = (layout: StagedLayout): void => {
  const panel = document.getElementById(PANEL_ID)
  const railShown = railDock() !== null
  const carriedItem = drag === null ? undefined : liveItem(drag.id)
  const carried = carriedItem?.element?.()
  const rail: HTMLElement[] = []
  for (const id of layout.panel.docks.rail.flat()) {
    const item = liveItem(id)
    if (item === undefined) continue
    const own = item.element?.()
    if (own !== undefined && own !== carried) rail.push(own)
    else if (railShown && shownByOwner(element(item)))
      rail.push(slotFor(id, extentAt(item, sizeIn(layout.panel, item))))
  }
  if (panel !== null) {
    const now = [...panel.children].filter((child) => child.slot === 'rail')
    const kept = now.filter((child) => child !== carried)
    if (kept.length !== rail.length || kept.some((child, i) => child !== rail[i])) {
      for (const child of kept) if (!rail.some((each) => each === child)) child.remove()
      for (const child of rail) {
        child.slot = 'rail'
        panel.append(child)
      }
    }
  }
  arrangeMenu(layout, carriedItem === undefined ? null : ownElement(carriedItem))
  for (const item of LAYOUT_ITEMS) {
    const own = item.element?.()
    if (own === undefined) continue
    // Not taking part: off the page wherever the layout keeps it.
    if (!live(item)) {
      own.remove()
      continue
    }
    if (own === carried) {
      // A hidden toggle carried out of the tray needs a place on the page to follow the pointer.
      if (!own.isConnected) railContainer().append(own)
      // Carried out of the menu, it's a button again, not a row the menu's width.
      if (own.caption !== '') wearWplaceButton(own, 'map')
      continue
    }
    const home = homeOf(layout, item.id)
    // On the map it's one of Wplace's buttons, in Wplace's menu one of the menu's, and on the
    // panel's rail one of the panel's.
    const menu = inMenu(layout, item.id)
    wearWplaceButton(own, home === 'panel' ? 'rail' : menu ? 'menu' : 'map', item.label)
    if (menu) continue
    if (home === 'map' && !layout.map.hidden.includes(item.id)) {
      if (own.parentElement === railContainer()) continue
      own.removeAttribute('slot')
      railContainer().append(own)
    } else if (panel === null || !onRail(layout, item.id)) own.remove()
  }
}

const rectOf = (el: Element): LayoutRect => {
  const rect = el.getBoundingClientRect()
  return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
}

/**
 * Where each item of a dock the page draws sits now, read after `arrange`: the item itself when
 * `own` gives its element in the dock, otherwise its slot.
 */
const listRects = (
  ids: readonly string[],
  own: (item: LayoutItem) => HTMLElement | null | undefined,
): Map<string, LayoutRect> => {
  const rects = new Map<string, LayoutRect>()
  for (const id of ids) {
    const item = liveItem(id)
    const el = (drag?.id === id || item === undefined ? undefined : own(item)) ?? slots.get(id)
    if (el?.isConnected) rects.set(id, rectOf(el))
  }
  return rects
}

/** The box the panel's rail shows through, which scrolls on a short screen. */
const railView = (): LayoutRect | null => {
  const view = railDock()?.closest('nav')
  return view == null ? null : rectOf(view)
}

/** How many pixels a wheel line moves, for wheels that count in lines rather than pixels. */
const WHEEL_LINE_PX = 16

/** The rail's scrolling box, while the rail is longer than it. */
const scrollingRail = (): HTMLElement | null => {
  const nav = railDock()?.closest('nav')
  return nav == null || nav.scrollHeight <= nav.clientHeight ? null : nav
}

/**
 * The scrolling rail, when input at `point` that lands outside it still scrolls it: on a Wplace
 * control placed on the rail, which stays in Wplace's dock, or on anything over the rail while an
 * item is carried, most often the carried item itself. A dialog drawn over the rail, or a menu a
 * control opens, such as Profile's, keeps its own scrolling.
 */
const railUnder = (event: UIEvent, point: Point): HTMLElement | null => {
  const nav = scrollingRail()
  if (nav === null || distance(rectOf(nav), point) > 0) return null
  const path = event.composedPath()
  if (path.includes(nav) || path.some((node) => node instanceof HTMLDialogElement)) return null
  if (drag !== null) {
    const menu = openMenu()
    return menu !== null && distance(menu, point) === 0 ? null : nav
  }
  if (path.some((node) => node instanceof Element && node.matches('.dropdown-content'))) return null
  const overControl = (draft ?? saved).panel.docks.rail.flat().some((id) => {
    const item = layoutItem.get(id)
    const el = item === undefined ? null : element(item)
    return el != null && path.includes(el)
  })
  return overControl ? nav : null
}

/** A wheel that `railUnder` gives the rail scrolls it, as a wheel over the rail's gaps does. */
const scrollRailUnder = (event: WheelEvent): void => {
  const nav = railUnder(event, { x: event.clientX, y: event.clientY })
  if (nav === null) return
  const unit =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? WHEEL_LINE_PX
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? nav.clientHeight
        : 1
  nav.scrollBy({ top: event.deltaY * unit })
  event.preventDefault()
}

/** A finger down where `railUnder` gives the rail: from where, and how far the rail had scrolled. */
let railTouch: {
  readonly nav: HTMLElement
  readonly id: number
  readonly start: Point
  readonly top: number
  swiping: boolean
} | null = null

/**
 * A finger swiping up or down from a Wplace control placed on the rail scrolls the rail, as one on
 * the rail's gaps does. The control takes no touch gesture of its own there, so the swipe is ours in
 * every browser. Within the drag threshold it's still a tap, which clicks the control; any other way
 * it's left alone, for edit layout to carry the control.
 */
const swipeRailUnder = (event: TouchEvent): void => {
  if (event.type === 'touchstart') {
    railTouch = null
    // A second finger is a pinch, not a swipe.
    const touch = event.touches.length === 1 ? event.changedTouches[0] : undefined
    if (touch === undefined) return
    const start = { x: touch.clientX, y: touch.clientY }
    const nav = railUnder(event, start)
    if (nav !== null)
      railTouch = { nav, id: touch.identifier, start, top: nav.scrollTop, swiping: false }
    return
  }
  const touch = [...event.changedTouches].find(({ identifier }) => identifier === railTouch?.id)
  if (railTouch === null || touch === undefined) return
  if (event.type === 'touchmove') {
    const at = { x: touch.clientX, y: touch.clientY }
    if (!railTouch.swiping) {
      const motion = pressMotion(railTouch.start, at)
      if (motion === 'press') return
      if (motion === 'drag') {
        railTouch = null
        return
      }
      railTouch.swiping = true
    }
    railTouch.nav.scrollTop = railTouch.top + railTouch.start.y - at.y
    if (event.cancelable) event.preventDefault()
    return
  }
  // A swipe isn't a tap: the control isn't clicked when it ends.
  if (railTouch.swiping && event.cancelable) event.preventDefault()
  railTouch = null
}

/** The part of the rail's dock scrolled into view. */
const railZone = (): LayoutRect | null => {
  const dock = railDock()
  const view = railView()
  return dock === null || view === null ? null : shownWithin(rectOf(dock), view)
}

/** The whole profile menu while it's open, which covers what's under it. */
const openMenu = (): LayoutRect | null => {
  const menu = openMenuElement()
  return menu === null ? null : rectOf(menu)
}

/** Each profile menu dock the open menu shows, and the part of it scrolled into view. */
const menuZones = (): [MenuDockId, LayoutRect][] => {
  const menu = openMenu()
  if (menu === null) return []
  return MENU_DOCKS.flatMap((dock) => {
    const el = shownMenuDock(dock)
    const zone = el === null ? null : shownWithin(rectOf(el), menu)
    return zone === null ? [] : [[dock, zone]]
  })
}

const overlaps = (a: LayoutRect, b: LayoutRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Where the rail and the profile menu's dock last drew their items, for drop targeting. */
let lastRailRects = new Map<string, LayoutRect>()
let lastMenuRects = new Map<string, LayoutRect>()
/** Where the items without a place in the layout were last drawn by their owner. */
let lastOwnerRects = new Map<string, LayoutRect>()

type Point = { readonly x: number; readonly y: number }

const distance = (zone: LayoutRect, pointer: Point): number =>
  Math.hypot(
    Math.max(zone.x - pointer.x, 0, pointer.x - (zone.x + zone.w)),
    Math.max(zone.y - pointer.y, 0, pointer.y - (zone.y + zone.h)),
  )

const near = (zone: LayoutRect, pointer: Point): boolean => distance(zone, pointer) <= DOCK_REACH

/**
 * Where in a column's `row` a drop of `id` at `pointer` goes: after the last item drawn above it.
 * An item that isn't on screen keeps its place among the rest.
 */
const indexInColumn = (
  row: readonly string[] | undefined,
  id: string,
  rects: ReadonlyMap<string, LayoutRect>,
  pointer: Point,
): number => {
  let index = 0
  for (const [i, each] of (row ?? []).filter((other) => other !== id).entries()) {
    const rect = rects.get(each)
    if (rect !== undefined && rect.y + rect.h / 2 < pointer.y) index = i + 1
  }
  return index
}

/**
 * A spot in a profile menu dock for a drop with the pointer at (x, y): the nearest dock, anywhere
 * over the open menu, or near one of its docks. Null when it's neither.
 */
const menuTarget = (layout: StagedLayout, id: string, pointer: Point): DropTarget | null => {
  const item = liveItem(id)
  const menu = openMenu()
  if (item === undefined || !fitsMenu(item) || menu === null) return null
  const over = distance(menu, pointer) === 0
  let best: { dock: MenuDockId; distance: number } | null = null
  for (const [dock, zone] of menuZones()) {
    const away = distance(zone, pointer)
    if ((over || away <= DOCK_REACH) && (best === null || away < best.distance))
      best = { dock, distance: away }
  }
  if (best === null) return null
  const index = indexInColumn(layout.profile.docks[best.dock][0], id, lastMenuRects, pointer)
  return { kind: 'dock', dock: best.dock, row: 0, index }
}

/** A spot on the rail for a drop with the pointer at (x, y), or null when it's not near it. */
const railTarget = (layout: StagedLayout, id: string, pointer: Point): DropTarget | null => {
  const zone = railZone()
  const item = liveItem(id)
  // Only items that can hide can sit on the rail: it leaves the screen with the panel.
  if (zone === null || item?.hideable !== true || item.fitsRail === false) return null
  if (!near(zone, pointer)) return null
  const index = indexInColumn(layout.panel.docks.rail[0], id, lastRailRects, pointer)
  return { kind: 'dock', dock: 'rail', row: 0, index }
}

// ---- Rules ------------------------------------------------------------------------------------

/** The Wplace dock holding the profile button, while its menu is open. */
const OPEN_PROFILE_DOCK = `.disable-pinch-zoom > :has(.dropdown:focus-within > ${PROFILE_RING})`

const MENU_DOCK = `[${MENU_SPOT}]`
/**
 * The profile menu's docks stack their items as Wplace stacks its menu buttons, each the menu's
 * full width. One between the menu's blocks keeps the menu's space around it; the first keeps
 * clear of the menu's close button. A widget there sits flush, without its card.
 */
const MENU_DOCK_RULES = `${MENU_DOCK} { display: flex !important; flex-direction: column !important; gap: 0.375rem !important; }
.dropdown-content > ${MENU_DOCK} { margin-block-start: 0.75rem !important; }
.dropdown-content > [${MENU_SPOT}="menu-top"] { margin-block: 0 0.75rem !important; padding-inline-end: 2rem !important; }
.dropdown-content > [${MENU_SPOT}="menu"] { padding-inline-end: 0.25rem !important; }
${MENU_DOCK} > * { position: static !important; flex: none !important; }
${MENU_DOCK} > [id^="${RAIL_SLOT_PREFIX}"] { inline-size: 100% !important; }
[${MENU_ITEM}]:not(caelestis-rail-control) { inline-size: 100% !important; padding-inline: 0 !important; background: none !important; box-shadow: none !important; }
html[${EDITING}] ${MENU_DOCK} { min-block-size: 0.5rem !important; }
html[${EDITING}] [${MENU_ITEM}] { touch-action: none !important; }
body > ${MENU_DOCK} { display: none !important; }`

// An open profile menu draws above the panel, so the items in it can be seen and dropped into.
const BASE_RULES = `html[${EDITING}] #map { filter: brightness(0.4) saturate(0.7) !important; }
${OPEN_PROFILE_DOCK} { z-index: ${PANEL_CONTROL_LAYER} !important; }
html[${EDITING}] body { user-select: none !important; -webkit-user-select: none !important; touch-action: none !important; -webkit-touch-callout: none !important; }
${MENU_DOCK_RULES}`
const MOVE = 'var(--caelestis-duration-fast, 250ms) cubic-bezier(0.22, 1, 0.36, 1)'

/** What was last written, so items can drop their rule before the next geometry reads them. */
let written: {
  readonly rects: ReadonlyMap<string, LayoutRect>
  readonly untouched: ReadonlySet<string>
} = { rects: new Map(), untouched: new Set() }

/**
 * Rules for every item on the page that isn't `untouched`: placed at its rect, or hidden. An
 * untouched item keeps its owner's placement, scaled when it isn't at its owner's size.
 */
const writeRules = (
  layout: StagedLayout,
  rects: ReadonlyMap<string, LayoutRect>,
  untouched: ReadonlySet<string>,
): void => {
  written = { rects, untouched }
  const animate = draft !== null && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const out = ['@layer caelestis-layout {', BASE_RULES]
  // While editing, the open profile menu ends at the screen's edge and scrolls, so every one of
  // its docks can be reached however short the screen.
  const menu = draft === null ? null : openMenuElement()
  if (menu !== null) {
    const height = Math.floor(window.innerHeight - menu.getBoundingClientRect().top - EDGE)
    out.push(`${PROFILE_MENU} { max-block-size: ${height}px !important; overflow-y: auto !important; flex-wrap: nowrap !important; }
${PROFILE_MENU} > * { flex-shrink: 0 !important; }`)
  }
  const inEvent = ['@layer caelestis-layout {']
  const next = new Set<string>()
  const lifted = liftedOverPopout(layout)
  for (const item of LAYOUT_ITEMS) {
    if (!onPage.has(item.id)) {
      zooms.delete(item.id)
      continue
    }
    const el = element(item)
    const rules = item.within === undefined ? out : inEvent
    // Our items in the open profile menu sit in the lifted dock too, and show with the menu.
    const besideRail = !onRail(layout, item.id) && !inMenu(layout, item.id)
    if (besideRail && lifted.some((dock) => el !== null && dock.contains(el)))
      out.push(`${item.box} { visibility: hidden !important; }`)
    // A finger on a Wplace control placed on the rail scrolls the rail; see `swipeRailUnder`.
    if (item.owner === 'wplace' && onRail(layout, item.id))
      out.push(`${item.box} { touch-action: none !important; }`)
    const zoom = zoomFor(item, sizeOf(layout, item))
    zooms.set(item.id, zoom)
    if (untouched.has(item.id)) {
      if (zoom !== 1) rules.push(`${item.box} { zoom: ${zoom} !important; }`)
      continue
    }
    next.add(item.id)
    const rect = rects.get(item.id)
    if (rect === undefined) {
      rules.push(`${item.box} { display: none !important; }`)
      continue
    }
    // `zoom` scales the element's own `left` and `top` too, so they're given unscaled.
    const own = item.scales === undefined ? zoom : 1
    const origin = origins.get(item.id) ?? { x: 0, y: 0 }
    const transition = !animate
      ? ''
      : drag?.id === item.id
        ? 'transition: none !important;'
        : `transition: left ${MOVE}, top ${MOVE} !important;`
    // An event item's rect holds its icon too, above the box these place. The village button
    // centres itself with a translate.
    const over = (overs.get(item.id) ?? 0) * zoom
    const event = item.within === undefined ? '' : 'translate: none !important;'
    rules.push(`${item.box} {
  position: fixed !important; ${event} left: ${(rect.x - origin.x) / own}px !important;
  top: ${(rect.y + over - origin.y) / own}px !important; right: auto !important; bottom: auto !important;
  margin: 0 !important; ${own === 1 ? '' : `zoom: ${zoom} !important;`} ${transition}
}`)
    if (item.scales !== undefined && zoom !== 1)
      out.push(`${item.box} > ${item.scales} { zoom: ${zoom} !important; }`)
    if (item.lift !== undefined && item.element === undefined && onRail(layout, item.id))
      out.push(`${item.lift} { z-index: ${PANEL_CONTROL_LAYER} !important; }`)
  }
  out.push('}')
  ruled = next
  inEvent.push('}')
  writeEventRules(inEvent.join('\n'))
  const text = out.join('\n')
  if (rulesStyle === null || rulesStyle.textContent === text) return
  rulesStyle.textContent = text
  // Our own items' owners place them against Wplace's controls, which the rules just moved.
  positionRail()
  positionChargeForecast()
}

/** Reads each ruled item's containing block; true when one moved, so the rules need rewriting. */
const updateOrigins = (): boolean => {
  let moved = false
  for (const item of LAYOUT_ITEMS) {
    const el = element(item)
    if (el === null || !ruled.has(item.id)) continue
    const origin = containingBlockOrigin(el)
    const old = origins.get(item.id)
    if (old?.x === origin.x && old.y === origin.y) continue
    origins.set(item.id, origin)
    moved = true
  }
  return moved
}

// ---- Rendering --------------------------------------------------------------------------------

/** Outside edit layout, an open overflow menu lines its real controls up away from its dock. */
const lineUpOverflow = (
  dock: DockId,
  layout: StageLayout,
  placed: StageGeometry,
  rects: Map<string, LayoutRect>,
  { width, height, edge, gap }: Stage,
): void => {
  const at = placed.docks[dock].overflowAt
  if (at === null) return
  const side = awayFromDock(dock)
  let cursor = 0
  for (const id of placed.docks[dock].overflow) {
    const size = dims(id, layout)
    if (size === null) continue
    const { w, h } = size
    const x =
      side === 'left'
        ? at.x - gap - cursor - w
        : side === 'right'
          ? at.x + at.w + gap + cursor
          : at.x + at.w / 2 - w / 2
    const y =
      side === 'up'
        ? at.y - gap - cursor - h
        : side === 'down'
          ? at.y + at.h + gap + cursor
          : at.y + at.h / 2 - h / 2
    rects.set(id, {
      x: Math.min(Math.max(x, edge), width - edge - w),
      y: Math.min(Math.max(y, edge), height - edge - h),
      w,
      h,
    })
    cursor += (side === 'up' || side === 'down' ? h : w) + gap
  }
}

const inflate = (rect: LayoutRect, by: number): LayoutRect => ({
  x: rect.x - by,
  y: rect.y - by,
  w: rect.w + 2 * by,
  h: rect.h + 2 * by,
})

/** The selected item's toolbar opens toward the screen's centre, past its whole dock. */
const toolbarFor = (
  layout: StagedLayout,
  placed: StageGeometry,
  rects: ReadonlyMap<string, LayoutRect>,
): EditLayoutModel['toolbar'] => {
  const item = selected === null ? undefined : liveItem(selected)
  const rect = item === undefined ? undefined : rects.get(item.id)
  if (item === undefined || rect === undefined) return undefined
  const { width, height } = stage()
  const across = Math.abs(rect.x + rect.w / 2 - width / 2) / width
  const along = Math.abs(rect.y + rect.h / 2 - height / 2) / height
  const side: EditLayoutSide =
    across > along ? (rect.x < width / 2 ? 'right' : 'left') : rect.y < height / 2 ? 'down' : 'up'
  const dock = dockOfItem(layout.map, item.id)
  const box = ownElement(item)?.parentElement
  const menu = openMenu()
  const zone = onRail(layout, item.id)
    ? railZone()
    : inMenu(layout, item.id)
      ? box?.hasAttribute(MENU_SPOT) && menu !== null
        ? shownWithin(rectOf(box), menu)
        : null
      : dock === null || dock === 'rail' || isMenuDock(dock)
        ? null
        : placed.docks[dock].zone
  const anchor =
    zone === null
      ? rect
      : side === 'left' || side === 'right'
        ? { ...rect, x: zone.x, w: zone.w }
        : { ...rect, y: zone.y, h: zone.h }
  return {
    id: item.id,
    label: item.label,
    anchor,
    side,
    size: sizeOf(current(), item),
    sizes: item.sizes,
    hideable: item.hideable,
  }
}

const modelFor = (
  base: StagedLayout,
  shown: StagedLayout,
  placed: StageGeometry,
  rects: ReadonlyMap<string, LayoutRect>,
): EditLayoutModel => {
  const overflow = DOCKS.flatMap((dock) => {
    const rect = placed.docks[dock].overflowAt
    return rect === null ? [] : [{ dock, rect, side: awayFromDock(dock), open: openDock === dock }]
  })
  const empty = { editing: false, overflow, items: [], zones: [], hidden: [], trayTarget: false }
  if (draft === null || session === null) return empty
  const chip = (id: string) => {
    const item = liveItem(id)
    return item === undefined ? [] : [{ id, label: item.label }]
  }
  const target = drag?.target ?? null
  const dragged = drag === null ? null : dims(drag.id, shown[drag.to])
  const spot = drag === null ? undefined : eventSpots.get(drag.id)
  const menuAt = openDock === null ? null : placed.docks[openDock].overflowAt
  const toolbar = drag === null ? toolbarFor(shown, placed, rects) : undefined
  // The open profile menu covers the items and docks under it, so they can't be pressed there.
  const menu = openMenu()
  const covered = (rect: LayoutRect): boolean => menu !== null && overlaps(rect, menu)
  const railScrolls = scrollingRail() !== null
  const zone = (dock: StageDockId, rect: LayoutRect | null) =>
    rect === null || (!isMenuDock(dock) && covered(rect))
      ? []
      : [
          {
            dock,
            rect: inflate(rect, ZONE_MARGIN),
            target: target?.kind === 'dock' && target.dock === dock,
          },
        ]
  return {
    ...empty,
    editing: true,
    items: liveItems().flatMap((item) => {
      const rect = rects.get(item.id)
      if (rect === undefined) return []
      // An item the menu partly covers is pressed by the part still showing.
      const over = drag?.id === item.id || lastMenuRects.has(item.id)
      const visible = menu === null || over ? rect : uncovered(rect, menu)
      if (visible === null) return []
      const { id, label, owner, pressable } = item
      return [
        {
          id,
          label,
          owner,
          rect: visible,
          ...(pressable === false ? { pressable } : {}),
          ...(railScrolls && onRail(shown, id) ? { swipes: true as const } : {}),
        },
      ]
    }),
    zones: [
      ...DOCKS.flatMap((dock) => zone(dock, placed.docks[dock].zone)),
      ...zone('rail', railZone()),
      ...menuZones().flatMap(([dock, rect]) => zone(dock, rect)),
    ],
    scrollable: [menu, railView()].filter((rect) => rect !== null),
    layouts: {
      items: session.layouts.map(({ id, document }) => ({ id, name: document.name })),
      active: session.active,
    },
    hidden: Object.values<StageLayout>(base)
      .flatMap((stage) => stage.hidden)
      .filter((id) => liveItem(id)?.passing !== true || onPage.has(id))
      .flatMap(chip),
    trayTarget: target?.kind === 'hidden',
    ...(selected === null ? {} : { selected }),
    ...(drag === null ? {} : { dragging: drag.id }),
    ...(target?.kind === 'float' && dragged !== null
      ? { guide: { x: target.x, y: target.y, ...dragged } }
      : {}),
    ...(target?.kind === 'owner' && spot !== undefined ? { guide: spot } : {}),
    ...(toolbar === undefined ? {} : { toolbar }),
    ...(openDock === null || menuAt === null
      ? {}
      : {
          overflowMenu: {
            dock: openDock,
            anchor: menuAt,
            side: awayFromDock(openDock),
            items: placed.docks[openDock].overflow.flatMap(chip),
          },
        }),
  }
}

/** `layout` with the size each item is drawn at, where that's smaller than the painter's choice. */
const asDrawn = (layout: StagedLayout, { shrunk }: StageGeometry): StagedLayout => ({
  ...layout,
  map: { ...layout.map, sizes: { ...layout.map.sizes, ...shrunk } },
})

/** Until when renders follow the panel frame by frame, while it slides or docks. */
let followUntil = 0

/** Reads the page, places every item, writes the rules and redraws the overlay. */
const render = (): void => {
  if (host === null) return
  followRailScroll()
  // Paint's own click does nothing in edit layout; should the drawer open anyway, edit layout
  // finishes as Done, keeping every change.
  if (draft !== null && isPaintOpen()) leaveEditLayout(true)
  const base = current()
  let shown = base
  // While dragging, every other item makes way for the spot the drop would take.
  if (drag?.target != null) shown = moveItem(base, drag.id, drag.to, drag.target, stage())
  arrange(shown)
  onPage = new Set(
    liveItems()
      .filter((item) => shownByOwner(element(item)))
      .map((item) => item.id),
  )
  measure()
  readEvent(shown)
  keepChargeForecastAbove(eventStrip?.top ?? null)
  const unplaced = unplacedItems(shown).map(({ id }) => id)
  const chosen = shown
  let placed = layoutGeometry(chosen.map, stage())
  geometry = placed
  // From here on, an item shrunk to stay on screen has the size it's drawn at.
  shown = asDrawn(chosen, placed)
  // Items back at their owner's spot drop their rule first, so their owner's placement can be
  // read. Not mid-drag: the dragged item leaving its row moves the owner's placement under it.
  if (drag === null) {
    const back = [
      ...untouchedItems(shown.map, OWNER_PLACEMENT, (id) => onPage.has(id)),
      ...unplaced,
    ]
    if (back.some((id) => ruled.has(id))) {
      writeRules(shown, written.rects, new Set([...written.untouched, ...back]))
      placed = layoutGeometry(chosen.map, stage())
      geometry = placed
      shown = asDrawn(chosen, placed)
    }
  }
  const rects = new Map(placed.rects)
  if (draft === null && openDock !== null)
    lineUpOverflow(openDock, shown.map, placed, rects, stage())
  const untouched = new Set([...placed.untouched, ...unplaced])
  lastRailRects =
    railDock() === null
      ? new Map()
      : listRects(shown.panel.docks.rail.flat(), (item) => item.element?.())
  // Our own toggles sit in the rail's column, which cuts them off as it scrolls. The rest are
  // placed over their slots, and hide while their slot is even partly scrolled out of view.
  const railBox = railView()
  for (const [id, rect] of lastRailRects) {
    const inView = railBox === null ? null : shownWithin(rect, railBox)
    if (liveItem(id)?.element !== undefined) {
      untouched.add(id)
      if (inView !== null) rects.set(id, inView)
    } else if (inView !== null && inView.w >= rect.w - 1 && inView.h >= rect.h - 1)
      rects.set(id, rect)
  }
  // Every item in the profile menu sits in its dock as itself. The editor sees only the part of it
  // scrolled into view; the whole rect keeps its order for drops.
  const menu = openMenu()
  lastMenuRects =
    menu === null
      ? new Map()
      : listRects(
          MENU_DOCKS.flatMap((dock) => shown.profile.docks[dock].flat()),
          ownElement,
        )
  for (const [id, rect] of lastMenuRects) {
    const inView = menu === null ? null : shownWithin(rect, menu)
    if (inView !== null) rects.set(id, inView)
    untouched.add(id)
  }
  if (drag !== null) {
    const size = dims(drag.id, shown[drag.to])
    if (size !== null) rects.set(drag.id, { ...cornerOf(drag.at, drag.grip, size), ...size })
    untouched.delete(drag.id)
  }
  // Write, then correct for any containing block the write revealed: a dock that collapses once
  // its controls are fixed, or a transformed one, moves where `left` and `top` count from.
  writeRules(shown, rects, untouched)
  if (updateOrigins()) writeRules(shown, rects, untouched)
  // Read last: Wplace closes the event's row up around what the rules just moved out of it.
  lastOwnerRects = new Map()
  for (const id of unplaced) {
    const rect = drawn(id)
    if (rect === null) continue
    lastOwnerRects.set(id, rect)
    rects.set(id, rect)
  }
  // Follow a docking popout until its rail is back and settled, however long it takes to fade.
  if (popoutClosing()) followUntil = performance.now() + DOCK_SETTLE_MS
  if (measure() || performance.now() < followUntil) schedule()
  host.model = modelFor(base, shown, placed, rects)
}

let scheduled = false
const schedule = (): void => {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    render()
  })
}

/**
 * The panel opened, closed, popped out or docked: its rail's items follow it frame by frame for
 * `ms`, while it moves.
 */
export const followPanel = (ms: number): void => {
  followUntil = Math.max(followUntil, performance.now() + ms)
  schedule()
}

/**
 * The profile menu or the panel's rail scrolled: their items follow, and a carried item's drop
 * spot becomes the one now under the pointer, read once the docks are redrawn where the scroll
 * left them.
 */
const onDockScroll = (): void => {
  if (drag !== null && draft !== null) {
    render()
    carry(drag.intent, draft)
  }
  schedule()
}

/** Panels whose rail's scrolling is followed. A scroll inside the panel stays in its shadow root. */
const followedPanels = new WeakSet<ShadowRoot>()

const followRailScroll = (): void => {
  const root = document.getElementById(PANEL_ID)?.shadowRoot
  if (root == null || followedPanels.has(root)) return
  followedPanels.add(root)
  root.addEventListener(
    'scroll',
    (event) => {
      if (event.target === railDock()?.closest('nav')) onDockScroll()
    },
    { capture: true, passive: true },
  )
}

/**
 * Focus entered or left the profile menu, which opens or closes it without touching the page:
 * the menu's items follow it while it animates.
 */
const onFocusChange = (event: FocusEvent): void => {
  if (event.target instanceof Element && event.target.closest(PROFILE_DROPDOWN) !== null)
    followPanel(DOCK_SETTLE_MS)
}

/** Closes the profile menu, if it's open, by taking focus out of it. */
const closeProfileMenu = (): void => {
  const focused = document.activeElement
  if (focused instanceof HTMLElement && focused.closest(PROFILE_DROPDOWN) !== null) focused.blur()
}

// ---- Edit layout ------------------------------------------------------------------------------

/**
 * Open edit layout: the rest of the page stops responding, the map dims, and the docks show. The
 * caller keeps it away from Wplace's paint drawer, which must stay closed.
 */
export const openEditLayout = (): void => {
  if (host === null || draft !== null || library === null) return
  session = library
  draft = saved
  selected = null
  openDock = null
  const items = liveItems().flatMap((item) => element(item) ?? [])
  const map = document.getElementById('map')
  inerted = [...document.body.children, ...(map === null ? [] : [map])].filter(
    // The profile menu's docks may wait in the body now and move into the menu while editing.
    (el) =>
      el !== host &&
      !el.hasAttribute(MENU_SPOT) &&
      !el.hasAttribute('inert') &&
      !items.some((item) => el.contains(item) || el.shadowRoot?.contains(item)),
  )
  for (const el of inerted) el.setAttribute('inert', '')
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  document.documentElement.setAttribute(EDITING, '')
  log('edit layout opened')
  for (const listener of editListeners) listener()
  render()
}

/**
 * The session with the shown layout's arrangement written into it. A layout left as it was keeps
 * its stored changes as they are, so it isn't rewritten, or synced, for nothing.
 */
const committed = (edited: LayoutLibrary, layout: StagedLayout): LayoutLibrary =>
  JSON.stringify(layout) === JSON.stringify(arrangementOf(edited))
    ? edited
    : setLayoutStages(edited, edited.active, stagesOf(layout))

const leaveEditLayout = (save: boolean): void => {
  if (draft === null || session === null) return
  if (save && library !== null) {
    const next = committed(session, draft)
    saveLibrary(next, library)
    library = next
    saved = draft
  }
  session = null
  draft = null
  drag = null
  selected = null
  openDock = null
  for (const el of inerted) el.removeAttribute('inert')
  inerted = []
  document.documentElement.removeAttribute(EDITING)
  log(save ? 'edit layout done' : 'edit layout cancelled')
  for (const listener of editListeners) listener()
  render()
}

/** The corner of an item `size` big, held at `grip` by a pointer at `at`. */
const cornerOf = (at: Point, grip: Point, size: Extent): Point => ({
  x: at.x - grip.x * size.w,
  y: at.y - grip.y * size.h,
})

/** Follow the pointer carrying an item: where it is, and where a drop would land. */
const carry = (intent: DragIntent, layout: StagedLayout): void => {
  const at = { x: intent.x, y: intent.y }
  const home = homeOf(layout, intent.id)
  const size = dims(intent.id, layout[home]) ?? { w: OVERFLOW_BUTTON, h: OVERFLOW_BUTTON }
  let grip = drag?.id === intent.id ? drag.grip : null
  if (grip === null) {
    const rect =
      intent.from === 'item'
        ? (lastRailRects.get(intent.id) ??
          lastMenuRects.get(intent.id) ??
          lastOwnerRects.get(intent.id) ??
          geometry?.rects.get(intent.id))
        : undefined
    // A chip has no spot on screen yet, so the item grows out of the pointer.
    grip =
      rect === undefined || rect.w === 0 || rect.h === 0
        ? { x: 0.5, y: 0.5 }
        : { x: (intent.grab.x - rect.x) / rect.w, y: (intent.grab.y - rect.y) / rect.h }
    selected = null
    openDock = null
  }
  const hideable = liveItem(intent.id)?.hideable === true
  // The open profile menu draws over the panel, so its docks come first.
  const menu = intent.overTray ? null : menuTarget(layout, intent.id, at)
  const rail = intent.overTray || menu !== null ? null : railTarget(layout, intent.id, at)
  const corner = cornerOf(at, grip, size)
  // Over the open menu, with no dock in reach, what it covers can't take a drop.
  const cover = openMenu()
  const covered =
    cover !== null &&
    at.x >= cover.x &&
    at.x <= cover.x + cover.w &&
    at.y >= cover.y &&
    at.y <= cover.y + cover.h
  const spot = eventSpots.get(intent.id)
  const [to, target]: [StageName, DropTarget | null] = intent.overTray
    ? [home, hideable ? { kind: 'hidden' } : null]
    : menu !== null
      ? ['profile', menu]
      : covered
        ? [home, null]
        : rail !== null
          ? ['panel', rail]
          : spot !== undefined && near(spot, at)
            ? ['map', { kind: 'owner' }]
            : ['map', dropTarget(layout.map, intent.id, stage(), at, corner)]
  drag = { id: intent.id, grip, at, to, target, intent }
}

const handleIntent = (intent: EditLayoutIntent): void => {
  if (intent.type === 'overflow') {
    openDock = openDock === intent.dock ? null : intent.dock
    render()
    return
  }
  const layout = draft
  const edited = session
  if (layout === null || edited === null) return
  /** Edit the layout `next` shows, starting from its saved arrangement. */
  const edit = (next: LayoutLibrary): void => {
    session = next
    draft = arrangementOf(next)
    selected = null
    openDock = null
  }
  switch (intent.type) {
    case 'layout-switch':
      edit(switchLayout(committed(edited, layout), intent.id))
      break
    case 'layout-new':
      edit(addLayout(committed(edited, layout), uuidV7()))
      break
    case 'layout-duplicate':
      edit(duplicateLayout(committed(edited, layout), edited.active, uuidV7()))
      break
    case 'layout-rename':
      session = renameLayout(edited, edited.active, intent.name)
      break
    case 'layout-delete':
      edit(removeLayout(edited, edited.active))
      break
    case 'drag':
      carry(intent, layout)
      break
    case 'drop':
      if (drag?.target != null) draft = moveItem(layout, drag.id, drag.to, drag.target, stage())
      drag = null
      break
    case 'select':
      // A long press can arrive twice, as itself and as the browser's context menu.
      selected = intent.id
      openDock = null
      break
    case 'size': {
      const home = homeOf(layout, intent.id)
      const next: Record<StageName, StageLayout> = { ...layout }
      next[home] = resizeItem(layout[home], intent.id, intent.size)
      draft = next
      break
    }
    case 'hide':
      draft = moveItem(layout, intent.id, homeOf(layout, intent.id), { kind: 'hidden' }, stage())
      selected = null
      break
    case 'dismiss':
      // A press on the stage with nothing else to dismiss closes the profile menu, as it would
      // outside edit layout.
      if (selected === null && openDock === null && drag === null) closeProfileMenu()
      selected = null
      openDock = null
      drag = null
      break
    case 'reset':
      draft = DEFAULT_LAYOUT
      selected = null
      openDock = null
      break
    case 'done':
    case 'cancel':
      leaveEditLayout(intent.type === 'done')
      return
  }
  render()
}

/** The focused element, inside whichever shadow roots it's in. */
const focusedElement = (): Element | null => {
  let focused = document.activeElement
  while (focused?.shadowRoot?.activeElement != null) focused = focused.shadowRoot.activeElement
  return focused
}

/**
 * While editing, no key reaches Wplace or Caelestis: they stop at the window, where only Escape
 * acts. It closes a popover first, then finishes as Done. A modal dialog an item opened, such as
 * Search's, takes its own keys, Escape closing it. Outside edit layout, Escape closes an open
 * overflow menu.
 */
const onKey = (event: KeyboardEvent): void => {
  if (draft === null) {
    if (event.type === 'keydown' && event.key === 'Escape' && openDock !== null) {
      openDock = null
      render()
    }
    return
  }
  if (focusedElement()?.closest(':modal') != null) return
  event.stopImmediatePropagation()
  if (event.type !== 'keydown' || event.key !== 'Escape') return
  event.preventDefault()
  if (selected !== null || openDock !== null) {
    selected = null
    openDock = null
    render()
  } else leaveEditLayout(true)
}

/** Pointer input that lands on the overlay while editing goes no further than it. */
const BLOCKED_EVENTS = [
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointercancel',
  'mousedown',
  'mouseup',
  'mousemove',
  'click',
  'dblclick',
  'contextmenu',
  'touchstart',
  'touchmove',
  'touchend',
] as const

/**
 * Our own elements whose changes move items: the rail following Wplace's, the countdown following
 * Paint, the level calculator showing once Wplace reports the account, and the panel the rail's
 * items sit on.
 */
const OUR_ITEMS = new Set([
  'caelestis-rail',
  'caelestis-rail-button',
  'caelestis-charge-forecast',
  LEVEL_CALCULATOR_ID,
  PANEL_ID,
])

const mountHost = (): EditLayoutHost => {
  const el = document.createElement('caelestis-edit-layout')
  el.id = HOST_ID
  el.style.zIndex = EDITOR_LAYER
  applyWplaceTheme(el)
  el.model = { editing: false, overflow: [], items: [], zones: [], hidden: [], trayTarget: false }
  el.addEventListener('caelestis-edit-layout-intent', (event) => handleIntent(event.detail))
  for (const type of BLOCKED_EVENTS)
    el.addEventListener(type, (event) => {
      if (draft !== null) event.stopPropagation()
    })
  el.addEventListener(
    'wheel',
    (event) => {
      if (draft === null) return
      event.stopPropagation()
      event.preventDefault()
    },
    { passive: false },
  )
  document.body.append(el)
  return el
}

/** Apply the saved layout to every stage and keep it applied as Wplace redraws. */
export const installLayout = (): void => {
  library = loadLibrary()
  saved = arrangementOf(library)
  rulesStyle = document.createElement('style')
  rulesStyle.id = RULES_ID
  // First in the head, so its cascade layer comes before every one of Wplace's.
  document.head.prepend(rulesStyle)
  host = mountHost()
  for (const type of ['keydown', 'keyup', 'keypress'] as const)
    window.addEventListener(type, onKey, true)
  // Outside edit layout, a click anywhere else closes an overflow menu after doing its own job.
  window.addEventListener(
    'click',
    (event) => {
      if (draft !== null || openDock === null || host === null) return
      if (event.composedPath().includes(host)) return
      openDock = null
      schedule()
    },
    true,
  )
  // Wplace re-creates its controls and moves its docks; every change outside the map re-reads the
  // page, as do our own items moving.
  new MutationObserver((records) => {
    parkLostMenuDocks()
    const relevant = records.some((record) => {
      const target = record.target
      if (target instanceof Element && target.closest('#map') !== null) return false
      if (record.type === 'attributes' && target instanceof Element && OUR_ITEMS.has(target.id))
        return true
      return isWplaceMutation(record)
    })
    if (relevant) schedule()
  }).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-label', 'data-tooltip'],
  })
  window.addEventListener('resize', schedule)
  // The profile menu, which scrolls only while editing.
  const onScroll = (): void => {
    if (draft !== null) onDockScroll()
  }
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  window.addEventListener('wheel', scrollRailUnder, { capture: true, passive: false })
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
    window.addEventListener(type, swipeRailUnder, { capture: true, passive: false })
  // A feature switched on or off brings its items back, or takes them away.
  onFeatureChange(schedule)
  // So does saving the first server or removing the last, and the claim editor opening without one.
  // Both report far more than that, so only a change in what's there redraws.
  const liveIds = () =>
    liveItems()
      .map(({ id }) => id)
      .join()
  let known = liveIds()
  const followServers = (): void => {
    const now = liveIds()
    if (now === known) return
    known = now
    schedule()
  }
  onStateChange(followServers)
  onClaimEditorChange(followServers)
  document.addEventListener('focusin', onFocusChange)
  document.addEventListener('focusout', onFocusChange)
  // Layouts saved, or another one made active, in another tab on this device.
  onStoredValueChange((key) => {
    const ours = key === ACTIVE_KEY || key === INDEX_KEY || key.startsWith(LAYOUT_KEY_PREFIX)
    if (draft !== null || !ours) return
    library = loadLibrary()
    saved = arrangementOf(library)
    schedule()
  })
  render()
  log('layout installed')
}
