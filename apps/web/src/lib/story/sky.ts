import type { Cell } from '../demo/artwork.js'

/**
 * The sky's quarter of a million cells, drawn at any zoom without visiting all of them.
 *
 * Close up, a chunk index hands the renderer only the cells on screen. Far out, cells shrink below
 * a device pixel and drawing them one by one would alias and crawl, so the sky draws from a
 * pyramid of tiles instead, the way Ditherette's preview draws a large image (as Photoshop and
 * Paint.NET do): level 0 holds one pixel per cell, each level above halves the resolution with a
 * box filter, and the renderer picks the smallest level that still has a pixel for every CSS
 * pixel, then lets the browser smooth it down the rest of the way. A tile pixel's colour is the
 * average of the template colours under it, as the userscript's overlay shader averages a
 * fragment's footprint below 1:1. Its alpha counts cells against one side of the pixel rather
 * than its area, brightened, so a star far smaller than a pixel still shows as a point, as stars do in a night
 * sky; averaging the area would fade a galaxy of sparse stars to nothing.
 */

/** Cells per chunk side, and pixels per tile side: a level-0 tile is one chunk. */
const SIZE = 128
/** How many tiles may be built in one frame, by the cells they read; the rest come from coarser levels meanwhile. */
const BUILD_BUDGET = 60_000
/** How brightly a star smaller than a tile pixel shows, as cells per side of the pixel. */
const POINT_GAIN = 3
/** Tiles kept, oldest dropped first: enough to cover the largest screen at any level. */
const MAX_TILES = 640

export interface View {
  /** CSS pixels per cell. */
  readonly cs: number
  /** Where cell (0, 0)'s top-left corner lands, in CSS pixels. */
  readonly ox: number
  readonly oy: number
  readonly width: number
  readonly height: number
}

const chunkKey = (cx: number, cy: number) => `${cx},${cy}`

const rgbCache = new Map<string, readonly [number, number, number]>()
const rgbOf = (hex: string) => {
  const cached = rgbCache.get(hex)
  if (cached) return cached
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16)
  const rgb = [channel(1), channel(3), channel(5)] as const
  rgbCache.set(hex, rgb)
  return rgb
}

export class Sky {
  private readonly chunks = new Map<string, number[]>()
  private readonly tiles = new Map<string, ImageBitmap>()
  /** The colour filter the tiles were built with. */
  private filter = ''

  /** `cells` is read live: the caller replaces cells in place as they are painted. */
  constructor(private readonly cells: readonly Cell[]) {
    cells.forEach((cell, index) => {
      const key = chunkKey(Math.floor(cell.x / SIZE), Math.floor(cell.y / SIZE))
      const chunk = this.chunks.get(key)
      if (chunk) chunk.push(index)
      else this.chunks.set(key, [index])
    })
  }

  /** The cells inside a world rect, in cells. */
  within(x0: number, y0: number, x1: number, y1: number): Cell[] {
    const found: Cell[] = []
    for (let cy = Math.floor(y0 / SIZE); cy <= Math.floor(y1 / SIZE); cy++) {
      for (let cx = Math.floor(x0 / SIZE); cx <= Math.floor(x1 / SIZE); cx++) {
        for (const index of this.chunks.get(chunkKey(cx, cy)) ?? []) {
          const cell = this.cells[index]
          if (cell && cell.x >= x0 && cell.x < x1 && cell.y >= y0 && cell.y < y1) found.push(cell)
        }
      }
    }
    return found
  }

  /** How many cells a tile at `level` reads to build. */
  private load(level: number, tx: number, ty: number): number {
    const per = 1 << level
    let count = 0
    for (let cy = ty * per; cy < (ty + 1) * per; cy++) {
      for (let cx = tx * per; cx < (tx + 1) * per; cx++) {
        count += this.chunks.get(chunkKey(cx, cy))?.length ?? 0
      }
    }
    return count
  }

