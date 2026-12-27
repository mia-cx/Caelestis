/**
 * Edit layout's model for one stage: where each control and widget sits, the dock geometry that
 * turns that into rects on screen, and where a drop lands. Pure: the caller measures the page and
 * passes sizes in, so the same rules run in tests and on Wplace. Words follow CONTEXT.md: layout,
 * stage, dock, row, floating, overflow menu, group, size, hidden.
 */

import type { Point } from './region-shape.js'

export type ItemSize = 's' | 'm' | 'l'
export const ITEM_SIZES: readonly ItemSize[] = ['s', 'm', 'l']
/** Wplace's own button sizes: its zoom buttons, its rail buttons and its profile button. */
export const ITEM_SIZE_PX: Readonly<Record<ItemSize, number>> = { s: 32, m: 40, l: 56 }

/** A screen stage's docks: its four corners and four edge centres. */
export type DockId = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l'
export type Corner = 'tl' | 'tr' | 'bl' | 'br'
export const DOCKS: readonly DockId[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l']

/**
 * A menu stage's docks, top to bottom: one before each part or row of the menu, named for it, and
 * `menu` at its end, which also takes the items of a dock whose part isn't drawn.
 */
export const MENU_DOCKS = [
  'menu-top',
  'menu-badges',
  'menu-heading',
  'menu-install',
  'menu-support',
  'menu-patch-notes',
  'menu-purchases',
  'menu-refund',
  'menu-logout',
  'menu',
] as const
export type MenuDockId = (typeof MENU_DOCKS)[number]

/**
 * Any stage's docks: a screen stage's eight, the panel stage's one, its button rail, or a menu
 * stage's. The page draws the rail and the menu's docks itself, so they have no geometry here.
 */
export type StageDockId = DockId | 'rail' | MenuDockId
export const STAGE_DOCKS: readonly StageDockId[] = [...DOCKS, 'rail', ...MENU_DOCKS]

export const isMenuDock = (dock: StageDockId): dock is MenuDockId =>
  MENU_DOCKS.some((each) => each === dock)

/** Movement past this, in pixels, turns a press into a drag or a swipe. */
const DRAG_THRESHOLD = 4

/**
 * What a press that moved from `from` to `to` has become: still a press within the drag threshold,
 * then a swipe when it went mostly up or down, or a drag any other way. A swipe scrolls a scrolling
 * rail under a finger, where a drag would carry the item under it.
 */
export const pressMotion = (from: Point, to: Point): 'press' | 'swipe' | 'drag' => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return 'press'
  return Math.abs(dy) > Math.abs(dx) ? 'swipe' : 'drag'
}

/** A floating item's distance from its nearest stage corner, so it keeps that corner on resize. */
export interface FloatingSpot {
  readonly corner: Corner
  readonly dx: number
  readonly dy: number
}

/** One stage's arrangement. Every id is an item the stage knows; each sits in exactly one place. */
export interface StageLayout {
  /** Each dock's rows, outermost first, each row's items in flow order from the dock's anchor. */
  readonly docks: Readonly<Record<StageDockId, readonly (readonly string[])[]>>
  readonly floating: Readonly<Record<string, FloatingSpot>>
  readonly hidden: readonly string[]
  /** A grouped control has none: it's drawn at its group's. */
  readonly sizes: Readonly<Record<string, ItemSize>>
  /**
   * Each group's controls in order, two or more, by the group's id. The id sits in a dock, floats or
   * hides as any item's does; its controls sit in the group alone.
   */
  readonly groups: Readonly<Record<string, readonly string[]>>
}

export interface LayoutRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface Extent {
  readonly w: number
  readonly h: number
}

/** The stage as the page reports it: its size, its spacing and its items' sizes. */
export interface Stage {
  readonly width: number
  readonly height: number
  /** Space from the screen edge to a dock's first item. */
  readonly edge: number
  /** Space between items, and the step floating items snap to: Wplace's current UI gap. */
  readonly gap: number
  /** An item's size on screen at its size in `layout`; null when it isn't on the page right now. */
  readonly measure: (id: string, layout: StageLayout) => Extent | null
  /**
   * Where each item's owner puts it, as a layout and as drawn now. Items still at their owner's
   * spot keep that placement (see `untouchedItems`); without these, every item is placed here.
   */
  readonly owners?: {
    readonly defaults: StageLayout
    /** Where the owner draws an item now, or null when that can't be read. */
    readonly drawn: (id: string) => LayoutRect | null
  }
  /**
   * The strip across the bottom of the stage that controls outside the layout cover, as distances
   * from the bottom edge. The bottom dock's rows stack past it instead of under those controls,
   * unless that would push one off the top of the stage.
   */
  readonly taken?: { readonly near: number; readonly far: number } | null
  /**
   * Whether an item must stay on screen. It never goes to an overflow menu: its neighbours do, and
   * then it's drawn at the largest smaller size that fits its dock. Without this, none must.
   */
  readonly stays?: (id: string) => boolean
  /** Whether an item can go in a group, or is one. Without this, none can. */
  readonly groups?: (id: string) => boolean
  /**
   * The items drawn smaller than their chosen size now, as the last geometry gave them. One grows
   * back only with a gap to spare, so a width that changes every second doesn't flip its size.
   */
  readonly shrunk?: StageGeometry['shrunk']
}

