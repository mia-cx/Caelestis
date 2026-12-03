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
export const TILE_SIZE = 128
const SIZE = TILE_SIZE
/** How many tiles may be built in one frame, by the cells they read; the rest come from coarser levels meanwhile. */
const BUILD_BUDGET = 60_000
/** How brightly a star smaller than a tile pixel shows, as cells per side of the pixel. */
const POINT_GAIN = 3
/** The largest screen the sky keeps a full view of, in CSS pixels: 8K. */
const LARGEST_SCREEN = { width: 7680, height: 4320 }
/**
 * Tiles kept, the least recently drawn dropped first: as many as the largest screen shows at once.
 * A level's tiles are never smaller on screen than half their size, so a tile on screen is never
 * dropped and rebuilt.
 */
const MAX_TILES =
  (Math.ceil(LARGEST_SCREEN.width / (SIZE / 2)) + 1) *
  (Math.ceil(LARGEST_SCREEN.height / (SIZE / 2)) + 1)
/**
 * The levels shipped as PNGs (`routes/sky`), built when the site is: the far ones, whose tiles each
 * read a whole region of stars. Closer levels read a few chunks a tile and build fast enough here.
 */
export const PRERENDERED_LEVELS: readonly number[] = [2, 3]
/** The coarsest shipped level: loaded whole and kept, so a tile still on its way never shows a gap. */
const BACKDROP = Math.max(...PRERENDERED_LEVELS)

/** Where a prerendered tile is served: the sky's version, then its level and position. */
export type TileUrl = (version: string, level: number, x: number, y: number) => string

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
  /** Built tiles, least recently drawn first. */
  private readonly tiles = new Map<string, ImageBitmap>()
  /** The whole backdrop level, never dropped. */
  private readonly backdrop = new Map<string, ImageBitmap>()
  /** Prerendered tiles on their way, and those the server has none of: nothing there to draw. */
  private readonly loading = new Set<string>()
  private readonly empty = new Set<string>()
  /** Prerendered tiles that failed to load, built here instead. */
  private readonly failed = new Set<string>()
  /** Every shipped tile, by key: the shipped levels have one wherever there are stars, and nothing elsewhere. */
  private shipped: ReadonlySet<string> | undefined
  /** The colour filter the tiles were built with. */
  private filter = ''
  /**
   * A fingerprint of everything the tiles show: each cell's place and template colour, and how a
   * tile is drawn. Prerendered tiles are filed under it, so a changed sky never meets old tiles.
   */
  readonly version: string

  /**
   * `cells` is read live: the caller replaces cells in place as they are painted, which changes
   * only what was painted, never a template colour, so tiles stay valid. Pass `tileUrl` to load
   * the prerendered levels instead of building them.
   */
  constructor(
    private readonly cells: readonly Cell[],
    private readonly tileUrl?: TileUrl,
  ) {
    let hash = 2166136261 ^ SIZE ^ (POINT_GAIN << 8)
    cells.forEach((cell, index) => {
      const key = chunkKey(Math.floor(cell.x / SIZE), Math.floor(cell.y / SIZE))
      const chunk = this.chunks.get(key)
      if (chunk) chunk.push(index)
      else this.chunks.set(key, [index])
      for (const part of [cell.x, cell.y, Number.parseInt(cell.colour.slice(1), 16)]) {
        hash = Math.imul(hash ^ part, 16777619)
      }
    })
    this.version = (hash >>> 0).toString(36)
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

  /** Every tile at the prerendered levels with a star in it, for the build to write. */
  prerendered(): { level: number; x: number; y: number }[] {
    return PRERENDERED_LEVELS.flatMap((level) => {
      const tiles = new Set<string>()
      for (const key of this.chunks.keys()) {
        const [cx = 0, cy = 0] = key.split(',').map(Number)
        tiles.add(`${cx >> level},${cy >> level}`)
      }
      return [...tiles].map((tile) => {
        const [x = 0, y = 0] = tile.split(',').map(Number)
        return { level, x, y }
      })
    })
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

  /**
   * One tile's RGBA pixels, box-filtered from the cells under it: each pixel averages the colours
   * under it. The browser and the prerender build both draw tiles with this.
   */
  pixels(
    level: number,
    tx: number,
    ty: number,
    shown: (cell: Cell) => boolean = () => true,
  ): Uint8ClampedArray<ArrayBuffer> {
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
    const data = new Uint8ClampedArray(SIZE * SIZE * 4)
    for (let at = 0; at < sums.length; at += 4) {
      const count = sums[at + 3] ?? 0
      if (count === 0) continue
      data[at] = (sums[at] ?? 0) / count
      data[at + 1] = (sums[at + 1] ?? 0) / count
      data[at + 2] = (sums[at + 2] ?? 0) / count
      data[at + 3] = Math.min(1, (POINT_GAIN * count) / per) * 255
    }
    return data
  }

  private build(level: number, tx: number, ty: number, shown: (cell: Cell) => boolean) {
    const tile = new OffscreenCanvas(SIZE, SIZE)
    tile
      .getContext('2d')
      ?.putImageData(new ImageData(this.pixels(level, tx, ty, shown), SIZE), 0, 0)
    return tile.transferToImageBitmap()
  }

  /** Fetch a prerendered tile and decode it off the main thread; a missing one is empty sky. */
  private request(key: string, level: number, tx: number, ty: number, url: TileUrl) {
    this.loading.add(key)
    fetch(url(this.version, level, tx, ty))
      .then((response) =>
        response.ok ? response.blob().then((blob) => createImageBitmap(blob)) : null,
      )
      .then((bitmap) => {
        if (!bitmap) this.empty.add(key)
        else if (level === BACKDROP) this.backdrop.set(key, bitmap)
        else this.remember(key, bitmap)
      })
      // Offline or failed: build it here instead.
      .catch(() => this.failed.add(key))
      .finally(() => this.loading.delete(key))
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
    // The backdrop comes first and stays, so every gap has something coarse to show.
    if (this.tileUrl && this.shipped === undefined) {
      const shipped = this.prerendered()
      this.shipped = new Set(shipped.map(({ level, x, y }) => `${level}:${x}:${y}`))
      for (const { level, x, y } of shipped) {
        if (level === BACKDROP) this.request(`${level}:${x}:${y}`, level, x, y, this.tileUrl)
      }
    }
    // The backdrop shows every colour; with a filter on, only tiles built for it will do. A tile
    // drawn moves to the back of the queue, so the ones dropped are those off screen longest.
    const lookup = (key: string) => {
      const tile = this.tiles.get(key)
      if (tile) {
        this.tiles.delete(key)
        this.tiles.set(key, tile)
        return tile
      }
      return filter === '' ? this.backdrop.get(key) : undefined
    }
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
        let tile = lookup(key)
        if (this.empty.has(key)) continue
        // The far levels come prerendered, unless a colour filter changes what they show.
        const url =
          filter === '' && PRERENDERED_LEVELS.includes(level) && !this.failed.has(key)
            ? this.tileUrl
            : undefined
        // No stars there, so no tile was shipped and none will come: empty sky, drawn as is.
        if (!tile && url && !this.shipped?.has(key)) continue
        if (!tile && url) {
          if (!this.loading.has(key) && level !== BACKDROP) this.request(key, level, tx, ty, url)
        } else if (!tile && budget > 0) {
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
        // Not here yet: stretch the part of the nearest coarser tile that covers it.
        for (let up = 1; level + up <= Math.max(BACKDROP, level + 3); up++) {
          const parent = lookup(`${level + up}:${tx >> up}:${ty >> up}`)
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
