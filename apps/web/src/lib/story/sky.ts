import { WPLACE_PALETTE } from '@caelestis/shared'
import type { Cell } from '../demo/artwork.js'
import { snap } from '../demo/render.js'
import {
  CHUNK,
  deepStars,
  deepTile,
  nebulaeIn,
  nebulaTile,
  noiseAt,
  rgbOf,
  type Sink,
  UNIVERSE,
  UNIVERSE_DESCRIPTION,
} from './universe.js'

/**
 * The sky, drawn at any zoom without visiting all of it: the home galaxy's quarter of a million
 * stored cells, and deep space around it, generated from its description (`universe.ts`).
 *
 * Close up, a chunk index hands the renderer only the cells on screen; deep chunks are generated
 * as they come into view and kept a while. Far out, cells shrink below a device pixel and drawing
 * them one by one would alias and crawl, so the sky draws from a pyramid of tiles instead, the way
 * Ditherette's preview draws a large image (as Photoshop and Paint.NET do): level 0 holds one
 * pixel per cell, each level above halves the resolution with a box filter, and the renderer picks
 * the coarsest level whose pixels are no larger than a device pixel and draws it
 * nearest-neighbour. A tile pixel averages the template colours under it, as the userscript's
 * overlay shader averages a fragment's footprint below 1:1. A star's brightness counts cells
 * against one side of the pixel rather than its area, brightened, so a star far smaller than a
 * pixel still shows as a point, as stars do in a night sky; averaging the area would fade a galaxy
 * of sparse stars to nothing. A nebula is diffuse, so its cells count against the pixel's area and
 * it keeps its brightness at every zoom. Then the tile becomes pixel art: brightness sets each
 * pixel's chance to be there, and its colour snaps to the palette (`finish`).
 */

/** Cells per chunk side, and pixels per tile side: a level-0 tile is one chunk. */
export const TILE_SIZE = CHUNK
const SIZE = TILE_SIZE
/** How long one frame may spend building tiles; the rest come from coarser levels meanwhile. */
const BUILD_MS = 4
/** How many levels each way are made ready around the view, for a zoom to find them in. */
const READY_AHEAD = 3
/** How brightly a star smaller than a tile pixel shows, as cells per side of the pixel. */
export const POINT_GAIN = 3
/**
 * How tiles turn sums into pixels, folded into the sky's version: change it whenever that drawing
 * changes, so no visitor is served a prerendered tile drawn the old way.
 */
const TILE_FORMAT = 4
/** Deep chunks kept for drawing close up, the least recently used dropped first. */
const DEEP_CHUNKS = 512
/**
 * The levels shipped as PNGs (`routes/sky`), built when the site is: every tile with home stars
 * in it, whose cells would take the page too long to read, and from `WHOLE_LEVELS` up every tile
 * in the universe, so a far view arrives over the network rather than building tile by tile.
 * Finer levels of deep space would be too many files to ship; they build in the page.
 */
export const PRERENDERED_LEVELS: readonly number[] = [2, 3, 4, 5, 6, 7, 8]
const WHOLE_LEVELS = 5
/** The coarsest shipped level, covering the universe: loaded whole and kept, so no gap ever shows. */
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

/** A rectangle of the canvas, in CSS pixels. */
export interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const chunkKey = (cx: number, cy: number) => `${cx},${cy}`

/** Whether the colour filter shows a colour, asked once per colour. */
function visibility(shown: (cell: Cell) => boolean) {
  const known = new Map<string, boolean>()
  return (colour: string) => {
    let seen = known.get(colour)
    if (seen === undefined) {
      seen = shown({ x: 0, y: 0, colour, painted: colour })
      known.set(colour, seen)
    }
    return seen
  }
}