export type DropTarget =
  | {
      readonly kind: 'dock'
      readonly dock: StageDockId
      readonly row: number
      readonly index: number
    }
  | { readonly kind: 'float'; readonly x: number; readonly y: number }
  | { readonly kind: 'hidden' }
  /**
   * In a group: the group `with`, before its control at `index` or at its end, or a new group in
   * the place of the control `with`.
   */
  | { readonly kind: 'group'; readonly with: string; readonly index?: number }
  /** Back where its owner draws it, for an item the default layout leaves there: no place at all. */
  | { readonly kind: 'owner' }

/** The size of a dock's overflow button: a medium button. */
export const OVERFLOW_BUTTON = ITEM_SIZE_PX.m

/** How each dock flows: along x or y, from its start, end or centre, with rows stacking inward. */
const FLOW: Readonly<
  Record<DockId, { axis: 'x' | 'y'; from: 'start' | 'end' | 'centre'; inward: 1 | -1 }>
> = {
  tl: { axis: 'y', from: 'start', inward: 1 },
  t: { axis: 'x', from: 'centre', inward: 1 },
  tr: { axis: 'y', from: 'start', inward: -1 },
  r: { axis: 'y', from: 'centre', inward: -1 },
  br: { axis: 'y', from: 'end', inward: -1 },
  b: { axis: 'x', from: 'centre', inward: -1 },
  bl: { axis: 'y', from: 'end', inward: 1 },
  l: { axis: 'y', from: 'centre', inward: 1 },
}

/** Which way something opens. */
export type Side = 'down' | 'up' | 'left' | 'right'

/** The way out of a dock, away from its edge: where its popovers open and its caret points. */
export const awayFromDock = (dock: DockId): Side =>
  (
    ({
      tl: 'down',
      tr: 'down',
      t: 'down',
      bl: 'up',
      br: 'up',
      b: 'up',
      l: 'right',
      r: 'left',
    }) as const
  )[dock]

/** The way in from a dock's screen edge, across its rows: where a group in it opens, beside the row. */
export const inwardFromDock = (dock: DockId): Side => {
  const { axis, inward } = FLOW[dock]
  if (axis === 'y') return inward === 1 ? 'right' : 'left'
  return inward === 1 ? 'down' : 'up'
}

export const emptyDocks = (): Record<StageDockId, string[][]> => {
  const docks: Partial<Record<StageDockId, string[][]>> = {}
  for (const dock of STAGE_DOCKS) docks[dock] = []
  return docks as Record<StageDockId, string[][]>
}

/** The dock an item sits in, or null when it floats or is hidden. */
export const dockOfItem = (layout: StageLayout, id: string): StageDockId | null =>
  STAGE_DOCKS.find((dock) => layout.docks[dock].some((row) => row.includes(id))) ?? null

const GROUP_PREFIX = 'g-'

/** Whether `id` names a group rather than a control or widget. */
export const isGroup = (id: string): boolean => id.startsWith(GROUP_PREFIX)

/** The group that holds a control, or null when it's in none. */
export const groupOfItem = (layout: StageLayout, id: string): string | null =>
  Object.keys(layout.groups).find((group) => layout.groups[group]?.includes(id)) ?? null

/** Whether `id` is anywhere in the layout: docked, floating, hidden or in a group. */
export const holdsItem = (layout: StageLayout, id: string): boolean =>
  dockOfItem(layout, id) !== null ||
  id in layout.floating ||
  layout.hidden.includes(id) ||
  groupOfItem(layout, id) !== null

interface DraftLayout {
  docks: Record<StageDockId, string[][]>
  floating: Record<string, FloatingSpot>
  hidden: string[]
  sizes: Record<string, ItemSize>
  groups: Record<string, readonly string[]>
}

const draft = (layout: StageLayout): DraftLayout => {
  const docks = emptyDocks()
  for (const dock of STAGE_DOCKS) docks[dock] = layout.docks[dock].map((row) => [...row])
  return {
    docks,
    floating: { ...layout.floating },
    hidden: [...layout.hidden],
    sizes: { ...layout.sizes },
    groups: { ...layout.groups },
  }
}

/** Space between the floating items that take the place of one. */
const SPREAD_GAP = 8

/** `layout` with `ids` in the place of item `id`: in its row, in the hidden items, or floating in a column. */
export const replaceItem = (
  layout: StageLayout,
  id: string,
  ids: readonly string[],
): DraftLayout => {
  const next = draft(layout)
  const swap = (row: readonly string[]) => row.flatMap((each) => (each === id ? ids : [each]))
  for (const dock of STAGE_DOCKS)
    next.docks[dock] = next.docks[dock].map(swap).filter((row) => row.length > 0)
  next.hidden = swap(next.hidden)
  const spot = layout.floating[id]
  if (spot === undefined) return next
  delete next.floating[id]
  const step = ITEM_SIZE_PX[layout.sizes[id] ?? 'm'] + SPREAD_GAP
  for (const [i, each] of ids.entries()) next.floating[each] = { ...spot, dy: spot.dy + i * step }
  return next
}

