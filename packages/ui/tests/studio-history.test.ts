import { describe, expect, it } from 'vitest'
import { EDIT_BURST_MS, EditHistory } from '../src/studio/history.js'

/** A history over numbers, on a clock the test moves. */
const setup = () => {
  const clock = { now: 0 }
  const history = new EditHistory<number>(
    (left, right) => left === right,
    () => clock.now,
  )
  let value = 0
  const edit = (kind: string, next: number, after = 0) => {
    clock.now += after
    const before = value
    value = next
    history.remember(kind, before, value)
  }
  const travel = (direction: 'undo' | 'redo') => {
    const restored = history.travel(direction, value)
    if (restored !== undefined) value = restored
    return value
  }
  return { history, edit, travel }
}

describe('EditHistory', () => {
  it('undoes a burst of one kind as one step, and a new kind or a pause as the next', () => {
    const { history, edit, travel } = setup()
    // A slider drag: many changes of one kind, close together.
    edit('dither', 1)
    edit('dither', 2, 100)
    edit('dither', 3, 100)
    // A different kind right after is its own step.
    edit('origin', 4, 100)
    // The same kind again, but after a pause, is its own step too.
    edit('origin', 5, EDIT_BURST_MS)
    // An edit that changed nothing is no step.
    edit('scale', 5, 100)

    expect([travel('undo'), travel('undo'), travel('undo')]).toEqual([4, 3, 0])
    expect(history.canUndo).toBe(false)
    expect([travel('redo'), travel('redo'), travel('redo')]).toEqual([3, 4, 5])
    expect(history.canRedo).toBe(false)
  })

  it('starts a fresh step after undo, and drops what was undone once a new edit lands', () => {
    const { history, edit, travel } = setup()
    edit('dither', 1)
    edit('dither', 2, 100)
    travel('undo')
    // Still inside the burst window, but undo ended the burst.
    edit('dither', 7, 100)

    expect(history.canRedo).toBe(false)
    expect(travel('undo')).toBe(0)
  })
})
