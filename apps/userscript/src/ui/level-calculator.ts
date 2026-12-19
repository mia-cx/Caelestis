import * as m from '@caelestis/i18n/messages'
import type { Stop } from '../listeners.js'
import { storedValue, storeValue } from '../stored-values.js'
import { onChargesChange } from '../wplace-charges.js'
import { levelEstimate, onLevelChange } from '../wplace-level.js'
import { applyWplaceTheme } from './theme.js'

/**
 * The level calculator widget: the painter's level, a goal level they pick, and the pixels and
 * time until it at their charge rate. Edit layout places it; it has no spot of its own, so the
 * layout hides it until a painter shows it.
 *
 * Its size is fixed, so a changing estimate never moves the items laid out around it.
 */
export const LEVEL_CALCULATOR_ID = 'caelestis-level-calculator'
/** The goal level, carried between builds like other settings. */
const TARGET_KEY = 'caelestis.level-target'
const TICK_MS = 1_000
const MINUTE_MS = 60_000
const HOUR_MINUTES = 60
const DAY_MINUTES = 24 * HOUR_MINUTES
const MAX_LEVEL = 99_999

const STYLE = `
#${LEVEL_CALCULATOR_ID} {
  position: fixed; z-index: 30; box-sizing: border-box; width: 13rem; height: 4.75rem;
  display: grid; align-content: center; gap: 0.125rem; padding: 0.375rem 0.625rem;
  border-radius: var(--caelestis-radius); background: var(--caelestis-surface);
  color: var(--caelestis-text); box-shadow: var(--caelestis-popover-shadow);
  font: 600 0.75rem/1.25rem var(--caelestis-font); font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
#${LEVEL_CALCULATOR_ID} [data-row] { display: flex; align-items: center; gap: 0.5rem; }
#${LEVEL_CALCULATOR_ID} label { margin-inline-start: auto; display: flex; align-items: center; gap: 0.375rem; color: var(--caelestis-muted-text); }
#${LEVEL_CALCULATOR_ID} input {
  box-sizing: border-box; width: 4.25rem; height: 1.25rem; padding: 0 0.25rem; margin: 0;
  border: var(--caelestis-border-width) solid var(--caelestis-border); border-radius: 0.25rem;
  background: var(--caelestis-raised-surface); color: var(--caelestis-text); font: inherit;
  text-align: end; appearance: textfield; -moz-appearance: textfield;
}
#${LEVEL_CALCULATOR_ID} input::-webkit-inner-spin-button,
#${LEVEL_CALCULATOR_ID} input::-webkit-outer-spin-button { appearance: none; margin: 0; }
#${LEVEL_CALCULATOR_ID} input:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 1px; }
#${LEVEL_CALCULATOR_ID} [data-estimate] { color: var(--caelestis-muted-text); font-weight: 500; }
#${LEVEL_CALCULATOR_ID}[hidden], #${LEVEL_CALCULATOR_ID} [hidden] { display: none !important; }
`

/**
 * How long until the goal, rounded up to the minute: "3 h 12 min at your charge rate". The rate
 * only matters once the charges on hand run out; until then it's "Ready now".
 */
export const timeToGoal = (ms: number): string => {
  if (ms <= 0) return m.level_ready_now()
  const minutes = Math.ceil(ms / MINUTE_MS)
  const hours = Math.floor(minutes / HOUR_MINUTES)
  const duration =
    minutes < HOUR_MINUTES
      ? m.level_duration_minutes({ minutes })
      : minutes < DAY_MINUTES
        ? m.level_duration_hours({ hours, minutes: minutes % HOUR_MINUTES })
        : m.level_duration_days({ days: Math.floor(minutes / DAY_MINUTES), hours: hours % 24 })
  return m.level_at_charge_rate({ duration })
}

const pixelCount = (count: number): string => m.level_pixels({ count })

const readTarget = (): number | null => {
  try {
    const value = Number(storedValue(TARGET_KEY))
    return Number.isSafeInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

let target: number | null = null

interface Parts {
  readonly style: HTMLStyleElement
  readonly root: HTMLElement
  readonly level: HTMLElement
  readonly goal: HTMLLabelElement
  readonly input: HTMLInputElement
  readonly pixels: HTMLElement
  readonly time: HTMLElement
}

let parts: Parts | null = null

const setText = (el: HTMLElement, text: string): void => {
  if (el.textContent !== text) el.textContent = text
}

/** Refresh from the latest reading; hidden until Wplace has answered whether anyone is signed in. */
export const renderLevelCalculator = (): void => {
  if (parts === null) return
  const { root, level, goal, input, pixels, time } = parts
  const result = levelEstimate(target)
  root.hidden = result === null
  if (result === null) return
  for (const el of [goal, pixels, time]) el.hidden = result === 'signed-out'
  if (result === 'signed-out') {
    setText(level, m.level_sign_in())
    return
  }
  setText(level, m.level_current({ level: Math.floor(result.level) }))
  input.min = String(Math.floor(result.level) + 1)
  // Never rewrite what the painter is typing.
  if (document.activeElement !== input) input.value = String(result.target)
  setText(pixels, pixelCount(result.pixelsLeft))
  setText(time, result.inMs === null ? '' : timeToGoal(result.inMs))
}

const mountParts = (): Parts => {
  const style = document.createElement('style')
  style.textContent = STYLE
  document.head.append(style)

  const root = document.createElement('div')
  root.id = LEVEL_CALCULATOR_ID
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', m.feature_level_calculator())
  applyWplaceTheme(root)
  const top = document.createElement('div')
  top.dataset.row = ''
  const level = document.createElement('span')
  const goal = document.createElement('label')
  goal.append(m.level_goal())
  const input = document.createElement('input')
  input.type = 'number'
  input.inputMode = 'numeric'
  input.step = '1'
  input.max = String(MAX_LEVEL)
  goal.append(input)
  top.append(level, goal)
  const pixels = document.createElement('div')
  const time = document.createElement('div')
  time.dataset.estimate = ''
  root.append(top, pixels, time)
  root.hidden = true

  input.addEventListener('input', () => {
    const value = input.valueAsNumber
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LEVEL) return
    target = value
    try {
      storeValue(TARGET_KEY, String(value))
    } catch {
      // Kept for this session; the next load starts from the next level.
    }
    renderLevelCalculator()
  })
  // A goal already reached reads back as the next level once the field lets go.
  input.addEventListener('blur', renderLevelCalculator)
  document.body.append(root)
  return { style, root, level, goal, input, pixels, time }
}

/** Build the widget and keep it current, once there is a body. Returns how to take it away. */
export const startLevelCalculator = (): Stop => {
  target = readTarget()
  const mounted = mountParts()
  parts = mounted
  const stops = [onLevelChange(renderLevelCalculator), onChargesChange(renderLevelCalculator)]
  const timer = setInterval(renderLevelCalculator, TICK_MS)
  renderLevelCalculator()
  return () => {
    for (const stop of stops) stop()
    clearInterval(timer)
    mounted.root.remove()
    mounted.style.remove()
    parts = null
  }
}
