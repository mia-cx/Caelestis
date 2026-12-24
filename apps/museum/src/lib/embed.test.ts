import { describe, expect, it } from 'vitest'
import { EMBED_MAP, oembed } from './embed.ts'
import { framingRect, screenRect } from './export.ts'
import { formatSpan, parsePermalink } from './permalink.ts'

const ORIGIN = 'https://archive.caelest.is'
const ask = (link: string, extra = '') =>
  oembed(new URL(`${ORIGIN}/oembed?url=${encodeURIComponent(link)}${extra}`))

describe('oEmbed', () => {
  // A 1000 × 500 pixel selection over Paris, as Copy iframe frames it for the snippet.
  const rect = {
    x: [1_037_000, 1_038_000] as [number, number],
    y: [704_000, 704_500] as [number, number],
  }
  const span = {
    start: Date.UTC(2026, 11, 10, 12),
    end: Date.UTC(2026, 11, 11, 12),
    speed: 6 * 3_600_000,
  }
  const copied = `${ORIGIN}/embed?${formatSpan(framingRect(rect, EMBED_MAP), span)}`

  it.each([
    ["at the snippet's own size", ''],
    ['narrowed by the site', '&maxwidth=320'],
  ])('keeps a copied selection whole in the iframe, %s', (_, extra) => {
    const answer = ask(copied, extra)
    const src = /src="([^"]+)"/.exec(answer?.html ?? '')?.[1].replaceAll('&amp;', '&') ?? ''
    const place = parsePermalink(new URL(src).searchParams).place
    if (!answer || !place) throw new Error('no embed')
    const map = { width: answer.width, height: answer.height - 44 }
    const on = screenRect(place, rect, map)
    // Inside the map, to within the zoom's two decimals, and filling it one way.
    const slack = 1
    expect(on.left).toBeGreaterThanOrEqual(-slack)
    expect(on.top).toBeGreaterThanOrEqual(-slack)
    expect(on.left + on.width).toBeLessThanOrEqual(map.width + slack)
    expect(on.top + on.height).toBeLessThanOrEqual(map.height + slack)
    expect(Math.max(on.width / map.width, on.height / map.height)).toBeCloseTo(1, 1)
  })

  it('answers a link whose span runs past any date as its moment alone', () => {
    const answer = ask(`${ORIGIN}/?lat=1&lng=2&zoom=3&t=2026-12-10T12:00Z&span=999999999999d`)
    expect(answer?.html).toContain(
      '/embed?lat=1&amp;lng=2&amp;zoom=3&amp;t=2026-12-09T12:00Z&amp;end=2026-12-10T12:00Z"',
    )
  })

  it('answers an app link with an iframe looping the day up to its moment', () => {
    const answer = ask(`${ORIGIN}/?lat=48.8566&lng=2.3522&zoom=13&t=2026-12-10T14:30Z`)
    expect(answer).toMatchObject({ version: '1.0', type: 'rich', width: 640, height: 360 })
    expect(answer?.html).toBe(
      `<iframe src="${ORIGIN}/embed?lat=48.8566&amp;lng=2.3522&amp;zoom=13&amp;t=2026-12-09T14:30Z&amp;end=2026-12-10T14:30Z" width="640" height="360" title="Wplace timelapse" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`,
    )
  })

  it("keeps an app link's view, span and pace", () => {
    const link = '?lat=1&lng=2&zoom=3&t=2026-12-10T12:00Z&end=2026-12-13T12:00Z&duration=10s'
    const html = ask(`${ORIGIN}/${link}`)?.html ?? ''
    const src = /src="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&') ?? ''
    const { place, span } = parsePermalink(new URLSearchParams(link))
    expect(parsePermalink(new URL(src).searchParams)).toMatchObject({ place, span })
  })

  it.each([
    ['speed', '&speed=2h', 2 * 3_600_000],
    ['duration', '&duration=12s', 2 * 3_600_000],
  ])("loops the day up to a moment at the link's %s", (_, pace, speed) => {
    const link = `?lat=1&lng=2&zoom=3&t=2026-12-12T12:00Z${pace}`
    const html = ask(`${ORIGIN}/${link}`)?.html ?? ''
    const src = /src="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&') ?? ''
    expect(parsePermalink(new URL(src).searchParams).span).toEqual({
      start: Date.UTC(2026, 11, 11, 12),
      end: Date.UTC(2026, 11, 12, 12),
      speed,
    })
  })

  it.each([
    [
      'a span',
      '?lat=1&lng=2&zoom=3&t=2026-12-10T12:00Z&end=2026-12-11T12:00Z&street=false&flash=true',
    ],
    ['a moment', '?lat=1&lng=2&zoom=3&t=2026-12-10T12:00Z&street=false&flash=true'],
    ['the newest moment', '?lat=1&lng=2&zoom=3&street=false&flash=true'],
  ])(
    'keeps the street map off and the flashes on for an app link to %s that asks so',
    (_, link) => {
      const html = ask(`${ORIGIN}/${link}`)?.html ?? ''
      const src = /src="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&') ?? ''
      expect(parsePermalink(new URL(src).searchParams)).toMatchObject({
        street: false,
        flash: true,
      })
    },
  )

  it('keeps the pace of a link to the newest moment, which names no t', () => {
    const html = ask(`${ORIGIN}/?lat=1&lng=2&zoom=3&speed=2h`)?.html ?? ''
    const src = /src="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&') ?? ''
    expect(parsePermalink(new URL(src).searchParams).speed).toBe(2 * 3_600_000)
  })

  it.each([
    ['no room for the map', '&maxheight=44'],
    ['too little width for the controls', '&maxwidth=100'],
  ])('answers nothing when the size a site asks for leaves %s', (_, size) => {
    expect(ask(`${ORIGIN}/embed?lat=1&lng=2&zoom=3`, size)).toBeUndefined()
  })

  it('fits the iframe within the size a site asks for, keeping its shape', () => {
    expect(ask(`${ORIGIN}/embed?lat=1&lng=2&zoom=3`, '&maxwidth=320&maxheight=1000')).toMatchObject(
      {
        width: 320,
        height: 180,
      },
    )
  })

  it('embeds a www replay after the oEmbed endpoint redirects to the museum', () => {
    const request = new URL('https://wplace.museum/oembed')
    const replay = 'https://www.wplace.museum/?lat=1&lng=2&zoom=3'
    request.searchParams.set('url', replay)
    expect(oembed(request)?.html).toContain(
      'https://wplace.museum/embed?lat=1&amp;lng=2&amp;zoom=3',
    )
    expect(ask(replay)).toBeUndefined()
  })

  it.each([
    ['another site', 'https://example.com/?lat=1&lng=2'],
    ['another page of this one', `${ORIGIN}/start`],
    ['no link at all', 'not a link'],
  ])('answers nothing for %s', (_, link) => {
    expect(ask(link)).toBeUndefined()
  })
})