export class Sky {
  /** Home cell indices by chunk, on a grid over the chunks holding home cells. */
  private readonly home: (number[] | undefined)[]
  private readonly homeLeft: number
  private readonly homeTop: number
  private readonly homeColumns: number
  private readonly homeRows: number
  /** Deep chunks' cells, least recently used first. */
  private readonly deep = new Map<string, Cell[]>()
  /** Built tiles, least recently drawn first. */
  private readonly tiles = new Map<string, ImageBitmap>()
  /** How many tiles to keep: enough for the screen at every level drawn lately. */
  private capacity = 0
  /** The whole backdrop level, never dropped. */
  private readonly backdrop = new Map<string, ImageBitmap>()
  /** Prerendered tiles on their way. */
  private readonly loading = new Set<string>()
  /** Prerendered tiles that failed to load, built here instead. */
  private readonly failed = new Set<string>()
  /** Every shipped tile, by key. */
  private shipped: ReadonlySet<string> | undefined
  /** The colour filter the tiles were built with. */
  private filter = ''
  /** Tiles drawn with an earlier colour filter, standing in until the view's new ones are in. */
  private readonly stale = new Map<string, ImageBitmap>()
  /** The tile being built a step at a time across frames, if one is unfinished. */
  private building:
    | { readonly key: string; readonly steps: Generator<void, Uint8ClampedArray<ArrayBuffer>> }
    | undefined
  /**
   * The far level last drawn whole, and the colour filter and zoom it was drawn with; a level other
   * than it, a filter, or a zoom that leaves tiles missing waits to swap in at once.
   */
  private shownLevel = -1
  private shownFilter = ''
  private shownZoom = 0
  /** Whether the last far view had all its tiles, and how many times one has since loading. */
  private wasReady = true
  private completions = 0
  /**
   * A fingerprint of everything the tiles show: each home cell's place and template colour, deep
   * space's description, and how a tile is drawn. Prerendered tiles are filed under it, so a
   * changed sky never meets old tiles.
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
    let left = Number.POSITIVE_INFINITY
    let top = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    let bottom = Number.NEGATIVE_INFINITY
    for (const cell of cells) {
      left = Math.min(left, Math.floor(cell.x / SIZE))
      top = Math.min(top, Math.floor(cell.y / SIZE))
      right = Math.max(right, Math.floor(cell.x / SIZE))
      bottom = Math.max(bottom, Math.floor(cell.y / SIZE))
    }
    this.homeLeft = cells.length ? left : 0
    this.homeTop = cells.length ? top : 0
    this.homeColumns = cells.length ? right - left + 1 : 0
    this.homeRows = cells.length ? bottom - top + 1 : 0
    this.home = new Array(this.homeColumns * this.homeRows)
    let hash = 2166136261 ^ SIZE ^ (POINT_GAIN << 8) ^ (TILE_FORMAT << 16)
    cells.forEach((cell, index) => {
      const at = this.homeAt(Math.floor(cell.x / SIZE), Math.floor(cell.y / SIZE))
      const chunk = this.home[at]
      if (chunk) chunk.push(index)
      else this.home[at] = [index]
      for (const part of [cell.x, cell.y, Number.parseInt(cell.colour.slice(1), 16)]) {
        hash = Math.imul(hash ^ part, 16777619)
      }
    })
    for (let at = 0; at < UNIVERSE_DESCRIPTION.length; at++) {
      hash = Math.imul(hash ^ UNIVERSE_DESCRIPTION.charCodeAt(at), 16777619)
    }
    this.version = (hash >>> 0).toString(36)
  }

  private homeAt(cx: number, cy: number) {
    return (cy - this.homeTop) * this.homeColumns + (cx - this.homeLeft)
  }

  /** The home cell indices in chunks `cx0..cx1`, `cy0..cy1` inclusive, chunk by chunk. */
  private *homeChunks(cx0: number, cy0: number, cx1: number, cy1: number) {
    const x0 = Math.max(cx0, this.homeLeft)
    const x1 = Math.min(cx1, this.homeLeft + this.homeColumns - 1)
    const y1 = Math.min(cy1, this.homeTop + this.homeRows - 1)
    for (let cy = Math.max(cy0, this.homeTop); cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const chunk = this.home[this.homeAt(cx, cy)]
        if (chunk) yield chunk
      }
    }
  }

  /** A deep chunk's cells, generated on first use. */
  private deepChunk(cx: number, cy: number): readonly Cell[] {
    const key = chunkKey(cx, cy)
    const known = this.deep.get(key)
    if (known) {
      this.deep.delete(key)
      this.deep.set(key, known)
      return known
    }
    const cells: Cell[] = []
    deepStars(cx, cy, (x, y, colour) => cells.push({ x, y, colour, painted: colour }))
    this.deep.set(key, cells)
    if (this.deep.size > DEEP_CHUNKS) {
      const oldest = this.deep.keys().next().value
      if (oldest !== undefined) this.deep.delete(oldest)
    }
    return cells
  }

  /** The star cells inside a world rect, in cells: home stars and deep ones. */
  within(x0: number, y0: number, x1: number, y1: number): Cell[] {
    const found: Cell[] = []
    const inside = (cell: Cell) => cell.x >= x0 && cell.x < x1 && cell.y >= y0 && cell.y < y1
    const cx0 = Math.floor(x0 / SIZE)
    const cy0 = Math.floor(y0 / SIZE)
    const cx1 = Math.floor(x1 / SIZE)
    const cy1 = Math.floor(y1 / SIZE)
    for (const chunk of this.homeChunks(cx0, cy0, cx1, cy1)) {
      for (const index of chunk) {
        const cell = this.cells[index]
        if (cell && inside(cell)) found.push(cell)
      }
    }
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        for (const cell of this.deepChunk(cx, cy)) if (inside(cell)) found.push(cell)
      }
    }
    return found
  }

  /** Every shipped tile: at each prerendered level, those with home stars in them or all of them. */
  prerendered(): { level: number; x: number; y: number }[] {
    return PRERENDERED_LEVELS.flatMap((level) => {
      const tiles = new Set<string>()
      for (let row = 0; row < this.homeRows; row++) {
        for (let column = 0; column < this.homeColumns; column++) {
          if (!this.home[row * this.homeColumns + column]) continue
          tiles.add(`${(this.homeLeft + column) >> level},${(this.homeTop + row) >> level}`)
        }
      }
      if (level >= WHOLE_LEVELS) {
        const span = SIZE << level
        const x1 = Math.floor((UNIVERSE.x + UNIVERSE.w - 1) / span)
        const y1 = Math.floor((UNIVERSE.y + UNIVERSE.h - 1) / span)
        for (let y = Math.floor(UNIVERSE.y / span); y <= y1; y++) {
          for (let x = Math.floor(UNIVERSE.x / span); x <= x1; x++) tiles.add(`${x},${y}`)
        }
      }
      return [...tiles].map((tile) => {
        const [x = 0, y = 0] = tile.split(',').map(Number)
        return { level, x, y }
      })
    })
  }

  /**
   * One tile's RGBA pixels, box-filtered from the cells under it, home and deep: each pixel
   * averages the colours under it by their weight. The browser and the prerender build both draw
   * tiles with this.
   */
  pixels(
    level: number,
    tx: number,
    ty: number,
    shown: (cell: Cell) => boolean = () => true,
  ): Uint8ClampedArray<ArrayBuffer> {
    const steps = this.tileSteps(level, tx, ty, shown, cleared())
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  /** `pixels`, a step at a time into `sums`, so the page can build a tile across frames. */
  private *tileSteps(
    level: number,
    tx: number,
    ty: number,
    shown: (cell: Cell) => boolean,
    sums: Float64Array,
  ): Generator<void, Uint8ClampedArray<ArrayBuffer>> {
    const per = 1 << level
    const left = tx * SIZE * per
    const top = ty * SIZE * per
    const visible = visibility(shown)
    const sink = this.sink(sums, level, left, top, visible)
    // A star's cells weigh POINT_GAIN per side of the pixel; a nebula's, 1 over its area.
    const star = POINT_GAIN * per
    const cx0 = tx * per
    const cy0 = ty * per
    for (const chunk of this.homeChunks(cx0, cy0, cx0 + per - 1, cy0 + per - 1)) {
      for (const index of chunk) {
        const cell = this.cells[index]
        if (cell) sink.cell(cell.x, cell.y, cell.colour, star)
      }
      yield
    }
    yield* deepTile(level, tx, ty, star, visible, sink)
    return finish(sums, per * per, tx * SIZE, ty * SIZE, paletteOf(visible))
  }

  private sink(
    sums: Float64Array,
    level: number,
    left: number,
    top: number,
    visible: (colour: string) => boolean,
  ): Sink {
    const add = (at: number, weight: number, r: number, g: number, b: number) => {
      sums[at] = (sums[at] ?? 0) + r
      sums[at + 1] = (sums[at + 1] ?? 0) + g
      sums[at + 2] = (sums[at + 2] ?? 0) + b
      sums[at + 3] = (sums[at + 3] ?? 0) + weight
    }
    return {
      cell: (x, y, colour, weight) => {
        if (!visible(colour)) return
        const [r, g, b] = rgbOf(colour)
        const at = (((y - top) >> level) * SIZE + ((x - left) >> level)) * 4
        add(at, weight, r * weight, g * weight, b * weight)
      },
      pixel: (index, weight, r, g, b) => add(index * 4, weight, r, g, b),
    }
  }

  /**
   * Build tile `key` until `deadline`, at least a step, carrying on from the last frame if it was
   * building the same tile. Returns the tile once it is done.
   */
  private buildUntil(
    key: string,
    level: number,
    tx: number,
    ty: number,
    shown: (cell: Cell) => boolean,
    deadline: number,
  ): ImageBitmap | undefined {
    if (this.building?.key !== key) {
      this.building = { key, steps: this.tileSteps(level, tx, ty, shown, BUILDING.fill(0)) }
    }
    const { steps } = this.building
    do {
      const step = steps.next()
      if (step.done) {
        this.building = undefined
        return bitmap(step.value)
      }
    } while (performance.now() < deadline)
    return undefined
  }

  /** Fetch a prerendered tile and decode it off the main thread; one that fails is built here. */
  private request(key: string, level: number, tx: number, ty: number, url: TileUrl) {
    this.loading.add(key)
    fetch(url(this.version, level, tx, ty))
      .then((response) => {
        if (!response.ok) throw new Error(`${response.status}`)
        return response.blob().then((blob) => createImageBitmap(blob))
      })
      .then((bitmap) => {
        if (level === BACKDROP) this.backdrop.set(key, bitmap)
        // A shipped tile shows every colour: one arriving after the filter hid some is dropped.
        else if (this.filter === '') this.remember(key, bitmap)
        else bitmap.close()
      })
      .catch(() => this.failed.add(key))
      .finally(() => this.loading.delete(key))
  }

  private remember(key: string, tile: ImageBitmap) {
    this.tiles.set(key, tile)
    while (this.tiles.size > this.capacity) {
      const oldest = this.tiles.keys().next().value
      if (oldest === undefined) return
      this.tiles.get(oldest)?.close()
      this.tiles.delete(oldest)
    }
  }

  /**
   * A tile drawn with the current colour filter, moved to the back of the queue so the ones dropped
   * are those unseen longest.
   */
  private lookup(key: string): ImageBitmap | undefined {
    const tile = this.tiles.get(key)
    if (tile) {
      this.tiles.delete(key)
      this.tiles.set(key, tile)
      return tile
    }
    return this.filter === '' ? this.backdrop.get(key) : undefined
  }

  /** A tile to stand in for a missing one: drawn with this filter, the last one, or every colour. */
  private standInTile(key: string): ImageBitmap | undefined {
    return this.lookup(key) ?? this.stale.get(key) ?? this.backdrop.get(key)
  }

  /**
   * Start over when the colour filter changes; the backdrop shows every colour. The tiles of the
   * last filter shown whole stand in until the view's new ones are all in, so the sky never empties
   * while they build. A filter changed again before it showed leaves them be, and its own
   * unfinished tiles go, so the view never mixes the two.
   */
  private filterBy(filter: string) {
    if (filter === this.filter) return
    const shown = this.filter === this.shownFilter
    for (const [key, tile] of this.tiles) {
      if (shown) {
        this.stale.get(key)?.close()
        this.stale.set(key, tile)
      } else {
        tile.close()
      }
    }
    this.tiles.clear()
    this.building = undefined
    this.filter = filter
  }

  private dropStale() {
    for (const tile of this.stale.values()) tile.close()
    this.stale.clear()
  }

  /** Start loading the backdrop, once: it comes first and stays, so a gap always has a stand-in. */
  private loadBackdrop() {
    if (!this.tileUrl || this.shipped !== undefined) return
    const shipped = this.prerendered()
    this.shipped = new Set(shipped.map(({ level, x, y }) => `${level}:${x}:${y}`))
    for (const { level, x, y } of shipped) {
      if (level === BACKDROP) this.request(`${level}:${x}:${y}`, level, x, y, this.tileUrl)
    }
  }

  /** The tiles of `level` on screen in `view`, or in `region` of it, as a range of positions. */
  private range(
    view: View,
    level: number,
    region: Region = { x: 0, y: 0, width: view.width, height: view.height },
    onScreen = true,
  ) {
    const span = SIZE << level
    const at = (position: number, origin: number) =>
      Math.floor((position - origin) / view.cs / span)
    // Only what is on screen, unless asked for more: a region may reach past it.
    const left = onScreen ? Math.max(0, region.x) : region.x
    const top = onScreen ? Math.max(0, region.y) : region.y
    const right = onScreen ? Math.min(view.width, region.x + region.width) : region.x + region.width
    const bottom = onScreen
      ? Math.min(view.height, region.y + region.height)
      : region.y + region.height
    return {
      span,
      x0: at(left, view.ox),
      y0: at(top, view.oy),
      x1: at(right, view.ox),
      y1: at(bottom, view.oy),
    }
  }

  /**
   * Fetch or build the tiles of `level` over `region` until `deadline`. Returns whether they are
   * all in.
   */
  private prepare(
    view: View,
    level: number,
    region: Region,
    onScreen: boolean,
    shown: (cell: Cell) => boolean,
    filter: string,
    deadline: number,
  ): boolean {
    if (level < 0) return true
    const { x0, y0, x1, y1 } = this.range(view, level, region, onScreen)
    let ready = true
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const key = `${level}:${tx}:${ty}`
        if (this.has(key)) continue
        const url =
          filter === '' && this.shipped?.has(key) && !this.failed.has(key)
            ? this.tileUrl
            : undefined
        if (url) {
          if (!this.loading.has(key) && level !== BACKDROP) this.request(key, level, tx, ty, url)
          ready = false
        } else if (
          this.shipped &&
          !this.shipped.has(key) &&
          level >= WHOLE_LEVELS &&
          filter === ''
        ) {
          // Shipped whole: a tile the build did not write is outside the universe.
        } else {
          const tile =
            performance.now() < deadline
              ? this.buildUntil(key, level, tx, ty, shown, deadline)
              : undefined
          if (tile) this.remember(key, tile)
          else ready = false
        }
      }
    }
    return ready
  }

  /** Whether a tile is in, kept as recently used: a tile a level ahead needs is never dropped. */
  private has(key: string): boolean {
    return this.lookup(key) !== undefined
  }

  /**
   * Get the far view ready, and say how to draw it. `ratio` is device pixels per CSS pixel and
   * `filter` names the colour filter `shown` applies, so tiles are rebuilt when it changes.
   *
   * The level drawn is the coarsest whose pixels are no larger than a device pixel: tiles are pixel
   * art and draw nearest-neighbour, so a tile pixel only ever shrinks, and each device pixel shows
   * exactly one of them, never a stretched or blended one. Its missing tiles load or build here,
   * within `BUILD_MS` a frame, a tile a step at a time so none holds a frame long. A level not
   * shown yet draws from stand-ins alone, all from one level so the screen shows one resolution,
   * until all of its tiles are in, then swaps in whole, so a new level never fills in tile by
   * tile; once shown, it stands in only for tiles a pan uncovers. `key` changes whenever the drawing would: call this
   * every frame and redraw when it does.
   */
  settleFar(
    view: View,
    ratio: number,
    shown: (cell: Cell) => boolean,
    filter: string,
    anchor: { readonly x: number; readonly y: number } = { x: view.width / 2, y: view.height / 2 },
  ): FarState {
    this.loadBackdrop()
    this.filterBy(filter)
    const zoom = view.cs * ratio
    const level = Math.max(0, Math.floor(Math.log2(1 / zoom)))
    const screen = { x: 0, y: 0, width: view.width, height: view.height }
    // The levels a zoom reaches next, nearest first, none past the backdrop. A zoom keeps the
    // point under the pointer, so each needs the part of the screen around it that it covers at
    // the zoom where it first shows: a finer level just past its coarsest, a coarser one at its
    // finest. A small step can reach the next finer level with nearly the whole screen in view.
    const ahead: { level: number; region: Region }[] = []
    for (let steps = 1; steps <= READY_AHEAD; steps++) {
      for (const next of [level - steps, level + steps]) {
        if (next < 0 || next > BACKDROP) continue
        const scale = zoom / 2 ** -(next < level ? next + 1 : next)
        ahead.push({
          level: next,
          region: {
            x: anchor.x - anchor.x * scale,
            y: anchor.y - anchor.y * scale,
            width: view.width * scale,
            height: view.height * scale,
          },
        })
      }
    }
    // Every tile those take, and a screen more of stand-ins, so none of them is ever dropped.
    const count = (at: number, region: Region) => {
      const { x0, y0, x1, y1 } = this.range(view, at, region, false)
      return (x1 - x0 + 1) * (y1 - y0 + 1)
    }
    this.capacity = Math.max(
      this.capacity,
      ahead.reduce((sum, next) => sum + count(next.level, next.region), 2 * count(level, screen)),
    )
    const deadline = performance.now() + BUILD_MS
    const ready = this.prepare(view, level, screen, true, shown, filter, deadline)
    if (ready) {
      this.dropStale()
      for (const next of ahead) {
        this.prepare(view, next.level, next.region, false, shown, filter, deadline)
      }
    }
    // A level not shown yet, or not since the filter or zoom changed, waits to swap in whole. Only
    // a pan keeps the level's tiles on screen and stands in for the strips it uncovers.
    const fresh =
      !ready &&
      (level !== this.shownLevel || filter !== this.shownFilter || view.cs !== this.shownZoom)
    // Redraw whole each time the view's tiles are all in, filling what stood in for them; a pan
    // that uncovers missing tiles draws their stand-ins in its strips and redraws nothing else.
    if (ready && (level !== this.shownLevel || !this.wasReady)) this.completions++
    if (ready) {
      this.shownLevel = level
      this.shownFilter = filter
      this.shownZoom = view.cs
    }
    this.wasReady = ready
    // While a new level waits, its stand-ins change only with the level they come from, or as the
    // backdrop arrives.
    const from = fresh ? this.standInLevel(view, level) : undefined
    const key = fresh
      ? `${level} waiting ${from} ${this.backdrop.size}`
      : `${level} ${this.completions}`
    return { level, fresh, from, key }
  }

  /**
   * Whether tile (tx, ty) of `level` lies outside the universe, where nothing is drawn: a level
   * shipped whole that has no such tile.
   */
  private outside(level: number, tx: number, ty: number) {
    return (
      level >= WHOLE_LEVELS &&
      level <= BACKDROP &&
      this.shipped?.has(`${level}:${tx}:${ty}`) === false
    )
  }

  /** Whether a stand-in can draw from tile (tx, ty) of `level`: it is in, or has nothing to draw. */
  private standsIn(level: number, tx: number, ty: number) {
    const key = `${level}:${tx}:${ty}`
    return (
      this.tiles.has(key) ||
      this.stale.has(key) ||
      this.backdrop.has(key) ||
      this.outside(level, tx, ty)
    )
  }

  /**
   * The one level every tile of a view of `level` on its way stands in from, so the screen shows
   * one resolution rather than finer tiles where the last view was and coarser ones past it: the
   * level last shown if it covers the screen, else the nearest that does, finer first. Undefined
   * until one does, as before the backdrop arrives.
   */
  private standInLevel(view: View, level: number): number | undefined {
    const near = this.shownLevel >= 0 && Math.abs(this.shownLevel - level) <= 2
    // Nearest first, finer before coarser; no more than two levels finer, as each tile then draws
    // sixteen.
    const candidates = new Set([...(near ? [this.shownLevel] : []), level])
    for (let away = 1; level + away <= Math.max(BACKDROP, level + 3); away++) {
      if (away <= 2) candidates.add(level - away)
      candidates.add(level + away)
    }
    const { x0, y0, x1, y1 } = this.range(view, level)
    const covers = (from: number) => {
      if (from < 0) return false
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const key = `${level}:${tx}:${ty}`
          if (from === level) {
            // The same level, drawn before the colour filter changed.
            if (!this.stale.has(key) && !this.backdrop.has(key) && !this.outside(level, tx, ty))
              return false
          } else if (from > level) {
            const up = from - level
            if (!this.standsIn(from, tx >> up, ty >> up)) return false
          } else {
            const side = 1 << (level - from)
            for (let n = 0; n < side * side; n++) {
              const cx = tx * side + (n % side)
              const cy = ty * side + Math.floor(n / side)
              if (!this.standsIn(from, cx, cy)) return false
            }
          }
        }
      }
      return true
    }
    return [...candidates].find(covers)
  }

  /**
   * Draw tile (tx, ty) of `level` at `at` from the part of the tile `up` levels coarser that
   * covers it. Returns whether it drew.
   */
  private fromParent(ctx: Context, up: number, level: number, tx: number, ty: number, at: Region) {
    const parent = this.standInTile(`${level + up}:${tx >> up}:${ty >> up}`)
    if (!parent) return false
    // Past seven levels the part is a fraction of one parent pixel: kept whole, it draws that pixel.
    const part = SIZE / 2 ** up
    const sx = (tx - ((tx >> up) << up)) * part
    const sy = (ty - ((ty >> up) << up)) * part
    ctx.drawImage(parent, sx, sy, part, part, at.x, at.y, at.width, at.height)
    return true
  }

  /**
   * Draw tile (tx, ty) of `level` at `at` from the grid of tiles `down` levels finer, when all of
   * them are in, or with `partial` whichever are. Returns whether it drew.
   */
  private fromChildren(
    ctx: Context,
    down: number,
    level: number,
    tx: number,
    ty: number,
    at: Region,
    partial = false,
  ) {
    const side = 1 << down
    const children: (ImageBitmap | undefined)[] = []
    for (let n = 0; n < side * side; n++) {
      const child = this.standInTile(
        `${level - down}:${tx * side + (n % side)}:${ty * side + Math.floor(n / side)}`,
      )
      if (!child && !partial) return false
      children.push(child)
    }
    const width = at.width / side
    const height = at.height / side
    children.forEach((child, n) => {
      if (!child) return
      ctx.drawImage(
        child,
        at.x + (n % side) * width,
        at.y + Math.floor(n / side) * height,
        width,
        height,
      )
    })
    return true
  }

  /** Draw tile (tx, ty) of `level` at `at` from what level `from` has over it. */
  private fromLevel(ctx: Context, from: number, level: number, tx: number, ty: number, at: Region) {
    if (from > level) this.fromParent(ctx, from - level, level, tx, ty, at)
    // Children outside the universe have nothing to draw; the rest are in.
    else if (from < level) this.fromChildren(ctx, level - from, level, tx, ty, at, true)
    else {
      const key = `${level}:${tx}:${ty}`
      const before = this.stale.get(key) ?? this.backdrop.get(key)
      if (before) ctx.drawImage(before, at.x, at.y, at.width, at.height)
    }
  }

  /** Draw `region` of the far view as `settleFar` said: its level's tiles, or stand-ins alone. */
  drawFar(ctx: Context, view: View, region: Region, state: FarState) {
    const ratio = ctx.getTransform().a
    const { span, x0, y0, x1, y1 } = this.range(view, state.level, region)
    ctx.imageSmoothingEnabled = false
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const at = snap(
          ratio,
          view.ox + tx * span * view.cs,
          view.oy + ty * span * view.cs,
          span * view.cs,
        )
        const tile = state.fresh ? undefined : this.lookup(`${state.level}:${tx}:${ty}`)
        if (tile) ctx.drawImage(tile, at.x, at.y, at.width, at.height)
        else if (state.from !== undefined) this.fromLevel(ctx, state.from, state.level, tx, ty, at)
        else this.standIn(ctx, state.level, tx, ty, at)
      }
    }
    ctx.imageSmoothingEnabled = true
  }

  /**
   * Draw a tile not ready yet from what is, tile by tile, where no one level covers the view: the
   * level last shown, up to two levels away; the tile as drawn before the colour filter changed;
   * its four children when all are in, as just after zooming out; or else the part of the nearest
   * coarser tile that covers it.
   */
  private standIn(ctx: Context, level: number, tx: number, ty: number, at: Region) {
    const gap = this.shownLevel - level
    if (this.shownLevel >= 0 && gap !== 0 && Math.abs(gap) <= 2) {
      const drew =
        gap > 0
          ? this.fromParent(ctx, gap, level, tx, ty, at)
          : this.fromChildren(ctx, -gap, level, tx, ty, at)
      if (drew) return
    }
    const key = `${level}:${tx}:${ty}`
    const before = this.stale.get(key) ?? this.backdrop.get(key)
    if (before) {
      ctx.drawImage(before, at.x, at.y, at.width, at.height)
      return
    }
    if (level > 0 && this.fromChildren(ctx, 1, level, tx, ty, at)) return
    for (let up = 1; level + up <= Math.max(BACKDROP, level + 3); up++) {
      if (this.fromParent(ctx, up, level, tx, ty, at)) return
    }
  }

  /**
   * Close up, build the nebula tiles on screen, within `BUILD_MS` a frame. Returns whether they
   * are all in; until then none are drawn, so the clouds appear whole.
   */
  settleNebulae(view: View, shown: (cell: Cell) => boolean, filter: string): boolean {
    this.filterBy(filter)
    const { x0, y0, x1, y1 } = this.range(view, 0)
    this.capacity = Math.max(this.capacity, 3 * (x1 - x0 + 1) * (y1 - y0 + 1))
    const deadline = performance.now() + BUILD_MS
    let ready = true
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const left = tx * SIZE
        const top = ty * SIZE
        const key = `nebulae:${tx}:${ty}`
        if (!nebulaeIn(left, top, left + SIZE, top + SIZE) || this.tiles.has(key)) continue
        if (performance.now() >= deadline) {
          ready = false
          continue
        }
        const sums = cleared()
        const visible = visibility(shown)
        nebulaTile(tx, ty, this.sink(sums, 0, left, top, visible))
        this.remember(key, bitmap(finish(sums, 1, left, top, paletteOf(visible))))
      }
    }
    return ready
  }

  /** Close up, draw the nebulae in `region` cell by cell from their tiles, crisp, beneath the stars. */
  drawNebulae(ctx: Context, view: View, region: Region) {
    const ratio = ctx.getTransform().a
    const { x0, y0, x1, y1 } = this.range(view, 0, region)
    ctx.imageSmoothingEnabled = false
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const tile = this.lookup(`nebulae:${tx}:${ty}`)
        if (!tile) continue
        const at = snap(
          ratio,
          view.ox + tx * SIZE * view.cs,
          view.oy + ty * SIZE * view.cs,
          SIZE * view.cs,
        )
        ctx.drawImage(tile, at.x, at.y, at.width, at.height)
      }
    }
    ctx.imageSmoothingEnabled = true
  }
}

