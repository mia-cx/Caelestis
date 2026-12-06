// PROTOTYPE, throwaway (#1199, #1200, map #1195). The layout model, dock geometry and drop
// targeting shared by the standalone page (main.ts) and the Wplace userscript (../edit-layout-wplace).
// Pure: nothing here touches the DOM. Words follow CONTEXT.md.

export type Size = 's' | 'm' | 'l'
export type DockId = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l'
export type Corner = 'tl' | 'tr' | 'bl' | 'br'
export const DOCKS: DockId[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l']
export const DOCK_NAMES: Record<DockId, string> = {
  tl: 'Top left', t: 'Top centre', tr: 'Top right', r: 'Right centre',
  br: 'Bottom right', b: 'Bottom centre', bl: 'Bottom left', l: 'Left centre',
}
export const SQUARE: Record<Size, number> = { s: 32, m: 40, l: 56 }
export const WIDGET_WIDTH: Record<Size, number> = { s: 72, m: 136, l: 196 }
export const EDGE = 12
export const GAP = 8
export const OVERFLOW_SIZE = 40

export interface Layout {
  name: string
  docks: Record<DockId, string[][]>
  floating: Record<string, { corner: Corner; dx: number; dy: number }>
  hidden: string[]
  sizes: Record<string, Size>
}

export const emptyDocks = (): Record<DockId, string[][]> =>
  Object.fromEntries(DOCKS.map((dock) => [dock, []])) as unknown as Record<DockId, string[][]>

export const clone = <T>(value: T): T => structuredClone(value)

export interface Rect { x: number; y: number; w: number; h: number }
/** An item's on-screen size, or null when it isn't on the page right now and takes no room. */
export type Dims = (id: string, layout: Layout) => { w: number; h: number } | null

/** Takes an item out of wherever it sits in a layout. */
export const remove = (layout: Layout, id: string) => {
  for (const dock of DOCKS)
    layout.docks[dock] = layout.docks[dock]
      .map((row) => row.filter((each) => each !== id))
      .filter((row) => row.length > 0)
  delete layout.floating[id]
  layout.hidden = layout.hidden.filter((each) => each !== id)
}

export type Target =
  | { kind: 'dock'; dock: DockId; row: number; index: number }
  | { kind: 'float'; x: number; y: number }
  | { kind: 'hidden' }

export const place = (layout: Layout, id: string, to: Target, stage: { w: number; h: number }, dims: Dims) => {
  remove(layout, id)
  if (to.kind === 'hidden') layout.hidden.push(id)
  else if (to.kind === 'float') {
    const { w, h } = dims(id, layout) ?? { w: OVERFLOW_SIZE, h: OVERFLOW_SIZE }
    const left = to.x + w / 2 < stage.w / 2
    const top = to.y + h / 2 < stage.h / 2
    layout.floating[id] = {
      corner: `${top ? 't' : 'b'}${left ? 'l' : 'r'}` as Corner,
      dx: left ? to.x : stage.w - to.x - w,
      dy: top ? to.y : stage.h - to.y - h,
    }
  } else {
    const rows = layout.docks[to.dock]
    if (to.row >= rows.length) rows.push([id])
    else rows[to.row]!.splice(to.index, 0, id)
  }
}

export const dockOf = (layout: Layout, id: string): DockId | null =>
  DOCKS.find((dock) => layout.docks[dock].some((row) => row.includes(id))) ?? null

// ---- Geometry -------------------------------------------------------------------------------

interface Band { cross0: number; cross1: number; items: { id: string; main: number }[] }
export interface DockGeometry { zone: Rect; bands: Band[]; nextBand: [number, number]; overflow: string[]; overflowAt: Rect | null }
export interface Computed { rects: Map<string, Rect>; docks: Record<DockId, DockGeometry> }

/** How each dock flows: along x or y, from the start, the end or the centre, with rows stacking inward. */
export const FLOW: Record<DockId, { axis: 'x' | 'y'; from: 'start' | 'end' | 'centre'; inward: 1 | -1 }> = {
  tl: { axis: 'y', from: 'start', inward: 1 },
  t: { axis: 'x', from: 'centre', inward: 1 },
  tr: { axis: 'y', from: 'start', inward: -1 },
  r: { axis: 'y', from: 'centre', inward: -1 },
  br: { axis: 'y', from: 'end', inward: -1 },
  b: { axis: 'x', from: 'centre', inward: -1 },
  bl: { axis: 'y', from: 'end', inward: 1 },
  l: { axis: 'y', from: 'centre', inward: 1 },
}

/** Which way a dock's popovers open: away from its edge. */
export const sideFor = (dock: DockId): 'down' | 'up' | 'left' | 'right' =>
  ({ tl: 'down', tr: 'down', t: 'down', bl: 'up', br: 'up', b: 'up', l: 'right', r: 'left' } as const)[dock]

/** Places every docked and floating item on a W × H stage. Items `dims` calls absent take no room. */
export const compute = (layout: Layout, W: number, H: number, dims: Dims): Computed => {
  const rects = new Map<string, Rect>()
  const docks = {} as Record<DockId, DockGeometry>
  const mainLen = (id: string, axis: 'x' | 'y') => (axis === 'y' ? dims(id, layout)!.h : dims(id, layout)!.w)
  const crossLen = (id: string, axis: 'x' | 'y') => (axis === 'y' ? dims(id, layout)!.w : dims(id, layout)!.h)
  /** How far each corner reaches along its edge, and how thick its rows are. */
  const reach: Partial<Record<DockId, { main: number; cross: number }>> = {}

  /** Lays out one dock between lo and hi along its edge, fitting at most `capacity` of that length. */
  const layoutDock = (dock: DockId, lo: number, hi: number, capacity = hi - lo) => {
    const { axis, from, inward } = FLOW[dock]
    const span = axis === 'y' ? H : W
    const crossSpan = axis === 'y' ? W : H
    const available = Math.min(hi - lo, capacity)
    const overflow: string[] = []
    let overflowAt: Rect | null = null
    const bands: Band[] = []
    let crossOffset = 0
    let longest = 0
    for (const all of layout.docks[dock]) {
      const row = all.filter((id) => dims(id, layout) !== null)
      // Fit what the edge allows; the rest goes to the dock's overflow menu.
      // Each row fits on its own; once one item misses, the rest of that row overflows with it.
      const fitted: string[] = []
      let used = 0
      let full = false
      const before = overflow.length
      for (const id of row) {
        const next = used + (fitted.length ? GAP : 0) + mainLen(id, axis)
        if (!full && next <= available) {
          fitted.push(id)
          used = next
        } else {
          full = true
          overflow.push(id)
        }
      }
      const needsButton = overflow.length > before && overflowAt === null
      if (needsButton) {
        while (fitted.length && used + GAP + OVERFLOW_SIZE > available) {
          overflow.unshift(fitted.pop()!)
          used = fitted.reduce((sum, id, i) => sum + (i ? GAP : 0) + mainLen(id, axis), 0)
        }
      }
      const thickness = Math.max(OVERFLOW_SIZE * (needsButton ? 1 : 0), ...fitted.map((id) => crossLen(id, axis)), 0)
      if (thickness === 0) continue
      const length = used + (needsButton ? (fitted.length ? GAP : 0) + OVERFLOW_SIZE : 0)
      longest = Math.max(longest, length)
      const start =
        from === 'start' ? lo : from === 'end' ? hi - length : Math.min(Math.max(span / 2 - length / 2, lo), hi - length)
      const band: Band = { cross0: crossOffset, cross1: crossOffset + thickness, items: [] }
      let cursor = 0
      const put = (len: number, cross: number): Rect => {
        const main = from === 'end' ? start + length - cursor - len : start + cursor
        const crossPos = inward === 1 ? EDGE + crossOffset : crossSpan - EDGE - crossOffset - cross
        const rect = axis === 'y' ? { x: crossPos, y: main, w: cross, h: len } : { x: main, y: crossPos, w: len, h: cross }
        cursor += len + GAP
        return rect
      }
      for (const id of fitted) {
        const rect = put(mainLen(id, axis), crossLen(id, axis))
        rects.set(id, rect)
        band.items.push({ id, main: axis === 'y' ? rect.y + rect.h / 2 : rect.x + rect.w / 2 })
      }
      if (needsButton) overflowAt = put(OVERFLOW_SIZE, OVERFLOW_SIZE)
      bands.push(band)
      crossOffset += thickness + GAP
    }
    if (overflowAt !== null) rects.set(`overflow:${dock}`, overflowAt)

    // The zone shows where the dock is and where a new row would go.
    const nextThickness = OVERFLOW_SIZE
    const zoneMain = Math.max(longest, OVERFLOW_SIZE)
    const zoneStart =
      from === 'start' ? lo : from === 'end' ? hi - zoneMain : Math.min(Math.max(span / 2 - zoneMain / 2, lo), hi - zoneMain)
    const zoneCross = crossOffset + nextThickness
    const zoneCrossPos = inward === 1 ? EDGE : crossSpan - EDGE - zoneCross
    const zone = axis === 'y'
      ? { x: zoneCrossPos, y: zoneStart, w: zoneCross, h: zoneMain }
      : { x: zoneStart, y: zoneCrossPos, w: zoneMain, h: zoneCross }
    docks[dock] = { zone, bands, nextBand: [crossOffset, crossOffset + nextThickness], overflow, overflowAt }
    reach[dock] = { main: longest, cross: crossOffset > 0 ? crossOffset - GAP : 0 }
  }

  // A corner takes the length its longest row needs. Two corners on one edge only overflow when
  // together they don't fit, and then each keeps at least half the edge. Edge centres get what's
  // left between them and slide aside, so they overflow last of all, when no space is left.
  const needed = (dock: DockId) =>
    Math.max(0, ...layout.docks[dock].map((row) =>
      row.filter((id) => dims(id, layout) !== null).reduce((sum, id, i) => sum + (i ? GAP : 0) + mainLen(id, FLOW[dock].axis), 0)))
  // A centre dock with items always keeps room for at least its overflow button between the corners.
  const edge = H - 2 * EDGE
  const reserve = (centre: DockId) => (needed(centre) > 0 ? OVERFLOW_SIZE + 2 * GAP : 0)
  const limit = (other: DockId, centre: DockId) =>
    Math.max(
      (edge - reserve(centre) - GAP) / 2,
      edge - reserve(centre) - (needed(other) > 0 ? needed(other) + GAP : 0),
    )
  layoutDock('tl', EDGE, EDGE + limit('bl', 'l'))
  layoutDock('tr', EDGE, EDGE + limit('br', 'r'))
  layoutDock('bl', H - EDGE - limit('tl', 'l'), H - EDGE)
  layoutDock('br', H - EDGE - limit('tr', 'r'), H - EDGE)
  // A corner rarely fills its limit exactly. If a corner overflowed, it takes back what the other
  // corner and the centre's one reserved button leave unused, the top corner first.
  const regrow = (dock: DockId, lo: number, hi: number) => {
    for (const id of layout.docks[dock].flat()) rects.delete(id)
    rects.delete(`overflow:${dock}`)
    layoutDock(dock, lo, hi)
  }
  const taken = (dock: DockId) => (reach[dock]!.main > 0 ? reach[dock]!.main + GAP : 0)
  for (const [top, bottom, centre] of [['tl', 'bl', 'l'], ['tr', 'br', 'r']] as const) {
    const room = edge - reserve(centre)
    if (docks[top].overflow.length > 0) regrow(top, EDGE, EDGE + room - taken(bottom))
    if (docks[bottom].overflow.length > 0) regrow(bottom, H - EDGE - (room - taken(top)), H - EDGE)
  }
  const below = (dock: DockId) => (reach[dock]!.main > 0 ? EDGE + reach[dock]!.main + GAP : EDGE)
  const above = (dock: DockId) => (reach[dock]!.main > 0 ? H - EDGE - reach[dock]!.main - GAP : H - EDGE)
  const beside = (dock: DockId) => (reach[dock]!.cross > 0 ? EDGE + reach[dock]!.cross + GAP : EDGE)
  // While a corner beside it overflows, a centre dock keeps one slot: its overflow button, or its
  // only item. The corners have first claim on the edge.
  const crowded = (a: DockId, b: DockId) => (docks[a].overflow.length + docks[b].overflow.length > 0 ? OVERFLOW_SIZE : Infinity)
  layoutDock('r', below('tr'), above('br'), crowded('tr', 'br'))
  layoutDock('l', below('tl'), above('bl'), crowded('tl', 'bl'))
  layoutDock('t', beside('tl'), W - beside('tr'))
  layoutDock('b', beside('bl'), W - beside('br'))

  for (const [id, spot] of Object.entries(layout.floating)) {
    const size = dims(id, layout)
    if (size === null) continue
    const { w, h } = size
    const x = spot.corner.endsWith('l') ? spot.dx : W - spot.dx - w
    const y = spot.corner.startsWith('t') ? spot.dy : H - spot.dy - h
    rects.set(id, { x: Math.min(Math.max(x, EDGE), W - EDGE - w), y: Math.min(Math.max(y, EDGE), H - EDGE - h), w, h })
  }
  return { rects, docks }
}

// ---- Drop targeting -------------------------------------------------------------------------

const DOCK_REACH = 48

/**
 * Where a drop of `id` would land, for a pointer at (px, py) carrying a w × h item whose corner is
 * at (x, y): a dock row and index, or a floating spot. The caller checks its own hidden tray first.
 */
export const targetAt = (
  layout: Layout, id: string, dims: Dims, W: number, H: number,
  px: number, py: number, x: number, y: number, w: number, h: number,
): Target => {
  // Target against the layout without the dragged item, so the spots don't move under the pointer.
  const without = clone(layout)
  remove(without, id)
  const geometry = compute(without, W, H, dims)
  let best: { dock: DockId; distance: number } | null = null
  for (const dock of DOCKS) {
    const zone = geometry.docks[dock].zone
    const dx = Math.max(zone.x - px, 0, px - (zone.x + zone.w))
    const dy = Math.max(zone.y - py, 0, py - (zone.y + zone.h))
    const distance = Math.hypot(dx, dy)
    if (distance <= DOCK_REACH && (best === null || distance < best.distance)) best = { dock, distance }
  }
  if (best === null) {
    const snap = (value: number) => Math.round(value / GAP) * GAP
    return { kind: 'float', x: snap(Math.min(Math.max(x, EDGE), W - EDGE - w)), y: snap(Math.min(Math.max(y, EDGE), H - EDGE - h)) }
  }
  const dock = best.dock
  const { axis, from, inward } = FLOW[dock]
  const dockGeometry = geometry.docks[dock]
  const crossSpan = axis === 'y' ? W : H
  // Distance in from the dock's edge picks the row; past the last row starts a new one.
  const cross = inward === 1 ? (axis === 'y' ? px : py) - EDGE : crossSpan - EDGE - (axis === 'y' ? px : py)
  let row = dockGeometry.bands.findIndex((band) => cross < band.cross1 + GAP / 2)
  if (row === -1) row = dockGeometry.bands.length
  const band = dockGeometry.bands[row]
  if (band === undefined) return { kind: 'dock', dock, row: without.docks[dock].length, index: 0 }
  const main = axis === 'y' ? py : px
  const before = band.items.filter((item) => (from === 'end' ? item.main > main : item.main < main))
  // Bands skip rows that were empty or absent; map back to the layout's own row and index.
  const rowIndex = without.docks[dock].findIndex((ids) => ids.includes(band.items[0]?.id ?? ''))
  if (rowIndex === -1) return { kind: 'dock', dock, row, index: before.length }
  const ids = without.docks[dock][rowIndex]!
  const last = before.at(-1)
  return { kind: 'dock', dock, row: rowIndex, index: last === undefined ? 0 : ids.indexOf(last.id) + 1 }
}
