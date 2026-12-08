import { isRecord } from './guards.js'
import { LAYOUT_DOCUMENT_VERSION, type LayoutDocument } from './layout-document.js'

/** One saved layout: its id names its storage key, its document holds its name and changes. */
export interface SavedLayout {
  readonly id: string
  readonly document: LayoutDocument
}

/**
 * Every saved layout in the painter's order, never empty, and the one this device shows. The order
 * is stored as the layout index beside one key per layout, so each can sync on its own; the active
 * layout stays on the device.
 */
export interface LayoutLibrary {
  readonly layouts: readonly SavedLayout[]
  readonly active: string
}

/** The stored order of the saved layouts. */
export interface LayoutIndex {
  readonly version: typeof LAYOUT_INDEX_VERSION
  readonly ids: readonly string[]
}

export const LAYOUT_INDEX_VERSION = 1

/** The first layout's name, whether made fresh or adopted from before layouts had names. */
export const FIRST_LAYOUT_NAME = 'My layout'

/** A layout index read from storage, or null when it isn't one this version reads. */
export const parseLayoutIndex = (value: unknown): LayoutIndex | null => {
  if (!isRecord(value) || value.version !== LAYOUT_INDEX_VERSION) return null
  const { ids } = value
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return null
  return { version: LAYOUT_INDEX_VERSION, ids }
}

export const layoutIndex = (library: LayoutLibrary): LayoutIndex => ({
  version: LAYOUT_INDEX_VERSION,
  ids: library.layouts.map(({ id }) => id),
})

/** A layout that matches the default. */
const blank = (name: string): LayoutDocument => ({
  version: LAYOUT_DOCUMENT_VERSION,
  name,
  stages: {},
})

/**
 * The library storage holds. Without an index, as layouts were saved before they had names, the
 * active layout alone makes the library. Ids whose layout can't be read are left out; when none
 * is left, the library is one layout matching the default, with an id from `newId`. The active
 * layout falls back to the first.
 */
export const readLayoutLibrary = (stored: {
  readonly index: LayoutIndex | null
  readonly active: string | null
  readonly read: (id: string) => LayoutDocument | null
  readonly newId: () => string
}): LayoutLibrary => {
  const ids = stored.index?.ids ?? (stored.active === null ? [] : [stored.active])
  const layouts = [...new Set(ids)].flatMap((id) => {
    const document = stored.read(id)
    return document === null ? [] : [{ id, document }]
  })
  const first = layouts[0]
  if (first === undefined) {
    const id = stored.newId()
    return { layouts: [{ id, document: blank(FIRST_LAYOUT_NAME) }], active: id }
  }
  const active = layouts.some(({ id }) => id === stored.active) ? stored.active : null
  return { layouts, active: active ?? first.id }
}

/** The layout this device shows. */
export const activeLayout = (library: LayoutLibrary): SavedLayout => {
  const found = library.layouts.find(({ id }) => id === library.active) ?? library.layouts[0]
  if (found === undefined) throw new Error('A layout library is never empty.')
  return found
}

/** The first of `names` no layout has yet. */
const unusedName = (library: LayoutLibrary, names: (n: number) => string): string => {
  const taken = new Set(library.layouts.map(({ document }) => document.name))
  let n = 1
  while (taken.has(names(n))) n += 1
  return names(n)
}

/** The library showing layout `id`; an id it doesn't hold changes nothing. */
export const switchLayout = (library: LayoutLibrary, id: string): LayoutLibrary =>
  library.layouts.some((layout) => layout.id === id) ? { ...library, active: id } : library

/** A new layout matching the default, last and active, named "Layout" and the next free number. */
export const addLayout = (library: LayoutLibrary, id: string): LayoutLibrary => {
  const name = unusedName(library, (n) => `Layout ${library.layouts.length + n}`)
  return { layouts: [...library.layouts, { id, document: blank(name) }], active: id }
}

/** A copy of layout `id`, right after it and active, named after it with "copy". */
export const duplicateLayout = (
  library: LayoutLibrary,
  id: string,
  copyId: string,
): LayoutLibrary => {
  const at = library.layouts.findIndex((layout) => layout.id === id)
  const original = library.layouts[at]
  if (original === undefined) return library
  const base = `${original.document.name} copy`
  const name = unusedName(library, (n) => (n === 1 ? base : `${base} ${n}`))
  const copy = { id: copyId, document: { ...original.document, name } }
  return {
    layouts: [...library.layouts.slice(0, at + 1), copy, ...library.layouts.slice(at + 1)],
    active: copyId,
  }
}

const updated = (
  library: LayoutLibrary,
  id: string,
  update: (document: LayoutDocument) => LayoutDocument,
): LayoutLibrary => ({
  ...library,
  layouts: library.layouts.map((layout) =>
    layout.id === id ? { id, document: update(layout.document) } : layout,
  ),
})

/** Layout `id` named `name`, trimmed. A blank name keeps the one it has. */
export const renameLayout = (library: LayoutLibrary, id: string, name: string): LayoutLibrary => {
  const trimmed = name.trim()
  return trimmed === ''
    ? library
    : updated(library, id, (document) => ({ ...document, name: trimmed }))
}

/** Layout `id` holding `stages`, what each stage changes from the default. */
export const setLayoutStages = (
  library: LayoutLibrary,
  id: string,
  stages: LayoutDocument['stages'],
): LayoutLibrary => updated(library, id, (document) => ({ ...document, stages }))

/**
 * The library without layout `id`, unless it's the only one, which stays. Removing the active
 * layout shows the one after it, or the one before when it was last.
 */
export const removeLayout = (library: LayoutLibrary, id: string): LayoutLibrary => {
  const at = library.layouts.findIndex((layout) => layout.id === id)
  if (at === -1 || library.layouts.length === 1) return library
  const layouts = library.layouts.filter((layout) => layout.id !== id)
  const next = layouts[Math.min(at, layouts.length - 1)]
  return {
    layouts,
    active: library.active === id && next !== undefined ? next.id : library.active,
  }
}
