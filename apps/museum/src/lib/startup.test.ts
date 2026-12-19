import { describe, expect, it } from 'vitest'
import { embedSpan } from './embed.ts'
import { parsePermalink } from './permalink.ts'
import { showsHistory } from './startup.ts'

/** When the live archive starts, as its manifest says. */
const LIVE = Date.UTC(2026, 11, 10, 23, 29)
const link = (text: string) => parsePermalink(new URLSearchParams(text))

describe('links that require other archives', () => {
  // The app opens at a link's `t`, which starts its span if it has one (routes/+page.svelte).
  it.each([
    ['a moment before the live archive', 't=2026-12-01T12:00Z', true],
    ['a span starting before it', 't=2026-12-08T12:00Z&span=3d', true],
    ['a moment after it starts', 't=2026-12-11T12:00Z', false],
    ['no moment: the newest', 'lat=1&lng=2', false],
  ])('checks whether %s overrides a saved opt-out', (_, text, shown) => {
    expect(showsHistory(link(text).t, LIVE)).toBe(shown)
  })

  // An embed plays from the start of the span it loops (routes/embed/+page.svelte).
  it.each([
    ['a span starting before the live archive', 't=2026-12-08T12:00Z&end=2026-12-12T12:00Z', true],
    ['a moment whose day reaches back before it', 't=2026-12-11T12:00Z', true],
    ['a span inside it', 't=2026-12-12T12:00Z&span=1d', false],
    ['no moment: the last day published', 'lat=1&lng=2', false],
  ])('shows in an embed for %s', (_, text, shown) => {
    expect(showsHistory(embedSpan(link(text))?.start, LIVE)).toBe(shown)
  })

  it("stays off while the live archive's start is unknown", () => {
    expect(showsHistory(Date.UTC(2020, 0, 1), undefined)).toBe(false)
  })
})