/** The layout with group `id`'s controls where the group was, at its size, and no group. */
export const ungroup = (layout: StageLayout, id: string): StageLayout => {
  const members = layout.groups[id]
  if (members === undefined) return layout
  const next = replaceItem(layout, id, members)
  const size = layout.sizes[id]
  if (size !== undefined) for (const member of members) next.sizes[member] = size
  delete next.sizes[id]
  delete next.groups[id]
  return next
}

/** The layout with `id` out of its group. A group left with one control becomes that control. */
const leaveGroup = (layout: StageLayout, id: string): StageLayout => {
  const group = groupOfItem(layout, id)
  if (group === null) return layout
  const left = (layout.groups[group] ?? []).filter((each) => each !== id)
  const next = { ...layout, groups: { ...layout.groups, [group]: left } }
  return left.length < 2 ? ungroup(next, group) : next
}

/** The layout with `id` out of its group and right after it, at its size. */
export const takeFromGroup = (layout: StageLayout, id: string): StageLayout => {
  const group = groupOfItem(layout, id)
  if (group === null) return layout
  const beside = replaceItem(layout, group, [group, id])
  const size = layout.sizes[group]
  return leaveGroup(size === undefined ? beside : resizeItem(beside, id, size), id)
}

/** The layout without `id` anywhere in it; rows it leaves empty close up. */
export const withoutItem = (layout: StageLayout, id: string): StageLayout => {
  const next = draft(leaveGroup(layout, id))
  delete next.groups[id]
  for (const dock of STAGE_DOCKS)
    next.docks[dock] = next.docks[dock]
      .map((row) => row.filter((each) => each !== id))
      .filter((row) => row.length > 0)
  delete next.floating[id]
  next.hidden = next.hidden.filter((each) => each !== id)
  return next
}

/** The layout with `id` moved to `target`. A row index past the last row starts a new row. */
export const placeItem = (
  layout: StageLayout,
  id: string,
  target: Exclude<DropTarget, { kind: 'group' }>,
  stage: Stage,
): StageLayout => {
  const next = draft(withoutItem(layout, id))
  const members = layout.groups[id]
  if (members !== undefined) next.groups[id] = members
  if (target.kind === 'hidden') next.hidden.push(id)
  else if (target.kind === 'float') {
    const { w, h } = stage.measure(id, layout) ?? { w: OVERFLOW_BUTTON, h: OVERFLOW_BUTTON }
    const left = target.x + w / 2 < stage.width / 2
    const top = target.y + h / 2 < stage.height / 2
    next.floating[id] = {
      corner: `${top ? 't' : 'b'}${left ? 'l' : 'r'}`,
      dx: left ? target.x : stage.width - target.x - w,
      dy: top ? target.y : stage.height - target.y - h,
    }
  } else if (target.kind === 'dock') {
    const rows = next.docks[target.dock]
    const row = rows[target.row]
    if (row === undefined) rows.push([id])
    else row.splice(target.index, 0, id)
  }
  return next
}

/** The layout with `id` at `size`. */
export const resizeItem = (layout: StageLayout, id: string, size: ItemSize): StageLayout => ({
  ...layout,
  sizes: { ...layout.sizes, [id]: size },
})

/** Every stage's layout, by stage. Each item sits on exactly one of them. */
export type Layout<S extends string> = Readonly<Record<S, StageLayout>>

/** The stage that holds `id`, or null when none does. */
export const stageOfItem = <S extends string>(layout: Layout<S>, id: string): S | null => {
  for (const stage in layout) if (holdsItem(layout[stage], id)) return stage
  return null
}

/** An id no group of `layout` has. */
const newGroupId = <S extends string>(layout: Layout<S>): string => {
  let n = 1
  while (stageOfItem(layout, `${GROUP_PREFIX}${n}`) !== null) n += 1
  return `${GROUP_PREFIX}${n}`
}

/** `layout`, which doesn't hold `id`, with it in the group `target` names, or in a new one there. */
const joinGroup = (
  layout: StageLayout,
  id: string,
  target: Extract<DropTarget, { kind: 'group' }>,
  newId: string,
): StageLayout => {
  const members = layout.groups[target.with]
  const next = members === undefined ? replaceItem(layout, target.with, [newId]) : draft(layout)
  if (members === undefined) {
    next.groups[newId] = [target.with, id]
    const size = layout.sizes[target.with]
    if (size !== undefined) next.sizes[newId] = size
    delete next.sizes[target.with]
  } else next.groups[target.with] = members.toSpliced(target.index ?? members.length, 0, id)
  delete next.sizes[id]
  return next
}

/**
 * The layout with `id` moved to `target` on stage `to` and off every other stage, so it never
 * shows in two places. Its size goes with it, or its group's when it leaves one, and a group's
 * controls go with the group. A group never goes in a group.
 */