/** How to draw the far view, from `Sky.settleFar`. */
export interface FarState {
  readonly level: number
  /** `level` is not on screen yet and some of its tiles are still coming: draw stand-ins alone. */
  readonly fresh: boolean
  /** The level every stand-in comes from while `fresh`, when one covers the screen. */
  readonly from?: number
  /** Changes whenever the drawing would. */
  readonly key: string
}

/** One tile's weighted colour sums, reused by every build so building never churns memory. */
const SUMS = new Float64Array(SIZE * SIZE * 4)
const cleared = () => SUMS.fill(0)
/** The sums of the tile built across frames, apart, since other builds run between its steps. */
const BUILDING = new Float64Array(SIZE * SIZE * 4)

/**
 * The dither's threshold at a tile pixel: noise rather than an ordered pattern, since a far tile
 * is drawn a little smaller than its pixels and a regular pattern would beat against that into a
 * grid.
 */
const PRESENCE_STREAM = 0x5e7
const COLOUR_STREAM = 0xc01
/** How far the colour dither nudges a mixed colour, per channel, before snapping to the palette. */
const COLOUR_SPREAD = 40
/** The page behind the sky, which faint light fades into. */
const SKY_BACKGROUND = [28, 26, 36] as const
/** Where faint cool light sinks as it fades: the palette's emerald, Dark Green. */
const UNDERTONE = [14, 185, 104] as const
/** The share of its brightness the faintest light keeps, so it stays a colour rather than black. */
const FAINTEST = 0.6
/**
 * How many times denser than it takes to show at all light must be to show at full colour: stars
 * are boosted so a sparse one still shows far out, so without this every pixel would be full.
 */
