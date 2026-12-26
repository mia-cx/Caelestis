import { describe, expect, it } from 'vitest'
import {
  emptyDocks,
  type Layout,
  moveItem,
  type Stage,
  type StageDockId,
  type StageLayout,
  ungroup,
} from './layout.js'
import {
  applyLayoutDocument,
  LAYOUT_DOCUMENT_VERSION,
  type LayoutDocument,
  layoutChanges,
  parseLayoutDocument,
} from './layout-document.js'

const map: StageLayout = {
  docks: { ...emptyDocks(), tr: [['profile', 'store', 'search']], b: [['paint'], ['countdown']] },
  floating: {},
  hidden: [],
  sizes: { profile: 'l', store: 'm', search: 'm', paint: 'l', countdown: 'm' },
  groups: {},
}

const panel: StageLayout = {
  docks: { ...emptyDocks(), rail: [['colour', 'markers', 'painters']] },
  floating: {},
  hidden: [],
  sizes: { colour: 'm', markers: 'm', painters: 'm' },
  groups: {},
}

const defaults: Layout<'map' | 'panel'> = { map, panel }

const stage: Stage = {
  width: 1000,
  height: 600,
  edge: 8,
  gap: 8,
  measure: () => ({ w: 40, h: 40 }),
}

/** Through JSON, as storage and an exported file carry it. */
const roundTrip = (document: LayoutDocument): unknown => JSON.parse(JSON.stringify(document))

/** Every stage's changes, saved as a document and read back. */
const saveAndLoad = (layout: Layout<'map' | 'panel'>, known = (_id: string) => true) => {
  const saved = parseLayoutDocument(
    roundTrip({
      version: LAYOUT_DOCUMENT_VERSION,
      name: 'Mine',
      stages: { map: layoutChanges(layout.map, map), panel: layoutChanges(layout.panel, panel) },
    }),
  )
  return applyLayoutDocument(defaults, saved?.stages ?? {}, known)
}

/** Every stage an item shows on, docked, floating or hidden. */
const homes = (layout: Layout<'map' | 'panel'>, id: string) =>
  (['map', 'panel'] as const).filter((name) => {
    const { docks, floating, hidden } = layout[name]
    return Object.values(docks).flat(2).includes(id) || id in floating || hidden.includes(id)
  })

