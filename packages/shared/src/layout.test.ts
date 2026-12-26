import { describe, expect, it } from 'vitest'
import {
  type DockId,
  dropTarget,
  emptyDocks,
  ITEM_SIZE_PX,
  type LayoutRect,
  layoutGeometry,
  placeItem,
  resizeItem,
  type Stage,
  type StageLayout,
} from './layout.js'

/** A 1000 × 600 stage, 8px from the edge and between items, every item a 40px square. */
const stage = (change: Partial<Stage> = {}): Stage => ({
  width: 1000,
  height: 600,
  edge: 8,
  gap: 8,
  measure: () => ({ w: 40, h: 40 }),
  ...change,
})

const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`)

const layout = (docks: Partial<Record<DockId, string[][]>>): StageLayout => ({
  docks: { ...emptyDocks(), ...docks },
  floating: {},
  hidden: [],
  sizes: {},
})

const shown = (geometry: ReturnType<typeof layoutGeometry>, items: readonly string[]) =>
  items.filter((id) => geometry.rects.has(id))

describe('dock geometry', () => {
  it('lets a corner reach past half its edge while the opposite corner leaves room', () => {
    // 8 buttons need 376px of the 584px edge; the bottom corner's 2 need 88.
    const geometry = layoutGeometry(layout({ tr: [ids('a', 8)], br: [ids('b', 2)] }), stage())
    expect(geometry.docks.tr.overflow).toEqual([])
    expect(geometry.rects.get('a8')).toEqual({ x: 952, y: 344, w: 40, h: 40 })
    expect(geometry.rects.get('b1')).toEqual({ x: 952, y: 552, w: 40, h: 40 })
  })

  it('splits a crowded edge between its corners, keeps the centre a slot, and regrows the top', () => {
    // 10 buttons in each corner can't share 584px. Each keeps half of what's left after the right
    // centre dock's reserved slot (40 + 2 × 8): 260px, so 4 buttons and an overflow button. Then
    // the top corner takes back what the bottom one leaves unused: 5 buttons and its overflow.
    const tr = ids('a', 10)
    const br = ids('b', 10)
    const geometry = layoutGeometry(layout({ tr: [tr], br: [br], r: [['c1']] }), stage())
    expect(shown(geometry, tr)).toEqual(ids('a', 5))
    expect(geometry.docks.tr.overflowAt).toEqual({ x: 952, y: 248, w: 40, h: 40 })
    expect(shown(geometry, br)).toEqual(ids('b', 4))
    expect(geometry.docks.br.overflowAt).toEqual({ x: 952, y: 360, w: 40, h: 40 })
    // The centre's one item sits in the slot between them.
    expect(geometry.rects.get('c1')).toEqual({ x: 952, y: 296, w: 40, h: 40 })
  })

  it('shrinks an edge centre to one slot, its overflow button, while a corner beside it overflows', () => {
    const geometry = layoutGeometry(
      layout({ tr: [ids('a', 10)], br: [ids('b', 10)], r: [['c1', 'c2']] }),
      stage(),
    )
    expect(shown(geometry, ['c1', 'c2'])).toEqual([])
    expect(geometry.docks.r.overflow).toEqual(['c1', 'c2'])
    expect(geometry.docks.r.overflowAt).toEqual({ x: 952, y: 296, w: 40, h: 40 })
  })

  it('holds a row of mixed sizes against its screen edge', () => {
    const sized = { b1: { w: 32, h: 32 }, b2: { w: 56, h: 56 } }
    const geometry = layoutGeometry(
      layout({ br: [['b1', 'b2']], bl: [['c1', 'c2']] }),
      stage({ measure: (id) => sized[id as keyof typeof sized] ?? { w: 32, h: 32 } }),
    )
    // The bottom-right dock fills upward from the corner.
    expect(geometry.rects.get('b1')).toEqual({ x: 960, y: 560, w: 32, h: 32 })
    expect(geometry.rects.get('b2')).toEqual({ x: 936, y: 496, w: 56, h: 56 })
    expect(geometry.rects.get('c1')?.x).toBe(8)
  })

  it('leaves items where their owner draws them until their spot or size changes', () => {
    // The owner draws the top-right column 10px apart, which the layout would space 8px.
    const drawn = new Map<string, LayoutRect>(
      ['a1', 'a2', 'a3'].map((id, i) => [id, { x: 950, y: 10 + i * 50, w: 40, h: 40 }]),
    )
    const defaults = layout({ tr: [['a1', 'a2', 'a3', 'c1']] })
    const owners = { defaults, drawn: (id: string) => drawn.get(id) ?? null }
    const untouched = layoutGeometry(defaults, stage({ owners }))
    expect(untouched.rects.get('a2')).toEqual(drawn.get('a2'))
    // Our own item follows the owner's column, a gap below its last button.
    expect(untouched.rects.get('c1')).toEqual({ x: 950, y: 158, w: 40, h: 40 })

    const moved = layoutGeometry(
      placeItem(defaults, 'a2', { kind: 'dock', dock: 'bl', row: 0, index: 0 }, stage()),
      stage({ owners }),
    )
    expect([...moved.untouched]).toEqual(['a1'])
    expect(moved.rects.get('a3')).toEqual({ x: 950, y: 58, w: 40, h: 40 })
  })

  it('stacks the bottom dock’s rows past a strip something else covers', () => {
    // The strip is 60 to 120px above the bottom edge: the first row fits under it, the second starts
    // a gap past it, and the third stacks on the second.
    const rows = [['a1'], ['b1'], ['c1']]
    const geometry = layoutGeometry(layout({ b: rows }), stage({ taken: { near: 60, far: 120 } }))
    expect(['a1', 'b1', 'c1'].map((id) => geometry.rects.get(id)?.y)).toEqual([552, 432, 384])
  })

  it('stacks the bottom dock’s rows over that strip when clearing it would push one off the top', () => {
    // Past the strip the third row would start at y -16 on a stage this short.
    const rows = [['a1'], ['b1'], ['c1']]
    const short = stage({ height: 200, taken: { near: 60, far: 120 } })
    const geometry = layoutGeometry(layout({ b: rows }), short)
    expect(['a1', 'b1', 'c1'].map((id) => geometry.rects.get(id)?.y)).toEqual([152, 104, 56])
    expect(geometry.clear).toBe(false)
  })
})

describe('an item that must stay on screen', () => {
  // A phone's bottom edge, with a 56px button in each corner: the bottom dock gets what's between
  // them less the edges and gaps, 144px less than the screen. Paint is 5 times as wide as it's tall.
  const phone = (width: number, change: Partial<Stage> = {}): Stage => ({
    width,
    height: 844,
    edge: 8,
    gap: 8,
    stays: (id) => id === 'paint',
    measure: (id, { sizes }) => {
      const h = ITEM_SIZE_PX[sizes[id] ?? 'l']
      return { w: id === 'paint' ? 5 * h : h, h }
    },
    ...change,
  })
  const chosen = (row: string[]): StageLayout =>
    resizeItem(layout({ bl: [['settings']], br: [['menu']], b: [row] }), 'paint', 'l')

  it.each([
    { room: 'its chosen size', width: 424, w: 280 },
    { room: 'only medium', width: 423, w: 200 },
    { room: 'only small', width: 343, w: 160 },
    { room: 'no size', width: 300, w: 160 },
  ])('is drawn at the largest size that fits, with room for $room', ({ width, w }) => {
    const geometry = layoutGeometry(chosen(['paint']), phone(width))
    expect(geometry.rects.get('paint')).toMatchObject({ w })
    expect(geometry.docks.b.overflow).toEqual([])
  })

  it('sends its neighbours to the overflow menu, wherever it sits in the row', () => {
    // 256px: medium Paint, a gap and the overflow button need 248.
    const geometry = layoutGeometry(chosen(['a', 'paint', 'b']), phone(400))
    expect(geometry.rects.get('paint')).toMatchObject({ x: 76, w: 200 })
    expect(geometry.docks.b.overflow).toEqual(['a', 'b'])
    expect(geometry.docks.b.overflowAt).toMatchObject({ x: 284, w: 40 })
  })

  it('grows back only with a gap to spare, so a changing width never flips its size', () => {
    const at = (width: number, shrunk = {}) =>
      layoutGeometry(chosen(['paint']), phone(width, { shrunk })).shrunk
    expect(at(424)).toEqual({})
    expect(at(424, { paint: 'm' })).toEqual({ paint: 'm' })
    expect(at(432, { paint: 'm' })).toEqual({})
    // The size it's drawn at now needs no spare room.
    expect(at(344, { paint: 'm' })).toEqual({ paint: 'm' })
  })
})

describe('placing and dropping', () => {
  const base = layout({ tr: [['a1', 'a2', 'a3']], bl: [['b1']] })

  it('puts an item into a dock row, a new row, a floating spot, or the hidden items', () => {
    const into = placeItem(base, 'b1', { kind: 'dock', dock: 'tr', row: 0, index: 1 }, stage())
    expect(into.docks.tr).toEqual([['a1', 'b1', 'a2', 'a3']])
    expect(into.docks.bl).toEqual([])

    const row = placeItem(base, 'a1', { kind: 'dock', dock: 'tr', row: 1, index: 0 }, stage())
    expect(row.docks.tr).toEqual([['a2', 'a3'], ['a1']])

    // Floating keeps its distance from the nearest corner: here the bottom right.
    const float = placeItem(base, 'a1', { kind: 'float', x: 800, y: 400 }, stage())
    expect(float.floating.a1).toEqual({ corner: 'br', dx: 160, dy: 160 })
    expect(layoutGeometry(float, stage({ width: 1200 })).rects.get('a1')).toEqual({
      x: 1000,
      y: 400,
      w: 40,
      h: 40,
    })

    const hidden = placeItem(base, 'a3', { kind: 'hidden' }, stage())
    expect(hidden.hidden).toEqual(['a3'])
    expect(hidden.docks.tr).toEqual([['a1', 'a2']])
  })

  it('drops between the dock items the pointer falls between', () => {
    // a1 and a2 are centred at y 28 and 76 once b1 is lifted out; the pointer is between them.
    const target = dropTarget(base, 'b1', stage(), { x: 970, y: 60 }, { x: 950, y: 40 })
    expect(target).toEqual({ kind: 'dock', dock: 'tr', row: 0, index: 1 })
  })

  it('starts a new row past a dock’s last one', () => {
    const target = dropTarget(base, 'b1', stage(), { x: 925, y: 60 }, { x: 905, y: 40 })
    expect(target).toEqual({ kind: 'dock', dock: 'tr', row: 1, index: 0 })
  })

  it('floats a drop away from every dock, snapped to the gap from its nearest corner', () => {
    const target = dropTarget(base, 'b1', stage(), { x: 323, y: 221 }, { x: 303, y: 201 })
    expect(target).toEqual({ kind: 'float', x: 304, y: 200 })
    const right = dropTarget(base, 'b1', stage(), { x: 723, y: 421 }, { x: 703, y: 401 })
    // 257px from the right edge and 159px from the bottom snap to 256 and 160.
    expect(right).toEqual({ kind: 'float', x: 704, y: 400 })
  })
})
