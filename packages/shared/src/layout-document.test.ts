import { describe, expect, it } from 'vitest'
import { emptyDocks, type StageLayout } from './layout.js'
import {
  applyLayoutChanges,
  LAYOUT_DOCUMENT_VERSION,
  type LayoutDocument,
  layoutChanges,
  parseLayoutDocument,
} from './layout-document.js'

const defaults: StageLayout = {
  docks: { ...emptyDocks(), tr: [['profile', 'store', 'search']], b: [['paint'], ['countdown']] },
  floating: {},
  hidden: [],
  sizes: { profile: 'l', store: 'm', search: 'm', paint: 'l', countdown: 'm' },
}

/** Through JSON, as storage and an exported file carry it. */
const roundTrip = (document: LayoutDocument): unknown => JSON.parse(JSON.stringify(document))

describe('saved layouts', () => {
  it('store only what differs from the default layout and read back to the same layout', () => {
    const edited: StageLayout = {
      docks: { ...emptyDocks(), tr: [['profile', 'search']], b: [['paint'], ['countdown']] },
      floating: { store: { corner: 'bl', dx: 16, dy: 24 } },
      hidden: [],
      sizes: { ...defaults.sizes, paint: 'm' },
    }
    const changes = layoutChanges(edited, defaults)
    expect(changes).toEqual({
      docks: { tr: [['profile', 'search']] },
      floating: { store: { corner: 'bl', dx: 16, dy: 24 } },
      sizes: { paint: 'm' },
    })
    const document = parseLayoutDocument(
      roundTrip({ version: LAYOUT_DOCUMENT_VERSION, name: 'Mine', stages: { map: changes } }),
    )
    expect(document?.name).toBe('Mine')
    const map = document?.stages.map ?? {}
    expect(applyLayoutChanges(defaults, map, () => true)).toEqual(edited)
  })

  it('skip items that no longer exist and put new ones where their defaults say', () => {
    const saved = parseLayoutDocument(
      roundTrip({
        version: LAYOUT_DOCUMENT_VERSION,
        name: 'Mine',
        stages: {
          map: {
            docks: { tr: [['search', 'gone', 'profile']] },
            floating: { retired: { corner: 'tl', dx: 8, dy: 8 } },
            hidden: ['store', 'retired'],
          },
        },
      }),
    )
    // A release added "alliance" to the top-right row and dropped "gone" and "retired".
    const release: StageLayout = {
      ...defaults,
      docks: { ...defaults.docks, tr: [['profile', 'store', 'search', 'alliance']] },
    }
    const known = new Set(['profile', 'store', 'search', 'alliance', 'paint', 'countdown'])
    const loaded = applyLayoutChanges(release, saved?.stages.map ?? {}, (id) => known.has(id))
    expect(loaded.docks.tr).toEqual([['search', 'profile', 'alliance']])
    expect(loaded.floating).toEqual({})
    expect(loaded.hidden).toEqual(['store'])
  })

  it('refuse what isn’t a layout this version reads', () => {
    expect(parseLayoutDocument({ version: 2, name: 'Later', stages: {} })).toBeNull()
    expect(
      parseLayoutDocument({ version: 1, name: 'Bad', stages: { map: { sizes: { paint: 'xl' } } } }),
    ).toBeNull()
  })
})
