import { isRecord } from './guards.js'
import {
  type Corner,
  DOCKS,
  type DockId,
  emptyDocks,
  type FloatingSpot,
  ITEM_SIZES,
  type ItemSize,
  type StageLayout,
  withoutItem,
} from './layout.js'

/**
 * A saved layout, in the one shape it is stored, synced and exported (`.caelestis-layout.json`).
 * It keeps only what differs from the default layout, stage by stage, so items a release adds
 * arrive where their defaults put them, and items that no longer exist are skipped on load.
 */
export interface LayoutDocument {
  readonly version: typeof LAYOUT_DOCUMENT_VERSION
  readonly name: string
  /** What differs from each stage's default layout, by stage: `map` for Wplace's map. */
  readonly stages: Readonly<Record<string, StageLayoutChanges>>
}

export const LAYOUT_DOCUMENT_VERSION = 1

/** What one stage changes from its default layout. Absent fields match the default. */
export interface StageLayoutChanges {
  /** Every row of each dock that differs from the default's. */
  readonly docks?: Readonly<Partial<Record<DockId, readonly (readonly string[])[]>>>
  readonly floating?: Readonly<Record<string, FloatingSpot>>
  readonly hidden?: readonly string[]
  /** Each item whose size differs from its default. */
  readonly sizes?: Readonly<Record<string, ItemSize>>
}

const sameRows = (a: readonly (readonly string[])[], b: readonly (readonly string[])[]) =>
  a.length === b.length && a.every((row, i) => row.join('\n') === b[i]?.join('\n'))

/** What `layout` changes from `defaults`. */
export const layoutChanges = (layout: StageLayout, defaults: StageLayout): StageLayoutChanges => {
  const docks = Object.fromEntries(
    DOCKS.filter((dock) => !sameRows(layout.docks[dock], defaults.docks[dock])).map((dock) => [
      dock,
      layout.docks[dock].map((row) => [...row]),
    ]),
  )
  const floating =
    JSON.stringify(layout.floating) === JSON.stringify(defaults.floating)
      ? undefined
      : layout.floating
  const hidden =
    [...layout.hidden].sort().join('\n') === [...defaults.hidden].sort().join('\n')
      ? undefined
      : layout.hidden
  const sizes = Object.fromEntries(
    Object.entries(layout.sizes).filter(([id, size]) => defaults.sizes[id] !== size),
  )
  return {
    ...(Object.keys(docks).length > 0 ? { docks } : {}),
    ...(floating === undefined ? {} : { floating: { ...floating } }),
    ...(hidden === undefined ? {} : { hidden: [...hidden] }),
    ...(Object.keys(sizes).length > 0 ? { sizes } : {}),
  }
}

/**
 * `defaults` with `changes` applied. Ids `known` rejects are skipped. Items the changes never
 * mention keep their default spot, at the end of its row in a dock the changes rearranged.
 */
export const applyLayoutChanges = (
  defaults: StageLayout,
  changes: StageLayoutChanges,
  known: (id: string) => boolean,
): StageLayout => {
  const saved = (ids: readonly string[]) => ids.filter(known)
  const mentioned = new Set([
    ...Object.values(changes.docks ?? {}).flat(2),
    ...Object.keys(changes.floating ?? {}),
    ...(changes.hidden ?? []),
  ])
  let base = defaults
  for (const id of mentioned) base = withoutItem(base, id)
  const placed = new Set<string>()
  /** Each id once, in its first saved place. */
  const once = (ids: readonly string[]) =>
    saved(ids).filter((id) => {
      if (placed.has(id)) return false
      placed.add(id)
      return true
    })
  const docks = emptyDocks()
  for (const dock of DOCKS) {
    const rows = changes.docks?.[dock]
    const leftovers = base.docks[dock]
    if (rows === undefined) {
      docks[dock] = leftovers.map((row) => [...row])
      continue
    }
    const kept = rows.map(once)
    const count = Math.max(kept.length, leftovers.length)
    docks[dock] = Array.from({ length: count }, (_, i) => [
      ...(kept[i] ?? []),
      ...(leftovers[i] ?? []),
    ]).filter((row) => row.length > 0)
  }
  const floating: Record<string, FloatingSpot> = { ...base.floating }
  for (const [id, spot] of Object.entries(changes.floating ?? {}))
    if (once([id]).length > 0) floating[id] = spot
  return {
    docks,
    floating,
    hidden: [...base.hidden, ...once(changes.hidden ?? [])],
    sizes: {
      ...defaults.sizes,
      ...Object.fromEntries(Object.entries(changes.sizes ?? {}).filter(([id]) => known(id))),
    },
  }
}

const CORNERS: readonly string[] = ['tl', 'tr', 'bl', 'br'] satisfies readonly Corner[]

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string')

const isDockId = (value: string): value is DockId => DOCKS.some((dock) => dock === value)
const isItemSize = (value: unknown): value is ItemSize => ITEM_SIZES.some((size) => size === value)
const isCorner = (value: unknown): value is Corner =>
  typeof value === 'string' && CORNERS.includes(value)

const isSpot = (value: unknown): value is FloatingSpot =>
  isRecord(value) &&
  isCorner(value.corner) &&
  Number.isFinite(value.dx) &&
  Number.isFinite(value.dy)

const isSpots = (value: unknown): value is Record<string, FloatingSpot> =>
  isRecord(value) && Object.values(value).every(isSpot)

const isSizes = (value: unknown): value is Record<string, ItemSize> =>
  isRecord(value) && Object.values(value).every(isItemSize)

const parseChanges = (value: unknown): StageLayoutChanges | null => {
  if (!isRecord(value)) return null
  const { docks, floating, hidden, sizes } = value
  const parsedDocks: Partial<Record<DockId, string[][]>> = {}
  if (docks !== undefined) {
    if (!isRecord(docks)) return null
    for (const [dock, rows] of Object.entries(docks)) {
      if (!isDockId(dock) || !Array.isArray(rows) || !rows.every(isIds)) return null
      parsedDocks[dock] = rows
    }
  }
  if (floating !== undefined && !isSpots(floating)) return null
  if (hidden !== undefined && !isIds(hidden)) return null
  if (sizes !== undefined && !isSizes(sizes)) return null
  return {
    ...(docks === undefined ? {} : { docks: parsedDocks }),
    ...(floating === undefined ? {} : { floating }),
    ...(hidden === undefined ? {} : { hidden }),
    ...(sizes === undefined ? {} : { sizes }),
  }
}

/** A layout document read from storage or a file, or null when it isn't one this version reads. */
export const parseLayoutDocument = (value: unknown): LayoutDocument | null => {
  if (!isRecord(value) || value.version !== LAYOUT_DOCUMENT_VERSION) return null
  if (typeof value.name !== 'string' || !isRecord(value.stages)) return null
  const stages: Record<string, StageLayoutChanges> = {}
  for (const [stage, changes] of Object.entries(value.stages)) {
    const parsed = parseChanges(changes)
    if (parsed === null) return null
    stages[stage] = parsed
  }
  return { version: LAYOUT_DOCUMENT_VERSION, name: value.name, stages }
}