export const moveItem = <S extends string>(
  layout: Layout<S>,
  id: string,
  // The layout names the stages; `to` only picks one, so it never narrows them.
  to: NoInfer<S>,
  target: DropTarget,
  stage: Stage,
): Layout<S> => {
  const from = stageOfItem(layout, id)
  const home = from === null ? null : layout[from]
  const group = home === null ? null : groupOfItem(home, id)
  const next: Record<S, StageLayout> = { ...layout }
  if (target.kind === 'group') {
    // A control its owner places, like an event's, has no spot here for a group to take.
    if (target.with === id || isGroup(id) || stageOfItem(layout, target.with) === null)
      return layout
    // Within its own group, it only changes places.
    if (group !== null && group === target.with && target.index === undefined) return layout
    if (group !== null && group === target.with && home !== null) {
      const others = (home.groups[group] ?? []).filter((each) => each !== id)
      const members = others.toSpliced(target.index ?? others.length, 0, id)
      next[to] = { ...home, groups: { ...home.groups, [group]: members } }
      return next
    }
  }
  const size = home?.sizes[group ?? id]
  const members = home?.groups[id]
  for (const each in next) next[each] = withoutItem(next[each], id)
  if (target.kind === 'group') {
    next[to] = joinGroup(next[to], id, target, newGroupId(layout))
    return next
  }
  const sized = size === undefined ? next[to] : resizeItem(next[to], id, size)
  const carried =
    members === undefined ? sized : { ...sized, groups: { ...sized.groups, [id]: members } }
  next[to] = placeItem(carried, id, target, stage)
  return next
}

/**
 * The items still where the default layout puts them, which keep their owner's own placement and
 * need no rule of ours. An item counts when every earlier row of its dock is unchanged, it leads
 * its row in the default's order, and it keeps its default size. A centred row counts only whole,
 * since its owner centres every item in it on the others. Absent items don't count either way.
 */
export const untouchedItems = (
  layout: StageLayout,
  defaults: StageLayout,
  present: (id: string) => boolean,
): Set<string> => {
  const kept = new Set<string>()
  const rowsOf = (from: StageLayout, dock: DockId) =>
    from.docks[dock].map((row) => row.filter(present)).filter((row) => row.length > 0)
  for (const dock of DOCKS) {
    const was = rowsOf(defaults, dock)
    for (const [index, row] of rowsOf(layout, dock).entries()) {
      const before = was[index] ?? []
      let lead = 0
      for (const id of row) {
        if (id !== before[lead] || layout.sizes[id] !== defaults.sizes[id]) break
        lead++
      }
      const whole = lead === row.length && lead === before.length
      if (FLOW[dock].from === 'centre' && !whole) break
      for (const id of row.slice(0, lead)) kept.add(id)
      if (!whole) break
    }
  }
  return kept
}

// ---- Geometry -------------------------------------------------------------------------------

/** One laid-out row of a dock: how far in from the edge it reaches, and its items' centres. */
export interface DockBand {
  readonly cross0: number
  readonly cross1: number
  readonly items: readonly { readonly id: string; readonly main: number }[]
}

export interface DockGeometry {
  /** Where the dock shows in edit layout, with room for one more row. */
  readonly zone: LayoutRect
  readonly bands: readonly DockBand[]
  /** The items that didn't fit, for the dock's overflow menu, and where its button sits. */
  readonly overflow: readonly string[]
  readonly overflowAt: LayoutRect | null
}

export interface StageGeometry {
  /** Every docked and floating item on the page, overflowed ones excepted. */
  readonly rects: ReadonlyMap<string, LayoutRect>
  /** The items whose owner's placement stands; they need no rule. */
  readonly untouched: ReadonlySet<string>
  readonly docks: Readonly<Record<DockId, DockGeometry>>
  /** The size of each item drawn smaller than `layout` has it, because it must stay on screen. */
  readonly shrunk: Readonly<Record<string, ItemSize>>
  /** Whether the bottom dock's rows keep clear of the stage's taken strip, if there is one. */
  readonly clear: boolean
}

