import { isRecord } from './guards.js'
import {
  type Corner,
  emptyDocks,
  type FloatingSpot,
  ITEM_SIZES,
  type ItemSize,
  isGroup,
  type Layout,
  replaceItem,
  STAGE_DOCKS,
  type StageDockId,
  type StageLayout,
  ungroup,
  withoutItem,
} from './layout.js'

/**
 * A saved layout, in the one shape it is stored, synced and exported (`.caelestis-layout.json`).
 * It keeps only what differs from the default layout, stage by stage, so items a release adds
 * arrive where their defaults put them, and items that no longer exist are skipped on load.
 *
 * A group is stored as an id that names its controls, `g-1:c-measure,c-claims`, followed by those
 * controls, wherever the group sits. A version from before groups skips the id, as it skips any it
 * doesn't know, and shows the controls side by side there. It keeps the ids of a layout it doesn't
 * rearrange, so saving another layout there loses no group.
 */
export interface LayoutDocument {
  readonly version: typeof LAYOUT_DOCUMENT_VERSION
  readonly name: string
  /**
   * What differs from each stage's default layout, by stage: `map` for Wplace's map, `panel` for
   * the Caelestis panel. A stage with nothing saved matches its default.
   */
  readonly stages: Readonly<Record<string, StageLayoutChanges>>
}

export const LAYOUT_DOCUMENT_VERSION = 1

/** What one stage changes from its default layout. Absent fields match the default. */
export interface StageLayoutChanges {
  /** Every row of each dock that differs from the default's. */
  readonly docks?: Readonly<Partial<Record<StageDockId, readonly (readonly string[])[]>>>
  readonly floating?: Readonly<Record<string, FloatingSpot>>
  readonly hidden?: readonly string[]
  /** Each item whose size differs from its default. */
  readonly sizes?: Readonly<Record<string, ItemSize>>
}

const sameRows = (a: readonly (readonly string[])[], b: readonly (readonly string[])[]) =>
  a.length === b.length && a.every((row, i) => row.join('\n') === b[i]?.join('\n'))

/** Between a stored group's id and its controls, and between those. */
const GROUP_IS = ':'
const GROUP_AND = ','

/** The item a stored id names, without a group's list of controls. */
const itemOf = (stored: string): string => stored.split(GROUP_IS)[0] ?? stored

/** `layout` as it's stored, with each group's controls beside it. */
const spelledOut = (layout: StageLayout): StageLayout =>
  Object.entries(layout.groups).reduce<StageLayout>(
    (next, [group, members]) =>
      replaceItem(next, group, [`${group}${GROUP_IS}${members.join(GROUP_AND)}`, ...members]),
    layout,
  )

