import { describe, expect, it } from 'vitest'
import { LAYOUT_DOCUMENT_VERSION, type LayoutDocument } from './layout-document.js'
import {
  addLayout,
  duplicateLayout,
  type LayoutLibrary,
  layoutIndex,
  parseLayoutIndex,
  readLayoutLibrary,
  removeLayout,
  renameLayout,
  switchLayout,
} from './layout-library.js'

const doc = (name: string, stages: LayoutDocument['stages'] = {}): LayoutDocument => ({
  version: LAYOUT_DOCUMENT_VERSION,
  name,
  stages,
})

const painted = doc('Painting', { map: { hidden: ['w-welcome'] } })

/** A library of the given names, ids `a`, `b`, `c`…, showing `active`. */
const library = (names: string[], active = 'a'): LayoutLibrary => ({
  layouts: names.map((name, i) => ({ id: String.fromCharCode(97 + i), document: doc(name) })),
  active,
})

const names = (lib: LayoutLibrary) => lib.layouts.map(({ document }) => document.name)

describe('reading the saved layouts', () => {
  it('adopts the one layout saved before layouts had names, as "My layout" and active', () => {
    // Earlier slices wrote the active pointer and that layout's key, and no index.
    const stored = new Map([['old', doc('My layout', { map: { hidden: ['w-welcome'] } })]])
    const lib = readLayoutLibrary({
      index: null,
      active: 'old',
      read: (id) => stored.get(id) ?? null,
      newId: () => 'fresh',
    })
    expect(lib).toEqual({
      layouts: [{ id: 'old', document: stored.get('old') }],
      active: 'old',
    })
  })

  it('starts with one "My layout" matching the default when nothing is saved', () => {
    const lib = readLayoutLibrary({ index: null, active: null, read: () => null, newId: () => 'n' })
    expect(lib).toEqual({ layouts: [{ id: 'n', document: doc('My layout') }], active: 'n' })
  })

  it('keeps the stored order, skips layouts it can’t read, and shows the first without a valid pointer', () => {
    const stored = new Map([
      ['b', doc('Two')],
      ['a', doc('One')],
    ])
    const index = parseLayoutIndex(
      JSON.parse(JSON.stringify({ version: 1, ids: ['b', 'gone', 'a'] })),
    )
    const lib = readLayoutLibrary({
      index,
      active: 'gone',
      read: (id) => stored.get(id) ?? null,
      newId: () => 'n',
    })
    expect(layoutIndex(lib).ids).toEqual(['b', 'a'])
    expect(lib.active).toBe('b')
  })

  it('refuses an index this version doesn’t read', () => {
    expect(parseLayoutIndex({ version: 2, ids: [] })).toBeNull()
    expect(parseLayoutIndex({ version: 1, ids: [1] })).toBeNull()
  })
})

describe('managing layouts', () => {
  it('adds a new layout matching the default, last and active, under a free name', () => {
    const lib = addLayout(library(['My layout', 'Layout 3']), 'new')
    expect(names(lib)).toEqual(['My layout', 'Layout 3', 'Layout 4'])
    expect(lib.layouts.at(-1)?.document.stages).toEqual({})
    expect(lib.active).toBe('new')
  })

  it('duplicates a layout right after it, with its changes, as the active copy', () => {
    let lib: LayoutLibrary = {
      layouts: [
        { id: 'a', document: painted },
        { id: 'b', document: doc('Other') },
      ],
      active: 'b',
    }
    lib = duplicateLayout(lib, 'a', 'c')
    lib = duplicateLayout(lib, 'a', 'd')
    expect(names(lib)).toEqual(['Painting', 'Painting copy 2', 'Painting copy', 'Other'])
    expect(lib.layouts[1]?.document.stages).toEqual(painted.stages)
    expect(lib.active).toBe('d')
  })

  it('renames a layout, keeping its name when the new one is blank', () => {
    const lib = renameLayout(library(['One', 'Two']), 'b', '  Painting  ')
    expect(names(lib)).toEqual(['One', 'Painting'])
    expect(renameLayout(lib, 'b', '   ')).toEqual(lib)
  })

  it.each([
    {
      why: 'a shown layout gives way to the one after it',
      remove: 'b',
      active: 'b',
      left: ['One', 'Three'],
      shows: 'c',
    },
    {
      why: 'the shown last layout gives way to the one before it',
      remove: 'c',
      active: 'c',
      left: ['One', 'Two'],
      shows: 'b',
    },
    {
      why: 'removing another layout keeps the shown one',
      remove: 'a',
      active: 'c',
      left: ['Two', 'Three'],
      shows: 'c',
    },
  ])('deletes a layout: $why', ({ remove, active, left, shows }) => {
    const lib = removeLayout(library(['One', 'Two', 'Three'], active), remove)
    expect(names(lib)).toEqual(left)
    expect(lib.active).toBe(shows)
  })

  it('never deletes the last layout', () => {
    const only = library(['Only'])
    expect(removeLayout(only, 'a')).toEqual(only)
  })

  it('switches only to a layout it holds', () => {
    const lib = library(['One', 'Two'])
    expect(switchLayout(lib, 'b').active).toBe('b')
    expect(switchLayout(lib, 'gone').active).toBe('a')
  })
})