/** Places every docked and floating item of `layout` on `stage`. */
export const layoutGeometry = (layout: StageLayout, stage: Stage): StageGeometry => {
  const { width: W, height: H, edge, gap } = stage
  const sizes = new Map<string, Extent | null>()
  const extent = (id: string): Extent | null => {
    if (!sizes.has(id)) sizes.set(id, stage.measure(id, layout))
    return sizes.get(id) ?? null
  }
  const present = (id: string) => extent(id) !== null
  const untouched =
    stage.owners === undefined
      ? new Set<string>()
      : untouchedItems(layout, stage.owners.defaults, present)
  const drawn = (id: string): LayoutRect | null =>
    untouched.has(id) ? (stage.owners?.drawn(id) ?? null) : null
  const kept = new Set<string>()
  const rects = new Map<string, LayoutRect>()
  const unplaced: DockGeometry = {
    zone: { x: 0, y: 0, w: 0, h: 0 },
    bands: [],
    overflow: [],
    overflowAt: null,
  }
  const docks: Record<DockId, DockGeometry> = {
    tl: unplaced,
    t: unplaced,
    tr: unplaced,
    r: unplaced,
    br: unplaced,
    b: unplaced,
    bl: unplaced,
    l: unplaced,
  }
  const mainLen = (id: string, axis: 'x' | 'y') => {
    const size = extent(id)
    return size === null ? 0 : axis === 'y' ? size.h : size.w
  }
  const crossLen = (id: string, axis: 'x' | 'y') => {
    const size = extent(id)
    return size === null ? 0 : axis === 'y' ? size.w : size.h
  }
  const mainOf = (rect: LayoutRect, axis: 'x' | 'y') =>
    axis === 'y' ? [rect.y, rect.y + rect.h] : [rect.x, rect.x + rect.w]

  /**
   * A row's leading items that keep their owner's placement, with their rects. A centred row keeps
   * them only all together, and only while they sit between `lo` and `hi`.
   */
  const pinsOf = (dock: DockId, row: readonly string[], lo: number, hi: number) => {
    const { axis, from } = FLOW[dock]
    const pins: LayoutRect[] = []
    for (const id of row) {
      const rect = drawn(id)
      if (rect === null) break
      pins.push(rect)
    }
    if (from !== 'centre') return pins
    const inside = pins.every((rect) => {
      const [a = 0, b = 0] = mainOf(rect, axis)
      return a >= lo && b <= hi
    })
    return pins.length === row.length && inside ? pins : []
  }

  /** How far a row's first `count` items reach from the dock's anchor, with `pins` leading. */
  const lengthOf = (
    dock: DockId,
    row: readonly string[],
    pins: readonly LayoutRect[],
    count: number,
  ) => {
    const { axis, from } = FLOW[dock]
    const span = axis === 'y' ? H : W
    const first = pins[0] === undefined ? 0 : (mainOf(pins[0], axis)[0] ?? 0)
    let used = 0
    for (let i = 0; i < count; i++) {
      const pin = pins[i]
      const id = row[i] ?? ''
      if (pin === undefined) used += (i > 0 ? gap : 0) + mainLen(id, axis)
      else {
        const [a = 0, b = 0] = mainOf(pin, axis)
        used = from === 'start' ? b - edge : from === 'end' ? span - edge - a : b - first
      }
    }
    return used
  }

  const stays = (id: string) => stage.stays?.(id) === true
  /** Whether an item is being tried at a larger size than it was shrunk to. */
  const growing = (id: string) => {
    const now = stage.shrunk?.[id]
    const size = layout.sizes[id]
    return now !== undefined && size !== undefined && ITEM_SIZE_PX[size] > ITEM_SIZE_PX[now]
  }
  /** Each dock's items that must stay in a row too long for it, which only a smaller size can fit. */
  const tight = new Map<DockId, readonly string[]>()

  /** How far each corner reaches along its edge, and how far in its rows reach. */
  const reach: Partial<Record<DockId, { main: number; cross: number }>> = {}

  /** Lays out one dock between lo and hi along its edge, fitting at most `capacity` of that length. */
  const layoutDock = (dock: DockId, lo: number, hi: number, capacity = hi - lo) => {
    const { axis, from, inward } = FLOW[dock]
    const span = axis === 'y' ? H : W
    const crossSpan = axis === 'y' ? W : H
    const available = Math.min(hi - lo, capacity)
    const overflow: string[] = []
    let overflowAt: LayoutRect | null = null
    const bands: DockBand[] = []
    let crossOffset = 0
    let longest = 0
    tight.delete(dock)
    /** A cross-axis distance in from the dock's edge, as a coordinate for something `cross` thick. */
    const crossAt = (distance: number, cross: number) =>
      inward === 1 ? edge + distance : crossSpan - edge - distance - cross
    /** How far in a row `cross` thick starts, stacked at `distance` but clear of the taken strip. */
    const clearAt = (distance: number, cross: number) => {
      if (dock !== 'b' || stage.taken == null) return distance
      const near = stage.taken.near - edge
      const far = stage.taken.far - edge
      return distance < far && distance + cross > near ? far + gap : distance
    }
    for (const all of layout.docks[dock]) {
      const row = all.filter(present)
      if (row.length === 0) continue
      const owned = pinsOf(dock, row, lo, hi)
      // Fit what the edge allows; once one item misses, the rest of the row overflows with it,
      // except the items that must stay.
      const fitting = (count: number) => {
        const fitted = row.filter((id, i) => i < count || stays(id))
        const pins = owned.slice(0, count)
        const used = lengthOf(dock, fitted, pins, fitted.length)
        const needsButton = fitted.length < row.length && overflowAt === null
        const length = used + (needsButton ? (fitted.length > 0 ? gap : 0) + OVERFLOW_BUTTON : 0)
        return { fitted, pins, used, needsButton, length }
      }
      let count = row.length
      while (count > 0 && fitting(count).length > available) count--
      const { fitted, pins, used, needsButton, length } = fitting(count)
      overflow.push(...row.filter((id) => !fitted.includes(id)))
      const staying = fitted.filter(stays)
      if (staying.length > 0 && length + (staying.some(growing) ? gap : 0) > available)
        tight.set(dock, [...(tight.get(dock) ?? []), ...staying])
      if (length === 0) continue
      longest = Math.max(longest, length)
      const start = Math.min(Math.max(span / 2 - length / 2, lo), hi - length)
      /** The main-axis coordinate of something `len` long, `cursor` in from the anchor. */
      const mainAt = (cursor: number, len: number) =>
        from === 'start' ? lo + cursor : from === 'end' ? hi - cursor - len : start + cursor

      // Rows hold their items against the dock's screen edge. A row that keeps its owner's
      // placement centres the rest on the line its owner drew it along, as Wplace centres its own.
      const pinCross = owned.map((rect) => {
        const [a, b] = axis === 'y' ? [rect.x, rect.x + rect.w] : [rect.y, rect.y + rect.h]
        return inward === 1
          ? { near: a - edge, far: b - edge }
          : { near: crossSpan - edge - b, far: crossSpan - edge - a }
      })
      const thickness = Math.max(
        needsButton ? OVERFLOW_BUTTON : 0,
        ...fitted.map((id) => crossLen(id, axis)),
      )
      const near =
        pinCross.length > 0
          ? Math.min(...pinCross.map((pin) => pin.near))
          : clearAt(crossOffset, thickness)
      const far =
        pinCross.length > 0 ? Math.max(...pinCross.map((pin) => pin.far)) : near + thickness
      const centre = (near + far) / 2
      /** How far in from the edge something `cross` thick sits, never past the screen edge. */
      const insetOf = (cross: number) =>
        pinCross.length > 0 ? Math.max(0, centre - cross / 2) : near
      const items: { id: string; main: number }[] = []
      let cross0 = near
      let cross1 = far
      for (const [i, id] of fitted.entries()) {
        const pin = pins[i]
        let rect: LayoutRect
        if (pin === undefined) {
          const len = mainLen(id, axis)
          const cross = crossLen(id, axis)
          const main = mainAt(i === 0 ? 0 : lengthOf(dock, fitted, pins, i) + gap, len)
          const inset = insetOf(cross)
          const across = crossAt(inset, cross)
          rect =
            axis === 'y'
              ? { x: across, y: main, w: cross, h: len }
              : { x: main, y: across, w: len, h: cross }
          cross0 = Math.min(cross0, inset)
          cross1 = Math.max(cross1, inset + cross)
        } else {
          rect = pin
          kept.add(id)
        }
        rects.set(id, rect)
        items.push({ id, main: axis === 'y' ? rect.y + rect.h / 2 : rect.x + rect.w / 2 })
      }
      if (needsButton) {
        const main = mainAt(fitted.length === 0 ? 0 : used + gap, OVERFLOW_BUTTON)
        const across = crossAt(insetOf(OVERFLOW_BUTTON), OVERFLOW_BUTTON)
        overflowAt =
          axis === 'y'
            ? { x: across, y: main, w: OVERFLOW_BUTTON, h: OVERFLOW_BUTTON }
            : { x: main, y: across, w: OVERFLOW_BUTTON, h: OVERFLOW_BUTTON }
      }
      bands.push({ cross0, cross1, items })
      crossOffset = Math.max(crossOffset, cross1 + gap)
    }

    // The zone shows where the dock is and where a new row would go.
    const zoneMain = Math.max(longest, OVERFLOW_BUTTON)
    const zoneStart =
      from === 'start'
        ? lo
        : from === 'end'
          ? hi - zoneMain
          : Math.min(Math.max(span / 2 - zoneMain / 2, lo), hi - zoneMain)
    const zoneCross = clearAt(crossOffset, OVERFLOW_BUTTON) + OVERFLOW_BUTTON
    const zoneCrossAt = crossAt(0, zoneCross)
    const zone =
      axis === 'y'
        ? { x: zoneCrossAt, y: zoneStart, w: zoneCross, h: zoneMain }
        : { x: zoneStart, y: zoneCrossAt, w: zoneMain, h: zoneCross }
    docks[dock] = { zone, bands, overflow, overflowAt }
    reach[dock] = { main: longest, cross: crossOffset > 0 ? crossOffset - gap : 0 }
  }

  // A corner takes the length its longest row needs. Two corners on one edge only overflow when
  // together they don't fit, and then each keeps at least half the edge. Edge centres get what's
  // left between them and slide aside, so they overflow last of all, when no space is left.
  const needed = (dock: DockId) =>
    Math.max(
      0,
      ...layout.docks[dock].map((all) => {
        const row = all.filter(present)
        const pins = pinsOf(dock, row, edge, H - edge)
        return lengthOf(dock, row, pins, row.length)
      }),
    )
  // A centre dock with items always keeps room for at least its overflow button between corners.
  const side = H - 2 * edge
  const reserve = (centre: DockId) => (needed(centre) > 0 ? OVERFLOW_BUTTON + 2 * gap : 0)
  const limit = (other: DockId, centre: DockId) =>
    Math.max(
      (side - reserve(centre) - gap) / 2,
      side - reserve(centre) - (needed(other) > 0 ? needed(other) + gap : 0),
    )
  layoutDock('tl', edge, edge + limit('bl', 'l'))
  layoutDock('tr', edge, edge + limit('br', 'r'))
  layoutDock('bl', H - edge - limit('tl', 'l'), H - edge)
  layoutDock('br', H - edge - limit('tr', 'r'), H - edge)
  // A corner rarely fills its limit exactly. If a corner ran out of room, it takes back what the
  // other corner and the centre's one reserved button leave unused, the top corner first.
  const regrow = (dock: DockId, lo: number, hi: number) => {
    for (const id of layout.docks[dock].flat()) {
      rects.delete(id)
      kept.delete(id)
    }
    layoutDock(dock, lo, hi)
  }
  const taken = (dock: DockId) => {
    const main = reach[dock]?.main ?? 0
    return main > 0 ? main + gap : 0
  }
  const crammed = (dock: DockId) => docks[dock].overflow.length > 0 || tight.has(dock)
  for (const [top, bottom, centre] of [
    ['tl', 'bl', 'l'],
    ['tr', 'br', 'r'],
  ] as const) {
    const room = side - reserve(centre)
    if (crammed(top)) regrow(top, edge, edge + room - taken(bottom))
    if (crammed(bottom)) regrow(bottom, H - edge - (room - taken(top)), H - edge)
  }
  const below = (dock: DockId) => edge + taken(dock)
  const above = (dock: DockId) => H - edge - taken(dock)
  const beside = (dock: DockId) => {
    const cross = reach[dock]?.cross ?? 0
    return cross > 0 ? edge + cross + gap : edge
  }
  // While a corner beside it overflows, a centre dock keeps one slot: its overflow button, or its
  // only item. The corners have first claim on the edge.
  const crowded = (a: DockId, b: DockId) =>
    docks[a].overflow.length + docks[b].overflow.length > 0
      ? OVERFLOW_BUTTON
      : Number.POSITIVE_INFINITY
  layoutDock('r', below('tr'), above('br'), crowded('tr', 'br'))
  layoutDock('l', below('tl'), above('bl'), crowded('tl', 'bl'))
  layoutDock('t', beside('tl'), W - beside('tr'))
  layoutDock('b', beside('bl'), W - beside('br'))
  // Draw the longest item that must stay one size smaller, and again until they fit or can't shrink.
  for (const [dock, ids] of tight) {
    const { axis } = FLOW[dock]
    const [next] = ids
      .flatMap((id) => {
        const size = layout.sizes[id]
        const smaller = size && ITEM_SIZES[ITEM_SIZES.indexOf(size) - 1]
        return smaller ? [{ id, smaller }] : []
      })
      .sort((a, b) => mainLen(b.id, axis) - mainLen(a.id, axis))
    if (next === undefined) continue
    const smaller = layoutGeometry(resizeItem(layout, next.id, next.smaller), stage)
    return { ...smaller, shrunk: { [next.id]: next.smaller, ...smaller.shrunk } }
  }
  // On a short stage, reaching every row matters more than uncovering the strip.
  if (stage.taken != null && docks.b.bands.some((band) => edge + band.cross1 > H))
    return { ...layoutGeometry(layout, { ...stage, taken: null }), clear: false }

  for (const [id, spot] of Object.entries(layout.floating)) {
    const size = extent(id)
    if (size === null) continue
    const { w, h } = size
    const x = spot.corner.endsWith('l') ? spot.dx : W - spot.dx - w
    const y = spot.corner.startsWith('t') ? spot.dy : H - spot.dy - h
    rects.set(id, {
      x: Math.min(Math.max(x, edge), W - edge - w),
      y: Math.min(Math.max(y, edge), H - edge - h),
      w,
      h,
    })
  }
  return { rects, untouched: kept, docks, shrunk: {}, clear: true }
}

