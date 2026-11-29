import { describe, expect, it } from 'vitest'
import { reachGroups } from './capture-groups.js'

/** A horizontal run of pixels on row 0, from `from` up to but not including `to`. */
const row = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, at) => ({ x: from + at, y: 0 }))

/** The team holds every pixel left of x = 0. */
const held = (x: number) => x < 0

describe('reachGroups', () => {
  it('groups painters by how many drafts lie between theirs and the territory', () => {
    const drafts = new Map([
      ['far', row(6, 9)],
      ['near', row(0, 3)],
      ['also-near', [{ x: 0, y: 1 }]],
      ['middle', row(3, 6)],
    ])
    expect(reachGroups(drafts, held)).toEqual([['near', 'also-near'], ['middle'], ['far']])
  })

  it('reaches only across edges, and over a pixel both drafted', () => {
    const drafts = new Map([
      ['near', row(0, 2)],
      ['corner', [{ x: 2, y: 1 }]],
      ['overlap', [{ x: 1, y: 0 }]],
    ])
    expect(reachGroups(drafts, held)).toEqual([['near'], ['overlap']])
  })

  it('carries the fill on only through the pieces of a draft that reach it', () => {
    // `near` drafts at the border and also a mark far out, cut off from the rest; `beyond` drafts
    // beside that mark, which `near`'s Paint can't place.
    const drafts = new Map([
      ['near', [...row(0, 2), { x: 10, y: 0 }]],
      ['beyond', row(11, 13)],
    ])
    expect(reachGroups(drafts, held)).toEqual([['near']])
  })

  it('leaves out a painter whose draft reaches nothing, or who drafted nothing', () => {
    const drafts = new Map([
      ['near', row(0, 1)],
      ['island', row(10, 12)],
      ['empty', []],
    ])
    expect(reachGroups(drafts, held)).toEqual([['near']])
  })
})
