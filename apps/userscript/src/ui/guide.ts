import * as m from '@caelestis/i18n/messages'
import type { LayoutRect } from '@caelestis/shared'
import type { CaelestisElement, GuideIntent, GuideModel, GuideStep } from '@caelestis/ui/elements'
import { PANEL_ID } from '../chrome-ids.js'
import { isClaimModeActive } from '../claim-editor.js'
import { log } from '../debug.js'
import { errorText } from '../error-text.js'
import { type Stop, stopAll } from '../listeners.js'
import { onStoredValueChange, storedKeys, storedValue, storeValue } from '../stored-values.js'
import { OPEN_DIALOG } from '../wplace-dom.js'
import { isPaintOpen } from '../wplace-paint.js'
import { sayGroup } from './control-groups.js'
import { groupedControls, isEditingLayout, openEditLayout } from './layout.js'
import { LAYOUT_ITEMS, type LayoutItem, layoutItem } from './layout-items.js'
import { EDITOR_LAYER } from './metrics.js'
import { railContainer } from './rail.js'
import type { RailControl } from './rail-button.js'
import { isTemplateStudioOpen } from './template-studio.js'
import { applyWplaceTheme } from './theme.js'

/**
 * The first-run guide: the moon is Caelestis, then every button can be arranged, which opens edit
 * layout. It points at the painter's own buttons as they are on screen, so it reads them from the
 * page rather than from a list.
 *
 * It shows once, to a painter with nothing stored yet, and again only from Settings. It never takes
 * the map: only its card can be pressed, and it steps aside while something else is open.
 */

type GuideHost = CaelestisElement<'caelestis-guide'>

const HOST_ID = 'caelestis-guide'
/**
 * How far the first run got: `new` before the guide has shown, then the step it's on, then `done`.
 * Absent for a painter who used Caelestis before there was a guide.
 */
const PROGRESS_KEY = 'caelestis.guide'
const STEPS: readonly GuideStep[] = ['moon', 'layout']
/** How often the guide looks at the page. What it waits for and points at changes in many places. */
const LOOK_MS = 200
/** Looks in a row with nothing in the way before a first run shows, so it never races the page. */
const SETTLED_LOOKS = 10

/** What each button does, for a painter who has never pressed it. Others go by their own names. */
const SAYS: Readonly<Record<string, string>> = {
  'c-archive': m.guide_says_archive(),
  'c-colour': m.rail_colour_off(),
  'c-markers': m.guide_says_mismatch(),
  'c-target': m.guide_says_target(),
  'c-overflow': m.guide_says_overflow(),
  'c-painters': m.settings_show_presence(),
  'c-claims': m.rail_claim(),
  'c-tile-borders': m.rail_show_tile_borders(),
  'c-painted-art': m.rail_show_painted_art(),
  'c-measure': m.rail_measure(),
  'c-friends': m.guide_says_friends(),
  'c-finish-calendar': m.guide_says_finish_calendar(),
}

/** The step showing, or waiting to; null while there is no guide. */
let step: GuideStep | null = null
/** Opened from Settings, so it shows at once, signed in or not, and is no longer a first run. */
let asked = false
/** This page load is the first run's second, which is its last: a guide left open twice is a no. */
let last = false
let settled = 0
let timer: number | undefined
let host: GuideHost | null = null
let drawn = ''
let editLayout: GuideModel['editLayout'] | null = null

const remember = (progress: 'new' | GuideStep | 'done'): void => {
  try {
    if (storedValue(PROGRESS_KEY) !== progress) storeValue(PROGRESS_KEY, progress)
  } catch (error) {
    log(`guide progress not saved: ${errorText(error)}`)
  }
}

/**
 * Mark a painter with nothing stored as new. Runs before any feature stores a value: every run of
 * Caelestis stores some, so anything there at all means an earlier run, in this build or in the one
 * its settings came from. Where storage can't be read there is no telling, so no guide.
 */
export const rememberFirstRun = (): void => {
  if (storedKeys('caelestis').length === 0) remember('new')
}

// ---- What's on screen ---------------------------------------------------------------------------