/**
 * Lines `items` up from `at` on `side`, each centred on it, as an open overflow menu and an open
 * group do. Those past the stage's edge go on in another line, nearer the stage's centre.
 */
export const lineUp = (
  items: readonly { readonly id: string; readonly size: Extent }[],
  at: LayoutRect,
  side: Side,
  { width, height, edge, gap }: Pick<Stage, 'width' | 'height' | 'edge' | 'gap'>,
): Map<string, LayoutRect> => {
  const across = side === 'left' || side === 'right'
  const back = side === 'left' || side === 'up'
  const [start, end] = across ? [at.x, at.x + at.w] : [at.y, at.y + at.h]
  const room = back ? start - gap - edge : (across ? width : height) - edge - end - gap
  const middle = across ? at.y + at.h / 2 : at.x + at.w / 2
  const inward = middle < (across ? height : width) / 2 ? 1 : -1
  const within = (value: number, length: number, span: number) =>
    Math.min(Math.max(value, edge), span - edge - length)
  const rects = new Map<string, LayoutRect>()
  let cursor = 0
  let line = 0
  let thickness = 0
  for (const { id, size } of items) {
    const { w, h } = size
    const [length, thick] = across ? [w, h] : [h, w]
    if (cursor > 0 && cursor + length > room) {
      line += inward * (thickness + gap)
      cursor = 0
      thickness = 0
    }
    const main = back ? start - gap - cursor - length : end + gap + cursor
    const cross = middle + line - thick / 2
    const [x, y] = across ? [main, cross] : [cross, main]
    rects.set(id, { x: within(x, w, width), y: within(y, h, height), w, h })
    cursor += length + gap
    thickness = Math.max(thickness, thick)
  }
  return rects
}

