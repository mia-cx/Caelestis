import { describe, expect, it } from 'vitest'
import { cssPerPixel, fromCanvas } from '../geo.ts'
import { arrange, badgeAt, DOTS_FROM, neighbour, placeBadges } from './badges.ts'
import type { Headquarters } from './types.ts'

const SIZE = { width: 1000, height: 800 }
const hq = (alliance: number, x: number, y: number, picture?: string): Headquarters => ({
  alliance,
  name: `Alliance ${alliance}`,
  at: [x, y],
  since: 0,
  picture,
})
const over = (x: number, y: number, zoom: number) => ({ ...fromCanvas(x, y), zoom })
const [X, Y] = [1_000_000, 900_000]

describe('headquarters badges', () => {
  it('show the most painted from the whole world in, and the crowded rest only closer', () => {
    const badges = arrange([
      { ...hq(1, X, Y, 'p'), pixels: 10 },
      { ...hq(2, X + 900, Y), pixels: 9_000 },
      { ...hq(3, X, Y + 500_000), pixels: 1 },
    ])
    const shown = (zoom: number) =>
      placeBadges(badges, over(X, Y, zoom), SIZE).map(
        (badge) => `${badge.dot ? 'dot' : 'badge'} ${badge.hq.alliance}`,
      )
    // On the other side of the world from the crowd, one that painted next to nothing shows too.
    expect(shown(1.5)).toEqual(['badge 2', 'badge 3'])
    expect(shown(DOTS_FROM - 0.1)).toEqual(['badge 2'])
    expect(shown(10)).toEqual(['badge 2', 'badge 1'])
  })

  it('show in every copy of the map in view, nearest the centre first', () => {
    const badges = arrange([hq(1, X, Y)])
    // The world is 512 px wide here, the window 1000.
    const placed = placeBadges(badges, over(X, Y, 0), SIZE)
    expect(placed.map(({ copy, x }) => [copy, x])).toEqual([
      [0, 500],
      [1, -12],
      [2, 1012],
    ])
  })

  it('never overlap, are all found where they are drawn, and once shown stay as you zoom in', () => {
    // A tight cluster: 60 headquarters within 1,500 canvas pixels.
    const all = Array.from({ length: 60 }, (_, i) =>
      hq(i + 1, X + ((i * 379) % 1500), Y + ((i * 811) % 1500), i % 3 ? undefined : 'p'),
    )
    const badges = arrange(all)
    const wide = { width: 100_000, height: 100_000 }
    let before = new Set<number>()
    for (let zoom = DOTS_FROM; zoom < 16; zoom += 0.25) {
      const placed = placeBadges(badges, over(X, Y, zoom), wide)
      for (const { hq, x, y } of placed)
        expect(badgeAt(placed, x, y)?.hq.alliance).toBe(hq.alliance)
      const full = placed.filter(({ dot }) => !dot)
      for (const [i, a] of full.entries())
        for (const b of full.slice(i + 1))
          expect(Math.abs(a.x - b.x) >= 38 || Math.abs(a.y - b.y) >= 47).toBe(true)
      const now = new Set(full.map((badge) => badge.hq.alliance))
      expect([...before].filter((id) => !now.has(id))).toEqual([])
      before = now
    }
    expect(before.size).toBe(60)
  })

  it('give a crowded spot to a picture, then to the older alliance, in any order', () => {
    const all = [hq(9, X, Y), hq(5, X + 1, Y, 'p'), hq(3, X, Y + 1), hq(7, X + 1, Y + 1, 'p')]
    for (const order of [all, all.toReversed()]) {
      const shown = placeBadges(arrange(order), over(X, Y, 9), SIZE).filter(({ dot }) => !dot)
      expect(shown.map((badge) => badge.hq.alliance)).toEqual([5])
    }
  })

  it('make room even where only the closest zoom tells them apart', () => {
    const badges = arrange([hq(1, X, Y), hq(2, X + 2, Y), hq(3, X + 3, Y)])
    const shown = (zoom: number) =>
      placeBadges(badges, over(X, Y, zoom), SIZE)
        .filter(({ dot }) => !dot)
        .map((badge) => badge.hq.alliance)
    // The second clears the first at zoom 16.5; the third, a pixel on, clears it only at 17.5.
    expect(shown(16)).toEqual([1])
    expect(shown(17)).toEqual([1, 2])
    expect(shown(18)).toEqual([1, 2, 3])
  })

  it('cross the date line with the map, and make room for each other over it', () => {
    const badges = arrange([hq(1, 2_047_900, Y), hq(2, 100, Y)])
    const far = placeBadges(badges, over(100, Y, 11), SIZE)
    expect(far.map(({ x, dot }) => [x, dot])).toEqual([
      [Math.round(500 - 200 * cssPerPixel(11)), false],
      [500, false],
    ])
    const near = placeBadges(badges, over(100, Y, 8), SIZE)
    expect(near.filter(({ dot }) => !dot)).toHaveLength(1)
  })

  it('are found by a pointer on their picture or pointer, and by the arrow keys', () => {
    const placed = placeBadges(arrange([hq(1, X, Y), hq(2, X + 200, Y)]), over(X, Y, 11), SIZE)
    expect(badgeAt(placed, 500, 380)?.hq.alliance).toBe(1)
    expect(badgeAt(placed, 500, 410)).toBeUndefined()
    const [first, second] = [1, 2].map((id) => placed.find((badge) => badge.hq.alliance === id))
    if (!first || !second) throw new Error('Both are in view')
    expect(neighbour(placed, first, 1, 0)).toBe(second)
    expect(neighbour(placed, first, -1, 0)).toBeUndefined()
  })
})