  /** Box-filter the cells under one tile: each pixel averages the colours under it. */
  private build(level: number, tx: number, ty: number, shown: (cell: Cell) => boolean) {
    const per = 1 << level

    const sums = new Float32Array(SIZE * SIZE * 4)
    const left = tx * SIZE * per
    const top = ty * SIZE * per
    for (let cy = ty * per; cy < (ty + 1) * per; cy++) {
      for (let cx = tx * per; cx < (tx + 1) * per; cx++) {
        for (const index of this.chunks.get(chunkKey(cx, cy)) ?? []) {
          const cell = this.cells[index]
          if (!cell || !shown(cell)) continue
          const at = (((cell.y - top) >> level) * SIZE + ((cell.x - left) >> level)) * 4
          const [r, g, b] = rgbOf(cell.colour)
          sums[at] = (sums[at] ?? 0) + r
          sums[at + 1] = (sums[at + 1] ?? 0) + g
          sums[at + 2] = (sums[at + 2] ?? 0) + b
          sums[at + 3] = (sums[at + 3] ?? 0) + 1
        }
      }
    }
    const image = new ImageData(SIZE, SIZE)
    for (let at = 0; at < sums.length; at += 4) {
      const count = sums[at + 3] ?? 0
      if (count === 0) continue
      image.data[at] = (sums[at] ?? 0) / count
      image.data[at + 1] = (sums[at + 1] ?? 0) / count
      image.data[at + 2] = (sums[at + 2] ?? 0) / count
      image.data[at + 3] = (Math.min(1, (POINT_GAIN * count) / per) * 255) | 0
    }
    const tile = new OffscreenCanvas(SIZE, SIZE)
    tile.getContext('2d')?.putImageData(image, 0, 0)
    return tile.transferToImageBitmap()
  }

  private remember(key: string, tile: ImageBitmap) {
    this.tiles.set(key, tile)
    if (this.tiles.size <= MAX_TILES) return
    const oldest = this.tiles.keys().next().value
    if (oldest === undefined) return
    this.tiles.get(oldest)?.close()
    this.tiles.delete(oldest)
  }

  /**
   * Draw the sky from the pyramid. `filter` names the colour filter `shown` applies, so tiles are
   * rebuilt when it changes. Returns whether every tile was ready; a frame that ran out of building
   * budget drew coarser stand-ins for the rest, so it should be drawn again.
   */
  drawFar(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    view: View,
    shown: (cell: Cell) => boolean,
    filter: string,
  ): boolean {
    if (filter !== this.filter) {
      for (const tile of this.tiles.values()) tile.close()
      this.tiles.clear()
      this.filter = filter
    }
    // CSS pixels per cell, and the smallest level with a pixel for each of them. Matching CSS
    // rather than device pixels keeps a full screen of tiles to a quarter on high-density
    // displays; this far out, the softer result is invisible.
    const target = view.cs
    const level = Math.max(0, Math.floor(Math.log2(1 / target)))
    const span = SIZE << level
    const x0 = Math.floor(-view.ox / view.cs / span)
    const y0 = Math.floor(-view.oy / view.cs / span)
    const x1 = Math.floor((view.width - view.ox) / view.cs / span)
    const y1 = Math.floor((view.height - view.oy) / view.cs / span)
    ctx.imageSmoothingEnabled = target < 1 / (1 << level)
    ctx.imageSmoothingQuality = 'medium'
    let budget = BUILD_BUDGET
    let complete = true
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const key = `${level}:${tx}:${ty}`
        let tile = this.tiles.get(key)
        if (!tile && budget > 0) {
          budget -= this.load(level, tx, ty)
          tile = this.build(level, tx, ty, shown)
          this.remember(key, tile)
        }
        const size = span * view.cs
        const x = view.ox + tx * span * view.cs
        const y = view.oy + ty * span * view.cs
        if (tile) {
          ctx.drawImage(tile, x, y, size, size)
          continue
        }
        complete = false
        // Not built yet: stretch the part of a coarser tile that covers it.
        for (let up = 1; up <= 3; up++) {
          const parent = this.tiles.get(`${level + up}:${tx >> up}:${ty >> up}`)
          if (!parent) continue
          const part = SIZE >> up
          ctx.drawImage(
            parent,
            (tx - ((tx >> up) << up)) * part,
            (ty - ((ty >> up) << up)) * part,
            part,
            part,
            x,
            y,
            size,
            size,
          )
          break
        }
      }
    }
    ctx.imageSmoothingEnabled = true
    return complete
  }
}