/** Where `el` shows, or null while it doesn't. */
const shownAt = (el: Element | null | undefined): LayoutRect | null => {
  if (el == null || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    return null
  const { x, y, width: w, height: h } = el.getBoundingClientRect()
  return w === 0 || h === 0 ? null : { x, y, w, h }
}

const find = (item: LayoutItem): Element | null => {
  const box = (item.within === undefined ? document : item.within())?.querySelector(item.box)
  return (item.scales === undefined ? box : box?.querySelector(item.scales)) ?? null
}

const rectOf = (id: string): LayoutRect | null => {
  const item = layoutItem.get(id)
  return item === undefined ? null : shownAt(find(item))
}

/** The layout's items that sit on the map as elements of their own, by element id. */
const itemByElement = new Map(LAYOUT_ITEMS.map((item) => [item.box, item.id]))

/** Every button on the map now: Wplace's as the layout knows them, and ours with what they do. */
const buttonsOnScreen = (): GuideModel['buttons'] => {
  const ours = [...railContainer().children].flatMap((el) => {
    const rect = shownAt(el)
    if (rect === null) return []
    const id = itemByElement.get(`#${el.id}`) ?? el.id
    const label = layoutItem.get(id)?.label ?? (el as RailControl).model?.label
    return [{ id, rect, says: SAYS[id] ?? sayGroup(el) ?? label }]
  })
  // A group's controls come and go with it, so its button alone is outlined.
  const known = new Set([...ours.map(({ id }) => id), ...groupedControls()])
  const others = LAYOUT_ITEMS.flatMap((item) => {
    const rect = known.has(item.id) || item.element !== undefined ? null : shownAt(find(item))
    return rect === null ? [] : [{ id: item.id, rect }]
  })
  return [...ours, ...others]
}

/**
 * Whether the guide has to wait. A signed-out painter has Wplace's own welcome and sign-in ahead of
 * them, and no Paint button until they're through; Wplace's other screens take Paint away too.
 */
const inTheWay = (): boolean =>
  isPaintOpen() ||
  isClaimModeActive() ||
  isTemplateStudioOpen() ||
  document.querySelector(OPEN_DIALOG) !== null ||
  document.getElementById(PANEL_ID) !== null ||
  rectOf('c-menu') === null ||
  (!asked && rectOf('w-paint') === null)

// ---- The guide ----------------------------------------------------------------------------------

const takeDown = (): void => {
  host?.remove()
  host = null
  drawn = ''
}

const stop = (): void => {
  step = null
  window.clearInterval(timer)
  timer = undefined
  takeDown()
}

const finish = (): void => {
  stop()
  remember('done')
}

const onIntent = (intent: GuideIntent): void => {
  if (intent.type === 'next') {
    step = 'layout'
    look()
    return
  }
  finish()
  if (intent.type === 'edit-layout') openEditLayout()
}

const mount = (): GuideHost => {
  const el = document.createElement('caelestis-guide')
  el.id = HOST_ID
  el.style.zIndex = EDITOR_LAYER
  applyWplaceTheme(el)
  el.addEventListener('caelestis-guide-intent', (event) => onIntent(event.detail))
  return el
}

/** Show the guide where the page has it now, or take it down while it has to wait. */
const look = (): void => {
  if (step === null || editLayout === null) return
  // The painter found edit layout without it.
  if (isEditingLayout()) {
    finish()
    return
  }
  if (inTheWay()) {
    settled = 0
    takeDown()
    return
  }
  settled += 1
  if (!asked && host === null && settled < SETTLED_LOOKS) return
  const onScreen = buttonsOnScreen()
  const model: GuideModel = {
    step,
    viewport: {
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    },
    buttons:
      step === 'layout'
        ? onScreen
        : onScreen.filter(({ id }) => id === 'c-menu').map(({ id, rect }) => ({ id, rect })),
    onScreen: [
      ...onScreen.map(({ rect }) => rect),
      ...groupedControls().flatMap((id) => rectOf(id) ?? []),
    ],
    paint: rectOf('w-paint'),
    editLayout,
  }
  const next = JSON.stringify(model)
  if (next === drawn) return
  drawn = next
  const el = host ?? mount()
  el.model = model
  if (host === null) document.body.append(el)
  host = el
  if (!asked) remember(last ? 'done' : step)
}

const start = (at: GuideStep): void => {
  stop()
  step = at
  settled = 0
  timer = window.setInterval(look, LOOK_MS)
}

/** Show the guide from its start, asked for in Settings. */
export const showGuide = (): void => {
  asked = true
  start('moon')
}

/**
 * Show the guide on a first run, once Wplace is ready for it. Left open through a reload, it comes
 * back once at the step it was on, and not again. `button` is how Edit layout's own button looks.
 * Returns how to stop.
 */
export const installGuide = (button: GuideModel['editLayout']): Stop => {
  editLayout = button
  window.addEventListener('resize', look)
  const uninstall = stopAll(
    () => window.removeEventListener('resize', look),
    // Finished or skipped in another tab.
    onStoredValueChange((key) => {
      if (key === PROGRESS_KEY && !asked && storedValue(key) === 'done') stop()
    }),
    () => {
      stop()
      asked = false
    },
  )
  const progress = storedValue(PROGRESS_KEY)
  const left = STEPS.find((each) => each === progress)
  if (left !== undefined || progress === 'new') {
    last = left !== undefined
    start(left ?? 'moon')
  }
  return uninstall
}
