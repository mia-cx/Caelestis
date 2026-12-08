import { drawIcon } from '@caelestis/ui/elements'
import { type CalendarEvent, calendarFile } from '../calendar-event.js'
import { chargeForecast, formatCountdown, onChargesChange } from '../wplace-charges.js'
import { paintDockButton } from '../wplace-dom.js'
import { GAP } from './metrics.js'
import { applyWplaceTheme } from './theme.js'

/**
 * "Full in 24:45", sitting just above Wplace's Paint button.
 *
 * Wplace's own dock shows the charge count and the seconds to the *next* charge. What it never
 * says is when the pile stops growing, which is the number a painter plans around: leave now and
 * come back before charges overflow. The chip is ours, positioned over their button the way the
 * rail is positioned beside theirs, so their re-renders cannot take it away.
 *
 * While it counts down, pressing it saves that moment as a calendar event, so the reminder reaches
 * the painter with Wplace closed.
 */
const CHIP_ID = 'caelestis-charge-forecast'
const TICK_MS = 1_000
const SVG_NS = 'http://www.w3.org/2000/svg'

const CALENDAR_FILENAME = 'wplace-charges-full.ics'
const MINUTE_MS = 60_000
/** RFC 5545 needs an end after the start, and calendars draw a zero-length event poorly. */
const EVENT_LENGTH_MS = 15 * MINUTE_MS

interface Chip {
  readonly button: HTMLButtonElement
  readonly label: HTMLSpanElement
  /** ", add to calendar" for screen readers, so the per-second countdown never rewrites an attribute. */
  readonly action: HTMLSpanElement
  readonly icon: SVGSVGElement
}

/**
 * The calendar event for charges full at `fullAt`. Its start rounds up to the minute, the precision
 * calendars show, so it never alerts early; the same minute keeps the same UID, so adding it twice
 * updates one event.
 */
const chargesFullEvent = (fullAt: number): CalendarEvent => {
  const start = Math.ceil(fullAt / MINUTE_MS) * MINUTE_MS
  return {
    uid: `charges-full-${start}@caelestis`,
    start: new Date(start),
    end: new Date(start + EVENT_LENGTH_MS),
    summary: 'Wplace charges full',
    description: 'https://wplace.live/',
  }
}

/**
 * Hand `ics` to the browser as a file. A data URL rather than a blob, as add-to-calendar-button
 * does: Safari on iOS opens a downloaded `text/calendar` file in its Add to Calendar sheet, and has
 * failed blob downloads where every other browser saves both alike.
 */
const saveCalendarFile = (ics: string): void => {
  const link = document.createElement('a')
  link.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`
  link.download = CALENDAR_FILENAME
  link.hidden = true
  document.body.append(link)
  link.click()
  link.remove()
}

const addToCalendar = (): void => {
  const now = Date.now()
  const forecast = chargeForecast(now)
  if (forecast === null || forecast.full) return
  saveCalendarFile(calendarFile(chargesFullEvent(now + forecast.fullInMs), new Date(now)))
}

let current: Chip | null = null

const chip = (): Chip => {
  if (current?.button.isConnected) return current
  const button = document.createElement('button')
  button.type = 'button'
  button.id = CHIP_ID
  applyWplaceTheme(button)
  Object.assign(button.style, {
    position: 'fixed',
    zIndex: '30',
    margin: '0',
    border: '0',
    appearance: 'none',
    cursor: 'pointer',
    padding: '0.125rem 0.625rem',
    borderRadius: 'var(--caelestis-pill-radius)',
    font: '600 0.75rem/1.25rem var(--caelestis-font)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    background: 'var(--caelestis-surface)',
    color: 'var(--caelestis-text)',
    boxShadow: 'var(--caelestis-popover-shadow)',
  })
  const label = document.createElement('span')
  const icon = document.createElementNS(SVG_NS, 'svg')
  // Inline, not flex: an inline `display` would beat the `[hidden]` rule that hides the chip.
  // 12px: Pixelarticons are whole pixels at multiples of 12px only.
  Object.assign(icon.style, {
    width: '0.75rem',
    height: '0.75rem',
    marginInlineStart: '0.25rem',
    verticalAlign: '-0.125rem',
  })
  // Visually hidden: the visible countdown is the rest of the button's accessible name.
  const action = document.createElement('span')
  action.textContent = ', add to calendar'
  Object.assign(action.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  })
  button.append(label, action, icon)
  button.addEventListener('click', addToCalendar)
  button.hidden = true
  document.body.appendChild(button)
  current = { button, label, action, icon }
  return current
}

/** Refresh the text from the projected charges; hidden until Wplace has reported any. */
export const renderChargeForecast = (): void => {
  const { button, label, action, icon } = chip()
  const forecast = chargeForecast()
  button.hidden = forecast === null
  if (forecast === null) return
  // Written only on change: the tick runs every second, and a rewrite is DOM churn even when the
  // countdown reads the same.
  const text = forecast.full ? 'Charges full' : `Full in ${formatCountdown(forecast.fullInMs)}`
  if (label.textContent !== text) {
    label.textContent = text
    // Full charges leave no moment to add, and the chip lets the map have its clicks again.
    button.disabled = forecast.full
    button.style.pointerEvents = forecast.full ? 'none' : ''
    // Inline-block: Wplace's stylesheet makes every svg a block, which would wrap it under the text.
    icon.style.display = forecast.full ? 'none' : 'inline-block'
    // Redrawn with the text, so it follows a change of icon set.
    if (!forecast.full) drawIcon(icon, 'calendarAdd')
    action.hidden = forecast.full
    // A new width moves its centre.
    positionChargeForecast()
  }
  button.title = `${Math.floor(forecast.count)} of ${forecast.max} charges`
}

/**
 * Follow Wplace's Paint button; called with the rail whenever their layout may have moved. Centred
 * by its own width rather than a transform, so a layout rule can place it like any other item.
 */
export const positionChargeForecast = (): void => {
  const { button: el } = chip()
  const anchor = paintDockButton()?.getBoundingClientRect()
  if (anchor === undefined || anchor.width === 0) {
    el.style.visibility = 'hidden'
    return
  }
  const left = `${anchor.left + anchor.width / 2 - el.offsetWidth / 2}px`
  const bottom = `${window.innerHeight - anchor.top + GAP / 2}px`
  el.style.visibility = ''
  if (el.style.left !== left) el.style.left = left
  if (el.style.bottom !== bottom) el.style.bottom = bottom
}

/**
 * Subscribe now; touch the DOM only once there is a body. The userscript runs at `document-start`,
 * where `document.body` is still null, and a throw here would leave the chip uninstalled for good.
 */
export const installChargeForecast = (): void => {
  const mount = (): void => {
    onChargesChange(renderChargeForecast)
    setInterval(renderChargeForecast, TICK_MS)
    renderChargeForecast()
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true })
  } else {
    mount()
  }
}
