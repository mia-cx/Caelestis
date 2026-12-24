import * as m from '@caelestis/i18n/messages'
import { drawIcon, slot } from '@caelestis/ui/elements'
import { type CalendarEvent, calendarFile } from '../calendar-event.js'
import type { Stop } from '../listeners.js'
import { bridgedNotification } from '../storage-bridge/connect.js'
import type { NotificationRequest } from '../storage-bridge/protocol.js'
import {
  chargeForecast,
  chargeReading,
  formatCountdown,
  onChargesChange,
  onChargesSignedOut,
} from '../wplace-charges.js'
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
 * the painter with Wplace closed. Where the painter has "Charges full" on in the Safari app, the
 * app notifies them instead: the chip keeps the notification on the forecast's time and, while the
 * app says one is pending, shows a bell in place of the calendar action.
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
  /**
   * The offer's words around the countdown, for screen readers, so the per-second countdown never
   * rewrites an attribute. A translation may put words before it as well as after.
   */
  readonly lead: HTMLSpanElement
  readonly action: HTMLSpanElement
  readonly icon: SVGSVGElement
}

/** What the chip offers while it counts down: a calendar event, or the app's notification. */
type Offer = 'calendar' | 'notification'

/** The chip's accessible name: the visible countdown, inside the sentence of its offer. */
const OFFER_ACTION: Record<Offer, (inputs: { countdown: string }) => string> = {
  calendar: m.charges_offer_calendar,
  notification: m.charges_offer_notification,
}

/** The offer's words before and after the countdown. */
const offerWords = (offer: Offer): [string, string] => {
  const [before = '', after = ''] = OFFER_ACTION[offer]({ countdown: slot('countdown') }).split(
    slot('countdown'),
  )
  return [before, after]
}

/** Rounded up to the minute, the precision calendars show, so neither event nor notification comes early. */
const ceilMinute = (time: number): number => Math.ceil(time / MINUTE_MS) * MINUTE_MS

/** When charges are full, to the minute. `null` while unknown or once they are full. */
const fullMinute = (now: number): number | null => {
  const forecast = chargeForecast(now)
  if (forecast === null || forecast.full) return null
  return ceilMinute(now + forecast.fullInMs)
}

/**
 * The calendar event for charges full at `start`. The same minute keeps the same UID, so adding it
 * twice updates one event.
 */
const chargesFullEvent = (start: number): CalendarEvent => {
  return {
    uid: `charges-full-${start}@caelestis`,
    start: new Date(start),
    end: new Date(start + EVENT_LENGTH_MS),
    summary: m.charges_full_event(),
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
  if (offer !== 'calendar') return
  const now = Date.now()
  const start = fullMinute(now)
  if (start === null) return
  saveCalendarFile(calendarFile(chargesFullEvent(start), new Date(now)))
}

let current: Chip | null = null
/** Whether the app has a "Charges full" notification pending, as it last answered. */
let offer: Offer = 'calendar'
/** The request last sent to the app, or `null` before the first. */
let sent: NotificationRequest | null = null
/** How many requests this page has sent, so only the answer to the last one shows. */
let sends = 0

/** Each answer says whether a notification is pending, which picks the chip's action. */
const send = (request: NotificationRequest): void => {
  sent = request
  const order = ++sends
  void bridgedNotification(request).then((pending) => {
    // An answer overtaken by a later request is about what that request replaced.
    if (order !== sends) return
    offer = pending ? 'notification' : 'calendar'
    // Before the chip mounts there may be no body yet; mounting renders the answer.
    if (current !== null) renderChargeForecast()
  })
}

/**
 * Keep the app's notification on the forecast as the charges change. Each reading is sent, stamped
 * with when this page observed it, so the app holds the newest any tab has seen, whatever another
 * tab or an earlier page sent before. Full charges are sent as such: the app withdraws a
 * notification they beat (a refused paint) and keeps one they reached when due. A page that loses
 * the reading it scheduled from withdraws it, and signing out withdraws it from any page
 * (`withdrawNotification`).
 */
const syncNotification = (): void => {
  const now = Date.now()
  const forecast = chargeForecast(now)
  if (forecast === null) {
    if (sent?.action === 'schedule') withdrawNotification()
    return
  }
  const due = now + forecast.fullInMs
  const reading = chargeReading()
  // A change that leaves the forecast as it was, like a paint acknowledged at the count already
  // spent, sends nothing: stamped now, it could replace another tab's newer reading. A fresh
  // reading always sends, so it can bring back a reminder another tab withdrew.
  const unchanged = forecast.full
    ? sent?.action === 'full'
    : sent?.action === 'schedule' &&
      sent.at === ceilMinute(due) &&
      Math.abs(sent.due - due) < SAME_DUE_MS
  if (unchanged && reading === sentReading) return
  sentReading = reading
  send(
    forecast.full
      ? { action: 'full', kind: 'chargesFull', observed: now }
      : { action: 'schedule', kind: 'chargesFull', at: ceilMinute(due), due, observed: now },
  )
}

/** How far apart two forecasts of the same moment can land, from the clock moving between them. */
const SAME_DUE_MS = 1000

/** The reading behind the last request sent, so a repeat of it is told from a fresh one. */
let sentReading: object | null = null

/**
 * Withdraw the app's notification. On sign-out this runs even on a page that never scheduled one,
 * since a page closed before may have left one for the account.
 */
const withdrawNotification = (): void => {
  send({ action: 'cancel', kind: 'chargesFull', observed: Date.now() })
}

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
  const hidden = (): HTMLSpanElement => {
    const span = document.createElement('span')
    Object.assign(span.style, {
      position: 'absolute',
      width: '1px',
      height: '1px',
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    })
    return span
  }
  const lead = hidden()
  const action = hidden()
  button.append(lead, label, action, icon)
  button.addEventListener('click', addToCalendar)
  button.hidden = true
  document.body.appendChild(button)
  current = { button, label, lead, action, icon }
  return current
}