describe('saved layouts', () => {
  it('store only what differs from the default layout and read back to the same layout', () => {
    const edited: Layout<'map' | 'panel'> = {
      map: {
        docks: { ...emptyDocks(), tr: [['profile', 'search']], b: [['paint'], ['countdown']] },
        floating: { store: { corner: 'bl', dx: 16, dy: 24 } },
        hidden: [],
        sizes: { ...map.sizes, paint: 'm' },
        groups: {},
      },
      panel,
    }
    expect(layoutChanges(edited.map, map)).toEqual({
      docks: { tr: [['profile', 'search']] },
      floating: { store: { corner: 'bl', dx: 16, dy: 24 } },
      sizes: { paint: 'm' },
    })
    expect(layoutChanges(edited.panel, panel)).toEqual({})
    expect(saveAndLoad(edited)).toEqual(edited)
  })

  it('round-trip items moved between stages, each in its one new home', () => {
    let edited = moveItem(
      defaults,
      'colour',
      'map',
      { kind: 'dock', dock: 'tr', row: 0, index: 1 },
      stage,
    )
    edited = moveItem(
      edited,
      'search',
      'panel',
      { kind: 'dock', dock: 'rail', row: 0, index: 0 },
      stage,
    )
    edited = moveItem(edited, 'markers', 'panel', { kind: 'hidden' }, stage)
    expect(edited.map.docks.tr).toEqual([['profile', 'colour', 'store']])
    expect(edited.panel.docks.rail).toEqual([['search', 'painters']])
    expect(edited.panel.hidden).toEqual(['markers'])
    // Sizes travel with the item: the search button keeps its size in the panel's rail.
    expect(edited.panel.sizes.search).toBe('m')
    const loaded = saveAndLoad(edited)
    expect(loaded).toEqual(edited)
    for (const id of ['colour', 'search', 'markers']) expect(homes(loaded, id)).toHaveLength(1)
  })

  it('load a layout saved before the panel was a stage', () => {
    // Slice 1 saved the map stage alone.
    const saved = parseLayoutDocument(
      roundTrip({
        version: LAYOUT_DOCUMENT_VERSION,
        name: 'Mine',
        stages: { map: { docks: { tr: [['search', 'profile', 'store']] }, hidden: ['countdown'] } },
      }),
    )
    const loaded = applyLayoutDocument(defaults, saved?.stages ?? {}, () => true)
    expect(loaded.map.docks.tr).toEqual([['search', 'profile', 'store']])
    expect(loaded.map.hidden).toEqual(['countdown'])
    expect(loaded.panel).toEqual(panel)
  })

  describe('with a menu stage, whose docks start empty', () => {
    const profile: StageLayout = {
      docks: emptyDocks(),
      floating: {},
      hidden: [],
      sizes: {},
      groups: {},
    }
    const menuDefaults: Layout<'map' | 'panel' | 'profile'> = {
      map: { ...map, hidden: ['level'], sizes: { ...map.sizes, level: 'm' } },
      panel,
      profile,
    }
    const load = (stages: LayoutDocument['stages']) =>
      applyLayoutDocument(
        menuDefaults,
        parseLayoutDocument(roundTrip({ version: LAYOUT_DOCUMENT_VERSION, name: 'Mine', stages }))
          ?.stages ?? {},
        () => true,
      )

    const toMenu = (layout: typeof menuDefaults, id: string, dock: StageDockId) =>
      moveItem(layout, id, 'profile', { kind: 'dock', dock, row: 0, index: 0 }, stage)
    const changesOf = (layout: typeof menuDefaults) => ({
      map: layoutChanges(layout.map, menuDefaults.map),
      panel: layoutChanges(layout.panel, panel),
      profile: layoutChanges(layout.profile, profile),
    })

    it('round-trips items at spots inside the menu and moves them back out to the map', () => {
      const inMenu = toMenu(toMenu(menuDefaults, 'level', 'menu-heading'), 'colour', 'menu-logout')
      const stages = changesOf(inMenu)
      expect(stages.profile).toEqual({
        docks: { 'menu-heading': [['level']], 'menu-logout': [['colour']] },
        sizes: { level: 'm', colour: 'm' },
      })
      const loaded = load(stages)
      expect(loaded).toEqual(inMenu)
      expect(loaded.map.hidden).toEqual([])
      expect(loaded.panel.docks.rail).toEqual([['markers', 'painters']])

      const moved = toMenu(loaded, 'level', 'menu-top')
      expect(load(changesOf(moved)).profile.docks).toMatchObject({
        'menu-top': [['level']],
        'menu-heading': [],
      })

      const back = moveItem(
        moved,
        'level',
        'map',
        { kind: 'dock', dock: 'bl', row: 0, index: 0 },
        stage,
      )
      expect(back.profile.docks['menu-top']).toEqual([])
      expect(back.map.docks.bl).toEqual([['level']])
    })

    it('loads a layout saved with an item at the end of the menu there', () => {
      const loaded = load({ map: { hidden: [] }, profile: { docks: { menu: [['level']] } } })
      expect(loaded.profile.docks.menu).toEqual([['level']])
      expect(loaded.map.hidden).toEqual([])
    })

    it('loads items of a menu dock it no longer knows at the end of the menu', () => {
      const docks = { menu: [['level']], 'menu-button-3': [['colour']] }
      const loaded = load({ map: { hidden: [] }, profile: { docks } })
      expect(loaded.profile.docks.menu).toEqual([['level', 'colour']])
      expect(loaded.map.hidden).toEqual([])
    })

    it('loads a layout saved before the menu stage with the menu empty', () => {
      const loaded = load({ map: { hidden: ['level', 'store'] } })
      expect(loaded.profile).toEqual(profile)
      expect(loaded.map.hidden).toEqual(['level', 'store'])
    })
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
          panel: { docks: { rail: [['painters', 'gone']] } },
        },
      }),
    )
    // A release added "alliance" to the top-right row and dropped "gone" and "retired".
    const release: Layout<'map' | 'panel'> = {
      map: { ...map, docks: { ...map.docks, tr: [['profile', 'store', 'search', 'alliance']] } },
      panel,
    }
    const known = new Set(['profile', 'store', 'search', 'alliance', 'paint', 'countdown'])
    for (const id of ['colour', 'markers', 'painters']) known.add(id)
    const loaded = applyLayoutDocument(release, saved?.stages ?? {}, (id) => known.has(id))
    expect(loaded.map.docks.tr).toEqual([['search', 'profile', 'alliance']])
    expect(loaded.map.floating).toEqual({})
    expect(loaded.map.hidden).toEqual(['store'])
    expect(loaded.panel.docks.rail).toEqual([['painters', 'colour', 'markers']])
  })

  it('keep an item saved on two stages in its first saved place only', () => {
    const loaded = applyLayoutDocument(
      defaults,
      { map: { docks: { tr: [['profile', 'colour']] } }, panel: { docks: { rail: [['colour']] } } },
      () => true,
    )
    expect(homes(loaded, 'colour')).toEqual(['map'])
  })

  it('refuse what isn’t a layout this version reads', () => {
    expect(parseLayoutDocument({ version: 2, name: 'Later', stages: {} })).toBeNull()
    expect(
      parseLayoutDocument({ version: 1, name: 'Bad', stages: { map: { sizes: { paint: 'xl' } } } }),
    ).toBeNull()
  })

  describe('with groups', () => {
    const spot = { corner: 'tl', dx: 100, dy: 80 } as const
    const grouped: Layout<'map' | 'panel'> = {
      map: {
        docks: { ...emptyDocks(), tr: [['g-1', 'search']], b: [['paint']] },
        floating: { 'g-2': spot },
        hidden: ['g-3'],
        sizes: { search: 'm', paint: 'l', 'g-1': 'l' },
        groups: { 'g-1': ['store', 'profile'], 'g-2': ['countdown', 'colour'], 'g-3': ['a', 'b'] },
      },
      panel: {
        ...panel,
        docks: { ...emptyDocks(), rail: [['markers', 'painters']] },
        sizes: { markers: 'm', painters: 'm' },
      },
    }

    it('store each group’s controls where the group is, so a version without groups shows them', () => {
      // That version keeps ids it knows and skips the rest, so each grouped control needs its own
      // place in the fields it reads: beside each other in a row or the hidden items, and one below
      // the other from a floating group's spot.
      expect(layoutChanges(grouped.map, map)).toEqual({
        docks: { tr: [['g-1:store,profile', 'store', 'profile', 'search']], b: [['paint']] },
        floating: {
          'g-2:countdown,colour': spot,
          countdown: { ...spot, dy: 128 },
          colour: { ...spot, dy: 176 },
        },
        hidden: ['g-3:a,b', 'a', 'b'],
        sizes: { 'g-1': 'l' },
      })
    })

    it('read back to the same groups', () => {
      expect(saveAndLoad(grouped)).toEqual(grouped)
    })

    it('leave the control that’s left where its group was when the others no longer exist', () => {
      const loaded = saveAndLoad(grouped, (id) => id !== 'store' && id !== 'a' && id !== 'b')
      expect(loaded.map.docks.tr).toEqual([['profile', 'search']])
      expect(loaded.map.sizes.profile).toBe('l')
      expect(loaded.map.hidden).toEqual([])
      expect(Object.keys(loaded.map.groups)).toEqual(['g-2'])
    })
  })

  describe('with a group in the default layout', () => {
    const standard: Layout<'map' | 'panel'> = {
      map: {
        ...map,
        docks: { ...map.docks, l: [['g-tools']] },
        sizes: { ...map.sizes, 'g-tools': 'm' },
        groups: { 'g-tools': ['pen', 'ruler', 'eraser'] },
      },
      panel,
    }
    const load = (stages: LayoutDocument['stages']) =>
      applyLayoutDocument(standard, stages, () => true)
    const held = { groups: { 'g-tools': ['pen', 'ruler', 'eraser'] }, l: [['g-tools']] }

    it.each([
      ['nothing on that dock changed', { map: { docks: { tr: [['search']] } } }, held],
      [
        'its controls reordered',
        { map: { docks: { l: [['ruler', 'pen', 'eraser']] } } },
        { groups: {}, l: [['ruler', 'pen', 'eraser']] },
      ],
      [
        'one of them moved elsewhere',
        { map: {}, panel: { docks: { rail: [['pen']] } } },
        { groups: {}, l: [['ruler', 'eraser']] },
      ],
      [
        'one of them resized',
        { map: { sizes: { pen: 'l' } } },
        { groups: {}, l: [['pen', 'ruler', 'eraser']] },
      ],
      ['the group resized', { map: { sizes: { 'g-tools': 'l' } } }, held],
      [
        'the group moved before a release added a control to it',
        { map: { docks: { l: [], bl: [['g-tools:ruler,pen', 'ruler', 'pen']] } } },
        { groups: { 'g-tools': ['ruler', 'pen', 'eraser'] }, l: [] },
      ],
    ] satisfies [string, LayoutDocument['stages'], unknown][])(
      'loads with %s',
      (_, stages, expected) => {
        const { groups, docks } = load(stages).map
        expect({ groups, l: docks.l }).toEqual(expected)
      },
    )

    it('stores undoing it, so it stays undone', () => {
      const undone = { ...standard, map: ungroup(standard.map, 'g-tools') }
      const saved = layoutChanges(undone.map, standard.map)
      expect(saved.docks).toEqual({ l: [['pen', 'ruler', 'eraser']] })
      expect(load({ map: saved }).map.groups).toEqual({})
    })
  })
})
