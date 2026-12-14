import { canvasPixelToLatLng, TILE_SIZE, WORLD_TILES } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { cameraQuad, tileGrid } from './tile-borders.js'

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
    const grid = tileGrid(quad(1000, 700, -130.5, 260, 400), BUFFER_HEIGHT)
    expect(grid).toEqual({ size: 400, originX: 269.5, originY: 260, top: 0, bottom: BUFFER_HEIGHT })
  })

  it("stops at the world's top edge, with nothing drawn above it", () => {
    const grid = tileGrid(quad(1000, 0, 0, 300, 400), BUFFER_HEIGHT)
    expect(grid?.top).toBe(300)
    expect(grid?.bottom).toBe(BUFFER_HEIGHT)
  })

  it("stops at the world's bottom edge, with nothing drawn below it", () => {
    const grid = tileGrid(quad(1000, WORLD_TILES - 1, 0, 100, 400), BUFFER_HEIGHT)
    expect(grid?.top).toBe(0)
    expect(grid?.bottom).toBe(500)
  })
})

/** MapLibre's world is 512 CSS pixels across at zoom 0. */
const WORLD_CSS_AT_ZOOM_0 = 512
const CSS_WIDTH = 1280
const CSS_HEIGHT = 700
const DEVICE_SCALE = 2

const mercator = (lng: number, lat: number): readonly [number, number] => {
  const sin = Math.sin((lat * Math.PI) / 180)
  return [(lng + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)]
}

/**
 * A map camera as MapLibre projects it, unrotated, looking at the middle of canvas pixel `centre`.
 * `lean` tilts its x axis, as a rotated map's projection would.
 */
const camera = (centre: { x: number; y: number }, zoom: number, lean = 0) => {
  const at = canvasPixelToLatLng(centre)
  const [centreX, centreY] = mercator(at.lng, at.lat)
  const world = WORLD_CSS_AT_ZOOM_0 * 2 ** zoom
  return {
    getCanvas: () => ({ width: CSS_WIDTH * DEVICE_SCALE, clientWidth: CSS_WIDTH }),
    getCenter: () => at,
    project: ([lng, lat]: [number, number]) => {
      const [x, y] = mercator(lng, lat)
      const dx = (x - centreX) * world
      return { x: CSS_WIDTH / 2 + dx, y: CSS_HEIGHT / 2 + (y - centreY) * world + dx * lean }
    },
  }
}

describe('the tile grid past where Wplace stops drawing tiles', () => {
  it("places the tile under the map's centre from the camera, in device pixels", () => {
    // Zoom 10 is one level out from the canvas's own zoom: a tile is 256 CSS pixels across.
    const centre = { x: 1052.5 * TILE_SIZE, y: 673.5 * TILE_SIZE }
    const tile = cameraQuad(camera(centre, 10))
    expect(tile?.tile).toEqual({ x: 1052, y: 673 })
    expect(tile?.width).toBeCloseTo(512, 6)
    expect(tile?.height).toBeCloseTo(512, 6)
    expect(tile?.x).toBeCloseTo(CSS_WIDTH - 256, 6)
    expect(tile?.y).toBeCloseTo(CSS_HEIGHT - 256, 6)
  })

  it('keeps edges in the same places on the world as the map zooms out', () => {
    const centre = { x: 1052.25 * TILE_SIZE, y: 673.75 * TILE_SIZE }
    const near = cameraQuad(camera(centre, 10))
    const far = cameraQuad(camera(centre, 8))
    // The centre sits a quarter tile right of one edge and a quarter tile above another.
    for (const tile of [near, far]) {
      if (tile === null) throw new Error('no tile')
      expect(CSS_WIDTH - tile.x).toBeCloseTo(tile.width / 4, 6)
      expect(tile.y + tile.height - CSS_HEIGHT).toBeCloseTo(tile.height / 4, 6)
    }
    expect(far?.width).toBeCloseTo((near?.width ?? 0) / 4, 6)
  })

  it('draws nothing while the map is rotated', () => {
    expect(cameraQuad(camera({ x: 1052.5 * TILE_SIZE, y: 673.5 * TILE_SIZE }, 10, 0.1))).toBeNull()
  })
})
