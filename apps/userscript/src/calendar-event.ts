/**
 * One calendar event as an iCalendar (RFC 5545) file, which Apple Calendar, Google Calendar, and
 * Outlook all import. Times are written in UTC, so the file needs no time zone definitions, and the
 * event alerts at its start in calendars that add no alert of their own.
 */
export interface CalendarEvent {
  /** Identifies the event across files: importing the same UID again updates it, not adds it. */
  readonly uid: string
  readonly start: Date
  readonly end: Date
  readonly summary: string
  readonly description: string
}

/** RFC 5545 §3.1: lines longer than this many octets fold onto continuation lines. */
const MAX_LINE_OCTETS = 75

const utf8 = new TextEncoder()

/** `20261208T123000Z`: RFC 5545 §3.3.5's UTC form, to the second. */
const utcStamp = (date: Date): string =>
  date
    .toISOString()
    .replace(/\.\d{3}/, '')
    .replace(/[-:]/g, '')

/** RFC 5545 §3.3.11: TEXT escapes backslashes, semicolons, commas, and line breaks. */
const escapeText = (text: string): string =>
  text.replace(/[\\;,]/g, (char) => `\\${char}`).replace(/\r\n|\r|\n/g, '\\n')

/**
 * RFC 5545 §3.1: break a content line every 75 octets, each continuation starting with a space.
 * Breaks fall between code points, so a multi-byte character is never split.
 */
const fold = (line: string): string => {
  const lines: string[] = []
  let current = ''
  let octets = 0
  for (const char of line) {
    const size = utf8.encode(char).length
    if (octets + size > MAX_LINE_OCTETS) {
      lines.push(current)
      // The continuation's leading space counts toward its own 75.
      current = ' '
      octets = 1
    }
    current += char
    octets += size
  }
  lines.push(current)
  return lines.join('\r\n')
}

/** The `.ics` text for `event`, written at `stamp`. */
export const calendarFile = (event: CalendarEvent, stamp: Date): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Caelestis//Caelestis//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${escapeText(event.uid)}`,
    `DTSTAMP:${utcStamp(stamp)}`,
    `DTSTART:${utcStamp(event.start)}`,
    `DTEND:${utcStamp(event.end)}`,
    // A reminder, not an appointment: it never marks the painter busy.
    'TRANSP:TRANSPARENT',
    `SUMMARY:${escapeText(event.summary)}`,
    `DESCRIPTION:${escapeText(event.description)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(event.summary)}`,
    'TRIGGER:PT0S',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .map(fold)
    // Every line, the last included, ends in CRLF.
    .join('\r\n')
    .concat('\r\n')
