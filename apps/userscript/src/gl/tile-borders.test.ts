import { WORLD_TILES } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { tileGrid } from './tile-borders.js'

const BUFFER_HEIGHT = 900

/** One tile as Wplace drew it: its coordinates and its on-screen square, in device pixels. */
const quad = (tileX: number, tileY: number, x: number, y: number, size: number) => ({
  tile: { x: tileX, y: tileY },
  x,
  y,
  width: size,
  height: size,
})

describe('the tile grid', () => {
  it('puts an edge on every side of every tile Wplace drew', () => {
    const grid = tileGrid([quad(1000, 700, -130.5, 260, 400)], BUFFER_HEIGHT)
    expect(grid).toEqual({ size: 400, originX: 269.5, originY: 260, top: 0, bottom: BUFFER_HEIGHT })
  })

  it("stops at the world's top edge, with nothing drawn above it", () => {
    const grid = tileGrid([quad(1000, 0, 0, 300, 400)], BUFFER_HEIGHT)
    expect(grid?.top).toBe(300)
    expect(grid?.bottom).toBe(BUFFER_HEIGHT)
  })

  it("stops at the world's bottom edge, with nothing drawn below it", () => {
    const grid = tileGrid([quad(1000, WORLD_TILES - 1, 0, 100, 400)], BUFFER_HEIGHT)
    expect(grid?.top).toBe(0)
    expect(grid?.bottom).toBe(500)
  })

  it('draws nothing while Wplace draws no tiles', () => {
    expect(tileGrid([], BUFFER_HEIGHT)).toBeNull()
  })
})
