// @vitest-environment happy-dom
import { applyLayoutDocument, parseLayoutDocument, stageOfItem } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYOUT, LAYOUT_ITEMS, layoutItem, PROFILE_DROPDOWN } from './layout-items.js'

it('finds Wplace’s profile menu whatever language Wplace speaks', () => {
  document.body.innerHTML = `
    <div class="dropdown"><div tabindex="0" role="button" data-tooltip="Mostrar perfil">
      <div class="level-fill"></div><div class="avatar"></div>
    </div><div class="dropdown-content"></div></div>
    <div class="dropdown"><button data-tooltip="Mostrar perfil"></button></div>`
  expect(document.querySelectorAll(PROFILE_DROPDOWN)).toHaveLength(1)
  expect(
    document.querySelector(PROFILE_DROPDOWN)?.querySelector('.dropdown-content'),
  ).not.toBeNull()
  document.body.replaceChildren()
})

/** A layout as an earlier slice saved it, read back from storage. */
const load = (stages: unknown) => {
  const saved = parseLayoutDocument({ version: 1, name: 'My layout', stages })
  return applyLayoutDocument(DEFAULT_LAYOUT, saved?.stages ?? {}, (id) => layoutItem.has(id))
}

describe('a layout saved before the target and overflow marker toggles', () => {
  it('shows them where the default layout puts them, and keeps the rail the painter arranged', () => {
    const loaded = load({
      panel: { docks: { rail: [['c-colour', 'c-markers', 'c-painters', 'c-claims']] } },
    })
    expect(loaded.panel.docks.rail).toEqual([
      ['c-colour', 'c-markers', 'c-painters', 'c-claims', 'c-tile-borders', 'c-painted-art'],
    ])
    expect(loaded.map.docks.l).toEqual([['c-target', 'c-overflow']])
  })

  it('keeps what the painter hid beside what the default layout hides', () => {
    const loaded = load({ map: { hidden: ['w-welcome'] } })
    expect(loaded.map.hidden).toEqual(['w-overlays', 'w-welcome'])
  })
})

describe('a layout saved before the tile borders toggle', () => {
  it('adds it to the end of the rail, and leaves the toggles the painter moved to the map there', () => {
    const loaded = load({
      map: { docks: { bl: [['w-settings', 'c-painters']] } },
      panel: {
        docks: { rail: [['c-colour', 'c-markers', 'c-target', 'c-overflow', 'c-claims']] },
      },
    })
    expect(loaded.panel.docks.rail).toEqual([
      [
        'c-colour',
        'c-markers',
        'c-target',
        'c-overflow',
        'c-claims',
        'c-tile-borders',
        'c-painted-art',
      ],
    ])
    // The new archive button follows the controls the painter already put here.
    expect(loaded.map.docks.bl).toEqual([['w-settings', 'c-painters', 'c-archive']])
  })
})

describe('a layout saved before the art outside templates toggle', () => {
  it('adds it to the end of the rail, and leaves the toggles the painter arranged', () => {
    const loaded = load({
      map: { docks: { l: [['c-colour', 'c-markers']] } },
      panel: { docks: { rail: [['c-target', 'c-overflow', 'c-tile-borders']] } },
    })
    expect(loaded.panel.docks.rail).toEqual([
      ['c-target', 'c-overflow', 'c-tile-borders', 'c-painted-art'],
    ])
    expect(loaded.map.docks.l).toEqual([['c-colour', 'c-markers']])
  })
})

describe('a layout saved before the measure, friends and finish calendar toggles', () => {
  it('puts them with the right-hand toggles, and leaves everything the painter arranged where it was', () => {
    const map = { docks: { r: [['c-claims', 'c-tile-borders']] }, hidden: ['c-painters'] }
    const loaded = load({ map, panel: { docks: { rail: [['c-painted-art']] } } })
    expect(loaded.map.docks.r).toEqual([
      ['c-claims', 'c-tile-borders', 'c-measure', 'c-friends', 'c-finish-calendar', 'c-challenges'],
    ])
    expect(loaded.panel.docks.rail).toEqual([['c-painted-art']])
    expect(loaded.map.hidden).toContain('c-painters')
  })
})

describe('a layout saved before the level calculator went in the profile menu', () => {
  it('shows it at the end of the profile menu', () => {
    const loaded = load({ map: { hidden: ['w-overlays'] } })
    expect(loaded.profile.docks.menu).toEqual([['c-level']])
    expect(loaded.map.hidden).not.toContain('c-level')
  })
})

describe('a layout saved before the Christmas event', () => {
  it('leaves the event’s buttons where Wplace draws them, whatever the painter did around Paint', () => {
    const loaded = load({
      map: {
        docks: {
          b: [
            ['w-paint', 'c-measure'],
            ['c-countdown', 'c-friends'],
          ],
        },
      },
    })
    expect(loaded.map.docks.b).toEqual([
      ['w-paint', 'c-measure', 'w-welcome'],
      ['c-countdown', 'c-friends'],
    ])
    const inEvent = LAYOUT_ITEMS.filter((item) => item.within !== undefined)
    expect(inEvent.map(({ id }) => stageOfItem(loaded, id))).toEqual([null, null, null, null, null])
  })
})

describe('the Markers group the default layout starts with', () => {
  const MARKERS = ['c-colour', 'c-markers', 'c-target', 'c-overflow']

  it('goes to a painter who arranged other controls', () => {
    const { docks, groups } = load({ map: { docks: { bl: [['c-archive', 'w-settings']] } } }).map
    expect(docks.l).toEqual([['g-markers']])
    expect(groups).toEqual({ 'g-markers': MARKERS })
  })

  it('leaves the marker toggles loose for a painter who arranged them', () => {
    const { docks, groups } = load({ map: { docks: { l: [[...MARKERS, 'c-friends']] } } }).map
    expect(docks.l).toEqual([[...MARKERS, 'c-friends']])
    expect(groups).toEqual({})
  })
})