// ---- Drop targeting -------------------------------------------------------------------------

/** How far (x, y) is from `rect`; 0 inside it. */
export const distanceTo = (rect: LayoutRect, { x, y }: Point): number =>
  Math.hypot(
    Math.max(rect.x - x, 0, x - (rect.x + rect.w)),
    Math.max(rect.y - y, 0, y - (rect.y + rect.h)),
  )

/** Where a drop at `pointer` lands among items `lineUp` put on `side`: before the one at the index. */
export const lineIndex = (rects: readonly LayoutRect[], side: Side, pointer: Point): number => {
  const [nearest] = [...rects.entries()].sort(
    ([, a], [, b]) => distanceTo(a, pointer) - distanceTo(b, pointer),
  )
  if (nearest === undefined) return 0
  const [index, { x, y, w, h }] = nearest
  const past = {
    left: pointer.x < x + w / 2,
    right: pointer.x > x + w / 2,
    up: pointer.y < y + h / 2,
    down: pointer.y > y + h / 2,
  }
  return past[side] ? index + 1 : index
}

/** How near a dock's zone the pointer has to be for a drop to join that dock. */
const DOCK_REACH = 48

/**
 * The control or group a drop of `id` would group it with: the one of `rects` whose middle half,
 * across and down, the pointer is over. Nearer its edges, a drop still lands beside it.
 */
