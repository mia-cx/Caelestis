import { describe, expect, it } from 'vitest'
import { oembed } from './embed.ts'
import { parsePermalink } from './permalink.ts'

const ORIGIN = 'https://archive.caelest.is'
const ask = (link: string, extra = '') =>
  oembed(new URL(`${ORIGIN}/oembed?url=${encodeURIComponent(link)}${extra}`))

describe('oEmbed', () => {
  it('answers an app link with an iframe looping the day up to its moment', () => {
    const answer = ask(`${ORIGIN}/?lat=48.8566&lng=2.3522&zoom=13&t=2026-12-10T14:30Z`)
    expect(answer).toMatchObject({ version: '1.0', type: 'rich', width: 640, height: 360 })
    expect(answer?.html).toBe(
      `<iframe src="${ORIGIN}/embed?lat=48.8566&amp;lng=2.3522&amp;zoom=13&amp;start=2026-12-09T14:30Z&amp;span=1d" width="640" height="360" title="Wplace timelapse" loading="lazy" allow="fullscreen" style="border: 0"></iframe>`,
    )
  })

  it("keeps an app link's view, span and pace", () => {
    const link = '?lat=1&lng=2&zoom=3&start=2026-12-10T12:00Z&end=2026-12-13T12:00Z&duration=10s'
    const html = ask(`${ORIGIN}/${link}`)?.html ?? ''
    const src = /src="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&') ?? ''
    const { place, span } = parsePermalink(new URLSearchParams(link))
    expect(parsePermalink(new URL(src).searchParams)).toMatchObject({ place, span })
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
