import { describe, expect, it } from 'vitest'
import { formatEmbed, loopSpeed, oembed, parseEmbed } from './embed.ts'

const HOUR = 3_600_000
const query = (text: string) => new URLSearchParams(text)
const ORIGIN = 'https://archive.caelest.is'
const ask = (link: string, extra = '') =>
  oembed(new URL(`${ORIGIN}/oembed?url=${encodeURIComponent(link)}${extra}`))

describe('embeds', () => {
  it('read back the view, span and speed they were made from', () => {
    const embed = {
      place: { lat: 48.8566, lng: 2.3522, zoom: 13 },
      from: Date.UTC(2026, 11, 10, 12),
      to: Date.UTC(2026, 11, 11, 12),
      speed: 2 * HOUR,
    }
    const text = formatEmbed(embed)
    expect(text).toBe(
      'lat=48.8566&lng=2.3522&zoom=13&from=2026-12-10T12:00Z&to=2026-12-11T12:00Z&speed=2h',
    )
    expect(parseEmbed(query(text))).toEqual(embed)
  })

  it("end their span on an app link's moment", () => {
    expect(parseEmbed(query('lat=1&lng=2&zoom=3&t=2026-12-10T14:30Z'))).toEqual({
      place: { lat: 1, lng: 2, zoom: 3 },
      from: undefined,
      to: Date.UTC(2026, 11, 10, 14, 30),
      speed: undefined,
    })
  })

  it.each([
    ['a day plays at 1.6 h/s', [0, 24 * HOUR], 1.6 * HOUR],
    ['ten seconds plays in real time, the slowest', [0, 10_000], 1_000],
    [
      'a century plays at a year a second, the fastest',
      [0, 100 * 365 * 24 * HOUR],
      365 * 24 * HOUR,
    ],
  ])('play their span in about 15 seconds: %s', (_, span, speed) => {
    expect(loopSpeed(span as [number, number])).toBeCloseTo(speed)
  })
})

describe('oEmbed', () => {
  it('answers an app link with an iframe looping the day up to its moment', () => {
    const answer = ask(`${ORIGIN}/?lat=48.8566&lng=2.3522&zoom=13&t=2026-12-10T14:30Z`)
    expect(answer).toMatchObject({ version: '1.0', type: 'rich', width: 640, height: 360 })
    expect(answer?.html).toBe(
      `<iframe src="${ORIGIN}/embed?lat=48.8566&amp;lng=2.3522&amp;zoom=13&amp;to=2026-12-10T14:30Z" width="640" height="360" title="Wplace timelapse" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`,
    )
  })

  it('fits the iframe within the size a site asks for, keeping its shape', () => {
    expect(ask(`${ORIGIN}/embed?lat=1&lng=2&zoom=3`, '&maxwidth=320&maxheight=1000')).toMatchObject(
      {
        width: 320,
        height: 180,
      },
    )
  })

  it.each([
    ['another site', 'https://example.com/?lat=1&lng=2'],
    ['another page of this one', `${ORIGIN}/start`],
    ['no link at all', 'not a link'],
  ])('answers nothing for %s', (_, link) => {
    expect(ask(link)).toBeUndefined()
  })
})
