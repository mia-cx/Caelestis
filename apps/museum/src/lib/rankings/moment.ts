import * as m from '@caelestis/i18n/messages'

/** The way out of a moment before recording began at `start`: a button to the first recording.
 * None once it began, or when nothing was ever recorded (`Infinity`). */
export const toFirstRecording = (t: number, start: number, seek: (t: number) => void) =>
  t < start && Number.isFinite(start)
    ? { name: m.rankings_first(), run: () => seek(start) }
    : undefined

/** "25 Dec 2026, 02:45" in UTC, in `locale`'s order. */
export const formatMinute = (t: number, locale: string) =>
  new Date(t).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
    timeZone: 'UTC',
  })

/** "25 Dec 2026" in UTC, in `locale`'s order. */
export const formatDay = (t: number, locale: string) =>
  new Date(t).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