export const groupTarget = (
  rects: ReadonlyMap<string, LayoutRect>,
  id: string,
  pointer: Point,
  groups: (id: string) => boolean,
): DropTarget | null => {
  if (isGroup(id) || !groups(id)) return null
  const over = [...rects].find(
    ([each, { x, y, w, h }]) =>
      each !== id &&
      Math.abs(pointer.x - x - w / 2) <= w / 4 &&
      Math.abs(pointer.y - y - h / 2) <= h / 4 &&
      groups(each),
  )
  return over === undefined ? null : { kind: 'group', with: over[0] }
}

/**
 * Where a drop of `id` would land, for a pointer at (px, py) carrying the item with its top-left
 * corner at (x, y): in a group, a dock row and index, or a floating spot snapped to the stage's gap.
 * `layout` is the one on screen, where the other items already make way for `id`, so what the
 * painter points at is what they get. The caller checks its own hidden tray first.
 */
export const dropTarget = (
  layout: StageLayout,
  id: string,
  stage: Stage,
  pointer: Point,
  corner: Point,
): DropTarget => {
  const { width: W, height: H, edge, gap } = stage
  // Spots are named as they are without the dragged item, which leaves its own to take one.
  const without = withoutItem(layout, id)
  const geometry = layoutGeometry(layout, stage)
  const group =
    stage.groups === undefined ? null : groupTarget(geometry.rects, id, pointer, stage.groups)
  if (group !== null) return group
  let best: { dock: DockId; distance: number } | null = null
  for (const dock of DOCKS) {
    const distance = distanceTo(geometry.docks[dock].zone, pointer)
    if (distance <= DOCK_REACH && (best === null || distance < best.distance))
      best = { dock, distance }
  }
  if (best === null) {
    const { w, h } = stage.measure(id, layout) ?? { w: OVERFLOW_BUTTON, h: OVERFLOW_BUTTON }
    const x = Math.min(Math.max(corner.x, edge), W - edge - w)
    const y = Math.min(Math.max(corner.y, edge), H - edge - h)
    // Snap the distance to the nearest corner, which is what a floating item keeps.
    const snap = (value: number) => Math.max(edge, Math.round(value / gap) * gap)
    const left = x + w / 2 < W / 2
    const top = y + h / 2 < H / 2
    return {
      kind: 'float',
      x: left ? snap(x) : W - w - snap(W - x - w),
      y: top ? snap(y) : H - h - snap(H - y - h),
    }
  }
  const dock = best.dock
  const { axis, from, inward } = FLOW[dock]
  const dockGeometry = geometry.docks[dock]
  const crossSpan = axis === 'y' ? W : H
  // Distance in from the dock's edge picks the row; past the last row starts a new one.
  const along = axis === 'y' ? pointer.x : pointer.y
  const cross = inward === 1 ? along - edge : crossSpan - edge - along
  const bandIndex = dockGeometry.bands.findIndex((band) => cross < band.cross1 + gap / 2)
  const band = bandIndex === -1 ? undefined : dockGeometry.bands[bandIndex]
  if (band === undefined) return { kind: 'dock', dock, row: without.docks[dock].length, index: 0 }
  const main = axis === 'y' ? pointer.y : pointer.x
  const others = band.items.filter((item) => item.id !== id)
  // Bands skip rows that are empty or absent; map back to the layout's own row and index.
  const rowOf = (rows: readonly (readonly string[])[], item: string) =>
    rows.findIndex((ids) => ids.includes(item))
  // Alone in its row, it leaves the row for the next one to take.
  if (others[0] === undefined)
    return { kind: 'dock', dock, row: rowOf(layout.docks[dock], id), index: 0 }
  const row = rowOf(without.docks[dock], others[0].id)
  const last = others
    .filter((item) => (from === 'end' ? item.main > main : item.main < main))
    .at(-1)
  return {
    kind: 'dock',
    dock,
    row,
    index: last === undefined ? 0 : (without.docks[dock][row] ?? []).indexOf(last.id) + 1,
  }
}
