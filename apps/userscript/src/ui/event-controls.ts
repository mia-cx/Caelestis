import type { LayoutRect } from '@caelestis/shared'
import { EVENT_CONTROLS, EVENT_PLACE_PICKER, EVENT_ROW, eventRoot } from '../wplace-event.js'

/**
 * What edit layout needs from the Wplace event's shadow root: a stylesheet of its own, since the
 * page's doesn't reach in, word of what the event shows, and where it draws its controls.
 */

const RULES_ID = 'caelestis-event-layout-rules'
/** What a control draws above its own box: its icon, which stands on the button. */
const ICON = '.icon'
/** Wplace swaps these with the `hidden` attribute. */
const SWAPPED = [EVENT_ROW, EVENT_CONTROLS.village, EVENT_PLACE_PICKER]

/** Our stylesheet in the event's shadow root, added the first time. */
const rulesIn = (root: ShadowRoot): HTMLStyleElement => {
  const found = root.getElementById(RULES_ID)
  if (found instanceof HTMLStyleElement) return found
  const style = document.createElement('style')
  style.id = RULES_ID
  root.append(style)
  return style
}

/** Apply `css` inside the event's shadow root, while the event is on the page. */
export const writeEventRules = (css: string): void => {
  const root = eventRoot()
  if (root === null) return
  const style = rulesIn(root)
  if (style.textContent !== css) style.textContent = css
}

/** One control as Wplace draws it, before the layout moves or scales it. */
export interface EventControl {
  readonly rect: LayoutRect
  /** How far its icon stands above `rect`. */
  readonly over: number
}

/** Measurements by viewport and by which controls were lifted out; cleared when the event redraws. */
const measured = new Map<string, ReadonlyMap<string, EventControl>>()

/**
 * Where Wplace draws each control of the event with the ones in `away` lifted out, by selector:
 * the row as well as the village button, whichever of the two shows. The hidden one is laid out
 * unseen and put back before the browser paints, so knowing its place needs no waiting for it.
 */
export const drawnEventControls = (away: readonly string[]): ReadonlyMap<string, EventControl> => {
  const root = eventRoot()
  if (root === null) return new Map()
  const key = [window.innerWidth, window.innerHeight, ...away].join(' ')
  const known = measured.get(key)
  if (known !== undefined) return known
  const style = rulesIn(root)
  const rules = style.textContent
  const lifted = away.map((box) => `${box} { position: fixed !important; }`).join('\n')
  style.textContent = `@layer caelestis-layout {
:is(${EVENT_ROW}, ${EVENT_CONTROLS.village}) { display: flex !important; }
${lifted}
}`
  const controls = new Map<string, EventControl>()
  for (const box of Object.values(EVENT_CONTROLS)) {
    const el = root.querySelector(box)
    if (el === null) continue
    const { x, y, width, height } = el.getBoundingClientRect()
    if (width === 0 || height === 0) continue
    // Its styles rather than its rect, which moves with the icon's hover and idle animations.
    const icon = el.querySelector(ICON)
    const top = icon === null ? Number.NaN : Number.parseFloat(getComputedStyle(icon).top)
    controls.set(box, { rect: { x, y, w: width, h: height }, over: top < 0 ? -top : 0 })
  }
  style.textContent = rules
  measured.set(key, controls)
  return controls
}

/** Where the painter picks a place for their village, while the event asks. */
export const eventPlacePicker = (): DOMRect | null => {
  const picker = eventRoot()?.querySelector<HTMLElement>(EVENT_PLACE_PICKER)
  return picker == null || picker.hidden ? null : picker.getBoundingClientRect()
}

const followed = new WeakSet<ShadowRoot>()

/**
 * Follow the event's controls, which observers of the page don't see. `swapped` runs when Wplace
 * shows or hides one, before the browser paints it; `redrawn` when their text or icons change.
 */
export const followEventControls = (swapped: () => void, redrawn: () => void): void => {
  const root = eventRoot()
  if (root === null || followed.has(root)) return
  followed.add(root)
  const redraw = (): void => {
    measured.clear()
    redrawn()
  }
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'childList')) redraw()
    if (records.some((record) => record.type === 'attributes')) swapped()
  })
  for (const box of SWAPPED) {
    const el = root.querySelector(box)
    if (el !== null)
      observer.observe(el, { attributeFilter: ['hidden'], childList: true, subtree: true })
  }
  // The event's own font sizes the village button.
  document.fonts.addEventListener('loadingdone', redraw)
}