/** What `arranged` changes from `standard`. */
export const layoutChanges = (arranged: StageLayout, standard: StageLayout): StageLayoutChanges => {
  const layout = spelledOut(arranged)
  const defaults = spelledOut(standard)
  const docks = Object.fromEntries(
    STAGE_DOCKS.filter((dock) => !sameRows(layout.docks[dock], defaults.docks[dock])).map(
      (dock) => [dock, layout.docks[dock].map((row) => [...row])],
    ),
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

/** The items `changes` places: docked, floating or hidden. */
const placedBy = (changes: StageLayoutChanges): string[] => [
  ...Object.values(changes.docks ?? {}).flat(2),
  ...Object.keys(changes.floating ?? {}),
  ...(changes.hidden ?? []),
]

/** The groups `stored` ids name, each control in the first that has it. */
const groupsIn = (stored: readonly string[], known: (id: string) => boolean) => {
  const groups = new Map<string, string[]>()
  const grouped = new Set<string>()
  for (const each of stored) {
    const [group = '', members] = each.split(GROUP_IS)
    if (!isGroup(group) || members === undefined || groups.has(group)) continue
    const ids = members.split(GROUP_AND).filter((id) => known(id) && !grouped.has(id))
    for (const id of ids) grouped.add(id)
    groups.set(group, ids)
  }
  return { groups, grouped }
}

/**
 * Every stage of `defaults` with its saved changes applied. Ids `known` rejects are skipped. An
 * item the changes place anywhere leaves its default spot on every stage, and keeps only its first
 * saved place, so it has one home. Items the changes never mention keep their default spot, at the
 * end of its row in a dock the changes rearranged, or of its group.
 *
 * A default group the changes don't hold stands only while they place and size none of its
 * controls. Otherwise the painter arranged those one by one, and they all stay out of a group.
 */
export const applyLayoutDocument = <S extends string>(
  defaults: Layout<S>,
  stages: LayoutDocument['stages'],
  known: (id: string) => boolean,
): Layout<S> => {
  const stored = Object.values(stages).flatMap(placedBy)
  const { groups, grouped } = groupsIn(stored, known)
  const moved = new Set([...stored.map(itemOf), ...grouped])
  const placed = new Set<string>()
  const next: Record<S, StageLayout> = { ...defaults }
  for (const stage in next)
    for (const [group, members] of Object.entries(next[stage].groups)) {
      const sized = stages[stage]?.sizes ?? {}
      const saved = groups.get(group)
      if (saved !== undefined) {
        saved.push(...members.filter((id) => !moved.has(id)))
        next[stage] = withoutItem(next[stage], group)
      } else if (members.some((id) => moved.has(id) || id in sized))
        next[stage] = ungroup(next[stage], group)
    }
  for (const stage in next) {
    let base = next[stage]
    for (const id of moved) base = withoutItem(base, id)
    next[stage] = applyChanges(base, stages[stage] ?? {}, { known, placed, groups, grouped })
  }
  return next
}

/**
 * `base` with `changes` applied, skipping ids `known` rejects, ids already `placed`, and controls
 * already in one of the saved `groups`.
 */
const applyChanges = (
  base: StageLayout,
  changes: StageLayoutChanges,
  {
    known,
    placed,
    groups,
    grouped,
  }: {
    readonly known: (id: string) => boolean
    readonly placed: Set<string>
    readonly groups: ReadonlyMap<string, readonly string[]>
    readonly grouped: ReadonlySet<string>
  },
): StageLayout => {
  const held: Record<string, readonly string[]> = { ...base.groups }
  /** Each item once, in its first saved place. */
  const once = (ids: readonly string[]) =>
    ids.map(itemOf).filter((id) => {
      const members = groups.get(id)
      if ((members === undefined && !known(id)) || grouped.has(id) || placed.has(id)) return false
      placed.add(id)
      if (members !== undefined) held[id] = members
      return true
    })
  const docks = emptyDocks()
  for (const dock of STAGE_DOCKS) {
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
  for (const [stored, spot] of Object.entries(changes.floating ?? {}))
    for (const id of once([stored])) floating[id] = spot
  const hidden = [...base.hidden, ...once(changes.hidden ?? [])]
  const sizes = Object.fromEntries(
    Object.entries({ ...base.sizes, ...changes.sizes }).filter(
      ([id]) => (known(id) || id in held) && !grouped.has(id),
    ),
  )
  // A group whose controls no longer exist, but for one, is that control.
  return Object.entries(held)
    .filter(([, members]) => members.length < 2)
    .reduce<StageLayout>((layout, [group]) => ungroup(layout, group), {
      docks,
      floating,
      hidden,
      sizes,
      groups: held,
    })
}

const CORNERS: readonly string[] = ['tl', 'tr', 'bl', 'br'] satisfies readonly Corner[]

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string')

const isDockId = (value: string): value is StageDockId => STAGE_DOCKS.some((dock) => dock === value)
const MENU_DOCK_PREFIX = 'menu-'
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
  const parsedDocks: Partial<Record<StageDockId, string[][]>> = {}
  if (docks !== undefined) {
    if (!isRecord(docks)) return null
    const fallen: string[] = []
    for (const [dock, rows] of Object.entries(docks)) {
      if (!Array.isArray(rows) || !rows.every(isIds)) return null
      if (isDockId(dock)) parsedDocks[dock] = rows
      // A menu dock this version doesn't draw keeps its items at the menu's end.
      else if (dock.startsWith(MENU_DOCK_PREFIX)) fallen.push(...rows.flat())
      else return null
    }
    if (fallen.length > 0) parsedDocks.menu = [[...(parsedDocks.menu?.flat() ?? []), ...fallen]]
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