const FULL_COLOUR = 3

/**
 * A pixel's mean colour at its `brightness`, its weight against its area: cool light leans
 * towards emerald as it fades and every colour sinks towards the background, so a galaxy's dim
 * outskirts fall through teal to dark teal and only dense light keeps its full colour.
 */
export const toned = (mean: readonly [number, number, number], brightness: number) => {
  const tone = Math.min(1, brightness / FULL_COLOUR)
  const cool = mean[2] > mean[0]
  const shade = FAINTEST + (1 - FAINTEST) * tone
  return mean.map((channel, at) => {
    const shifted = cool ? channel + ((UNDERTONE[at] ?? 0) - channel) * (1 - tone) : channel
    const back = SKY_BACKGROUND[at] ?? 0
    return back + (shifted - back) * shade
  }) as [number, number, number]
}

/** Snaps colours to the palette colours the filter shows: nearest by RGB distance, cached. */
interface Palette {
  /** The packed `0xRRGGBB` of the shown palette colour nearest (r, g, b). */
  nearest(r: number, g: number, b: number): number
  /** Whether a packed colour is a shown palette colour already. */
  has(packed: number): boolean
}
const palettes = new Map<string, Palette>()
/** The palette for one colour filter, made once per filter. */
function paletteOf(visible: (colour: string) => boolean): Palette {
  const colours = WPLACE_PALETTE.filter(({ hex }) => visible(hex))
  const key = colours.map(({ index }) => index).join()
  const known = palettes.get(key)
  if (known) return known
  const packed = colours.map(({ rgb: [r, g, b] }) => (r << 16) | (g << 8) | b)
  const exact = new Set(packed)
  // Nearest colours by 5 bits a channel: a palette search once per bucket, not per pixel.
  const buckets = new Int32Array(1 << 15).fill(-1)
  const palette: Palette = {
    has: (colour) => exact.has(colour),
    nearest(r, g, b) {
      const bucket = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      const cached = buckets[bucket] ?? -1
      if (cached >= 0) return cached
      let best = packed[0] ?? 0
      let distance = Number.POSITIVE_INFINITY
      for (const colour of packed) {
        const dr = (colour >> 16) - r
        const dg = ((colour >> 8) & 255) - g
        const db = (colour & 255) - b
        const d = dr * dr + dg * dg + db * db
        if (d < distance) {
          distance = d
          best = colour
        }
      }
      buckets[bucket] = best
      return best
    },
  }
  palettes.set(key, palette)
  return palette
}

