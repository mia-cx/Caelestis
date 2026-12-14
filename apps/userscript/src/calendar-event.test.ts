import { describe, expect, it } from 'vitest'
import { type CalendarEvent, calendarFile } from './calendar-event.js'

const event = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  uid: 'charges-full-1796736600000@caelestis',
  start: new Date('2026-12-08T13:30:00Z'),
  end: new Date('2026-12-08T13:45:00Z'),
  summary: 'Wplace charges full',
  description: 'https://wplace.live/',
  ...overrides,
})

const STAMP = new Date('2026-12-08T12:04:59.250Z')

/** The content lines of an `.ics` text, continuation lines joined back on (RFC 5545 §3.1). */
const unfolded = (ics: string): string[] => ics.replace(/\r\n /g, '').split('\r\n')

describe('calendarFile', () => {
  it('writes one UTC event with an alert at its start, in CRLF lines', () => {
    expect(calendarFile(event(), STAMP)).toBe(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Caelestis//Caelestis//EN',
        'CALSCALE:GREGORIAN',
        'BEGIN:VEVENT',
        'UID:charges-full-1796736600000@caelestis',
        'DTSTAMP:20261208T120459Z',
        'DTSTART:20261208T133000Z',
        'DTEND:20261208T134500Z',
        'TRANSP:TRANSPARENT',
        'SUMMARY:Wplace charges full',
        'DESCRIPTION:https://wplace.live/',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:Wplace charges full',
        'TRIGGER:PT0S',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    )
  })

  it('escapes text so its punctuation and line breaks stay inside the value', () => {
    const ics = calendarFile(event({ summary: 'Paint; then rest, a\\b\nlater\r\nagain' }), STAMP)
    expect(unfolded(ics)).toContain('SUMMARY:Paint\\; then rest\\, a\\\\b\\nlater\\nagain')
  })

  it('folds long lines at 75 octets without splitting a character', () => {
    // Three-octet characters, offset by one so a 75-octet boundary falls inside one of them.
    const description = `x${'界'.repeat(60)}`
    const ics = calendarFile(event({ description }), STAMP)
    const octets = new TextEncoder()
    for (const line of ics.split('\r\n')) expect(octets.encode(line).length).toBeLessThanOrEqual(75)
    expect(unfolded(ics)).toContain(`DESCRIPTION:${description}`)
  })
})
