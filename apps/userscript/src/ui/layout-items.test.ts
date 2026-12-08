import { applyLayoutDocument, parseLayoutDocument } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYOUT, layoutItem } from './layout-items.js'

/** A layout as the slices before target and overflow markers saved it, read back from storage. */
const load = (stages: unknown) => {
  const saved = parseLayoutDocument({ version: 1, name: 'My layout', stages })
  return applyLayoutDocument(DEFAULT_LAYOUT, saved?.stages ?? {}, (id) => layoutItem.has(id))
}

describe('a layout saved before the target and overflow marker toggles', () => {
  it('shows them on the rail after mismatch markers when the rail kept its order', () => {
    const loaded = load({ map: { hidden: ['w-welcome'] } })
    expect(loaded.panel.docks.rail).toEqual([
      ['c-colour', 'c-markers', 'c-target', 'c-overflow', 'c-painters', 'c-claims'],
    ])
    // Widgets added since start hidden beside what the painter hid.
    expect(loaded.map.hidden).toEqual(['c-level', 'w-welcome'])
  })

  it('adds them at the end of a rail the painter rearranged, and keeps the rest where it was', () => {
    const loaded = load({
      map: { docks: { tr: [['w-profile', 'c-colour', 'w-store']] } },
      panel: { docks: { rail: [['c-claims', 'c-painters', 'c-markers']] } },
    })
    expect(loaded.panel.docks.rail).toEqual([
      ['c-claims', 'c-painters', 'c-markers', 'c-target', 'c-overflow'],
    ])
    expect(loaded.map.docks.tr?.[0]?.slice(0, 3)).toEqual(['w-profile', 'c-colour', 'w-store'])
  })
})