/**
 * Weighted sums to RGBA pixel art, every pixel one palette colour or nothing: its weight against
 * `area` is its brightness, which sets the chance it is there and tones its mean colour (see
 * {@link toned}), and that colour, nudged by the dither, snaps to the nearest palette colour. Dither noise anchored at the level's pixel (gx, gy) keeps both the same
 * as the view moves, and a mean that is a palette colour already stays exactly that.
 */
function finish(
  sums: Float64Array,
  area: number,
  gx: number,
  gy: number,
  palette: Palette,
): Uint8ClampedArray<ArrayBuffer> {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4)
  for (let at = 0; at < sums.length; at += 4) {
    const weight = sums[at + 3] ?? 0
    if (weight === 0) continue
    const index = at / 4
    const x = gx + (index % SIZE)
    const y = gy + Math.floor(index / SIZE)
    if (Math.min(1, weight / area) <= noiseAt(x, y, PRESENCE_STREAM)) continue
    const [r, g, b] = toned(
      [(sums[at] ?? 0) / weight, (sums[at + 1] ?? 0) / weight, (sums[at + 2] ?? 0) / weight],
      weight / area,
    ).map(Math.round) as [number, number, number]
    let colour = (r << 16) | (g << 8) | b
    if (!palette.has(colour)) {
      const nudge = (noiseAt(x, y, COLOUR_STREAM) - 0.5) * COLOUR_SPREAD
      const clamp = (value: number) => Math.min(255, Math.max(0, Math.round(value + nudge)))
      colour = palette.nearest(clamp(r), clamp(g), clamp(b))
    }
    data[at] = colour >> 16
    data[at + 1] = (colour >> 8) & 255
    data[at + 2] = colour & 255
    data[at + 3] = 255
  }
  return data
}

function bitmap(data: Uint8ClampedArray<ArrayBuffer>): ImageBitmap {
  const tile = new OffscreenCanvas(SIZE, SIZE)
  tile.getContext('2d')?.putImageData(new ImageData(data, SIZE), 0, 0)
  return tile.transferToImageBitmap()
}
