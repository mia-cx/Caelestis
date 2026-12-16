const MINUTE_MS = 60_000
const HOUR_MINUTES = 60
const DAY_MINUTES = 24 * HOUR_MINUTES
/** An average year, leap days included, so a month is exactly a twelfth of it. */
const YEAR_MINUTES = 365.25 * DAY_MINUTES
const MONTH_MINUTES = YEAR_MINUTES / 12

const UNITS = [
  ['year', YEAR_MINUTES],
  ['month', MONTH_MINUTES],
  ['day', DAY_MINUTES],
  ['hour', HOUR_MINUTES],
  ['minute', 1],
] as const

const count = (value: number, unit: string): string =>
  `${value.toLocaleString('en')} ${unit}${value === 1 ? '' : 's'}`

/**
 * A duration in years, months, days and hours: "1 year 2 months 3 days 4 hours". Under a day it
 * rounds up to the minute ("5 hours 12 minutes"). Past a day minutes are noise, so it rounds up to
 * the hour and stops there; an average month is 730.5 hours, so an odd number of months reads a
 * half hour short.
 */
export const duration = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'Never'
  const minutes = Math.ceil(ms / MINUTE_MS)
  const long = minutes >= DAY_MINUTES
  let rest = long ? Math.ceil(minutes / HOUR_MINUTES) * HOUR_MINUTES : minutes
  const parts: string[] = []
  for (const [unit, size] of UNITS) {
    if (long && unit === 'minute') break
    const value = Math.floor(rest / size)
    if (value > 0) parts.push(count(value, unit))
    rest -= value * size
  }
  return parts.length === 0 ? count(0, 'minute') : parts.join(' ')
}

/** A whole number with thousands separators. */
export const whole = (value: number): string => Math.round(value).toLocaleString('en')
