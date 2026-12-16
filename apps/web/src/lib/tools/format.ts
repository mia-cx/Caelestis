const MINUTE_MS = 60_000
const HOUR_MINUTES = 60
const DAY_MINUTES = 24 * HOUR_MINUTES

const count = (value: number, unit: string): string =>
  `${value.toLocaleString('en')} ${unit}${value === 1 ? '' : 's'}`

/** A duration to the minute, in its two largest units: "3 days 4 hours", "12 minutes". */
export const duration = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'Never'
  const minutes = Math.ceil(ms / MINUTE_MS)
  if (minutes < HOUR_MINUTES) return count(minutes, 'minute')
  const hours = Math.floor(minutes / HOUR_MINUTES)
  if (minutes < DAY_MINUTES) {
    const rest = minutes % HOUR_MINUTES
    return rest === 0 ? count(hours, 'hour') : `${count(hours, 'hour')} ${count(rest, 'minute')}`
  }
  const rest = hours % 24
  const days = count(Math.floor(minutes / DAY_MINUTES), 'day')
  return rest === 0 ? days : `${days} ${count(rest, 'hour')}`
}

/** A whole number with thousands separators. */
export const whole = (value: number): string => Math.round(value).toLocaleString('en')
