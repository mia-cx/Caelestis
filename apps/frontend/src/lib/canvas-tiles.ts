/**
 * The canvas as Wplace shows it now, one tile at a time, shared by every card that shows a tile.
 * A tile loads only while a drawing on screen asks for it.
 */
import { LIVE_TILE_SECONDS, parseTileKey, type TileKey } from '@caelestis/shared'
import { getCanvasTile } from '#lib/api/client.js'
import { loadImage } from '#lib/image.js'

/** Loads at once, however many cards ask. */
const MAX_LOADS = 6
/** Tiles kept in all, for the next card that shows them. Those on screen or loading stay beyond that. */
const MAX_TILES = 32
/** The first picture may be a little older than the hash heard; the server settles by the next. */
const MAX_ASKS = 2

/** One tile's picture for the newest hash heard of it. */
interface CanvasTile {
  readonly season: number
  readonly key: TileKey
  readonly hash: string
  image: HTMLImageElement | null
  asks: number
  /** Nothing newer is to be had for this hash. */
  settled: boolean
  /** When to ask again, in Unix milliseconds. */
  due: number
  loading: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  /** The drawings on screen that show it, called when there is a picture to draw. */
  readonly watchers: Set<() => void>
}

/** Insertion order is recency. */
const tiles = new Map<string, CanvasTile>()
const queue: CanvasTile[] = []
let loads = 0

const load = async (tile: CanvasTile): Promise<void> => {
  const coord = parseTileKey(tile.key)
  if (coord === null) return
  tile.asks += 1
  try {
    const { url, final } = await getCanvasTile(tile.season, coord, tile.hash)
    tile.settled = final
    tile.image = await loadImage(url)
    for (const redraw of tile.watchers) redraw()
  } catch {
    // The last picture stays, or the street map shows through.
  }
  tile.due = Date.now() + LIVE_TILE_SECONDS * 1_000
  tile.settled ||= tile.asks >= MAX_ASKS
}

const loadNext = (): void => {
  while (loads < MAX_LOADS) {
    const tile = queue.shift()
    if (tile === undefined) return
    // Scrolled away while it waited. The next drawing that shows it asks again.
    if (tile.watchers.size === 0) {
      tile.loading = false
      continue
    }
    loads += 1
    void load(tile).finally(() => {
      loads -= 1
      tile.loading = false
      ask(tile)
      loadNext()
    })
  }
}

/** Loads `tile` now or when it is due, unless it is settled or nobody shows it. */
const ask = (tile: CanvasTile): void => {
  if (tile.settled || tile.loading || tile.timer !== undefined || tile.watchers.size === 0) return
  const wait = tile.due - Date.now()
  if (wait > 0) {
    tile.timer = setTimeout(() => {
      tile.timer = undefined
      ask(tile)
    }, wait)
    return
  }
  tile.loading = true
  queue.push(tile)
  loadNext()
}

const find = (season: number, key: TileKey, hash: string): CanvasTile => {
  const id = `${season}/${key}/${hash}`
  const tile = tiles.get(id) ?? {
    season,
    key,
    hash,
    image: null,
    asks: 0,
    settled: false,
    due: 0,
    loading: false,
    timer: undefined,
    watchers: new Set(),
  }
  tiles.delete(id)
  tiles.set(id, tile)
  for (const [oldest, kept] of tiles) {
    if (tiles.size <= MAX_TILES) break
    if (kept !== tile && !kept.loading && kept.watchers.size === 0) tiles.delete(oldest)
  }
  return tile
}

/** The canvas tiles one drawing shows. `redraw` is called when one of them has a new picture. */
export class ShownTiles {
  readonly #redraw: () => void
  /** What each tile shows, by key: the drawing's own hold on it, and its last picture. */
  readonly #shown = new Map<TileKey, { tile: CanvasTile; last: HTMLImageElement | null }>()

  constructor(redraw: () => void) {
    this.#redraw = redraw
  }

  /**
   * The tile's picture for `hash`, or its last one until that loads. Null shows nothing. Asking
   * watches the tile until `leave`.
   */
  get(season: number, key: TileKey, hash: string): HTMLImageElement | null {
    let shown = this.#shown.get(key)
    if (shown === undefined || shown.tile.hash !== hash || shown.tile.season !== season) {
      shown?.tile.watchers.delete(this.#redraw)
      shown = { tile: find(season, key, hash), last: shown?.tile.image ?? shown?.last ?? null }
      this.#shown.set(key, shown)
    }
    shown.last = shown.tile.image ?? shown.last
    shown.tile.watchers.add(this.#redraw)
    ask(shown.tile)
    return shown.last
  }

  /** The drawing went off screen: what it hasn't loaded yet waits until it asks again. */
  leave(): void {
    for (const { tile } of this.#shown.values()) tile.watchers.delete(this.#redraw)
  }
}
