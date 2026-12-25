/** When recording began, in Unix milliseconds: the worldwide and region boards once each had been
 * asked for, and alliances from the first of Hugi-R's daily databases. */
export const RECORDED_FROM = {
  boards: Date.UTC(2026, 11, 25, 0, 48),
  alliances: Date.UTC(2026, 7, 31),
}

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
