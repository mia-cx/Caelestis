import { describe, expect, it } from 'vitest'
import { duration } from './format.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const YEAR = 365.25 * DAY
const MONTH = YEAR / 12

describe('duration', () => {
  it.each([
    [12 * MINUTE, '12 minutes'],
    [5 * HOUR + 12 * MINUTE, '5 hours 12 minutes'],
    [3 * DAY + 4 * HOUR, '3 days 4 hours'],
    [YEAR + 2 * MONTH + 3 * DAY + 4 * HOUR, '1 year 2 months 3 days 4 hours'],
    [2 * YEAR + 5 * HOUR, '2 years 5 hours'],
    // Past a day, a stray minute rounds up to the next hour.
    [DAY + MINUTE, '1 day 1 hour'],
    // A month is 730.5 hours: its half hour rounds up to an hour, never shows as minutes.
    [31 * DAY, '1 month 14 hours'],
    // Rounding up a half hour that fills the day carries into it.
    [MONTH + 23.5 * HOUR, '1 month 1 day'],
    // Rounding up reaches the year, never "11 months 30 days 11 hours".
    [YEAR - MINUTE, '1 year'],
    [Number.POSITIVE_INFINITY, 'Never'],
  ])('%d ms reads as %s', (ms, text) => {
    expect(duration(ms)).toBe(text)
  })
})
