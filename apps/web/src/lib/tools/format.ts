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
 * A duration in years, months, days and hours, rounded up: "1 year 2 months 3 days 4 hours".
 * Under a day it keeps the minutes ("5 hours 12 minutes"); past it they are noise, so it stops at
 * hours.
 */
export const duration = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'Never'
  const minutes = Math.ceil(ms / MINUTE_MS)
  const units = minutes < DAY_MINUTES ? UNITS : UNITS.slice(0, -1)
  let rest = minutes
  // Every unit but the last takes what fits whole; the last rounds up what remains, which is a
  // fraction of an hour after an odd number of 730.5-hour months.
  const values = units.map(([, size], index) => {
    const value = Math.floor(rest / size)
    rest -= value * size
    return index === units.length - 1 ? value + (rest > 0 ? 1 : 0) : value
  })
  // Rounding up can fill the day: 24 hours carry into it.
  if (units !== UNITS && values[3] === DAY_MINUTES / HOUR_MINUTES) {
    values[3] = 0
    values[2] = (values[2] ?? 0) + 1
  }
  const parts = units.flatMap(([unit], index) => {
    const value = values[index] ?? 0
    return value > 0 ? [count(value, unit)] : []
  })
  return parts.length === 0 ? count(0, 'minute') : parts.join(' ')
}

/** A whole number with thousands separators. */
export const whole = (value: number): string => Math.round(value).toLocaleString('en')