/** Refresh the text from the projected charges; hidden until Wplace has reported any. */
export const renderChargeForecast = (): void => {
  const { button, label, lead, action, icon } = chip()
  const forecast = chargeForecast()
  button.hidden = forecast === null
  if (forecast === null) return
  // Written only on change: the tick runs every second, and a rewrite is DOM churn even when the
  // countdown reads the same.
  const text = forecast.full
    ? m.charges_full()
    : m.charges_full_in({ countdown: formatCountdown(forecast.fullInMs) })
  const shown = forecast.full ? null : offer
  // The offer drawn is kept on the button, so a chip rebuilt after Wplace's re-render draws it anew.
  if (label.textContent !== text || button.dataset.offer !== (shown ?? '')) {
    label.textContent = text
    button.dataset.offer = shown ?? ''
    // Only the calendar is an action: full charges leave no moment to add, and the app's
    // notification follows the forecast by itself. Otherwise the chip lets the map have its clicks.
    button.disabled = shown !== 'calendar'
    button.style.pointerEvents = shown === 'calendar' ? '' : 'none'
    // Inline-block: Wplace's stylesheet makes every svg a block, which would wrap it under the text.
    icon.style.display = shown === null ? 'none' : 'inline-block'
    // Redrawn with the text, so it follows a change of icon set.
    if (shown !== null) drawIcon(icon, shown === 'calendar' ? 'calendarAdd' : 'bell')
    const [before, after] = shown === null ? ['', ''] : offerWords(shown)
    lead.textContent = before
    action.textContent = after
    // A new width moves its centre.
    positionChargeForecast()
  }
  button.title = m.charges_count({ count: Math.floor(forecast.count), max: forecast.max })
}

/** The top of what Wplace draws just above Paint, which the countdown sits above; null for nothing. */
let above: number | null = null

/** Keep the countdown above `top`, a y on screen, as well as above Paint; null for Paint alone. */
export const keepChargeForecastAbove = (top: number | null): void => {
  if (above === top) return
  above = top
  positionChargeForecast()
}

/**
 * Follow Wplace's Paint button; called with the rail whenever their layout may have moved. Centred
 * by its own width rather than a transform, so a layout rule can place it like any other item.
 */
export const positionChargeForecast = (): void => {
  // Nothing to place while the countdown is switched off.
  if (current === null) return
  const { button: el } = chip()
  const anchor = paintDockButton()?.getBoundingClientRect()
  if (anchor === undefined || anchor.width === 0) {
    el.style.visibility = 'hidden'
    return
  }
  const left = `${anchor.left + anchor.width / 2 - el.offsetWidth / 2}px`
  const top = Math.min(anchor.top, above ?? anchor.top)
  const bottom = `${window.innerHeight - top + GAP / 2}px`
  el.style.visibility = ''
  if (el.style.left !== left) el.style.left = left
  if (el.style.bottom !== bottom) el.style.bottom = bottom
}

/** Coming back from the app, where the painter may have turned the notification on or off, ask again. */
const askAgain = (): void => {
  // The request keeps its stamp, so the app keeps another tab's newer one, and answers for it.
  if (document.visibilityState === 'visible' && sent !== null) send(sent)
}

/**
 * Keep the app's "Charges full" notification on the forecast, for the whole page. The painter turns
 * it on and off in the app, so it runs whether or not the countdown shows.
 */
export const startChargeNotification = (): void => {
  onChargesChange(syncNotification)
  onChargesSignedOut(withdrawNotification)
  document.addEventListener('visibilitychange', askAgain)
}

/** Show the countdown once there is a body. Returns how to take it away. */
export const startChargeForecast = (): Stop => {
  const stop = onChargesChange(renderChargeForecast)
  const timer = setInterval(renderChargeForecast, TICK_MS)
  renderChargeForecast()
  return () => {
    stop()
    clearInterval(timer)
    current?.button.remove()
    current = null
  }
}
