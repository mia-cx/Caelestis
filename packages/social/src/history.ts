import {
  type ArchiveHistory,
  type BoundingBox,
  boundsRect,
  decodePng,
  liveTilePath,
  MAX_TIMELAPSE_CAPTURE_TILES,
  PALETTE_RGB,
  parseTileKey,
  quantiseToPalette,
  type Template,
  type TileCoord,
  TRANSPARENT_INDEX,
  timelapseCaptureTileCount,
  WORLD_PIXELS,
} from '@caelestis/shared'
import { mapAttributionStamp, museumCreditStamp } from './attribution.js'
import { type ReadMapTile, renderBasemap } from './basemap.js'
import { encodeTimelapseGif } from './gif.js'
import { SOCIAL_IMAGE_HEIGHT, SOCIAL_IMAGE_WIDTH } from './image.js'
import type { ReadApi } from './refresh.js'
import { captureSamples, frameLimit, plainBackground, renderTimelapse } from './render.js'

/** One season's world canvas as someone recorded it. Times are Unix milliseconds. */
export interface CanvasHistory {
  readonly season: number
  /** Where the recording of every change starts and how far it reaches. Before it: daily snapshots. */
  readonly recorded: () => Promise<{ readonly from: number; readonly until: number }>
  /** A tile's palette indices as last seen by `at`, or null when nobody had seen it by then. */
  readonly tile: (tile: TileCoord, at: number) => Promise<Uint8Array | null>
  /** How many requests reading a tile at all of `times` takes. Asking costs next to nothing. */
  readonly requests: (tile: TileCoord, times: readonly number[]) => Promise<number>
}

/** Wplace serves each live picture for this, so a huge capture ends on the recording instead. */
const MAX_LIVE_TILES = 100

/**
 * Requests one render may make for its history. About 240 tiles over 16 months fit with every
 * frame. Past it the render plays fewer moments, though never under two: each costs about nine
 * requests a tile, so the largest view allowed, 1,000 tiles, still makes about 11,000.
 */
const MAX_HISTORY_REQUESTS = 5_000

/** Output pixels a render keeps at five bytes each. Past it, half the frames show the same history. */
const MAX_REPAINTED_PIXELS = 5_000_000

/** Tiles read side by side. Most of a read is waiting for the network; each holds megabytes. */
const PARALLEL_TILES = 3

/** The output pixels that differ from the frame before, and the palette index each now shows. */
interface Repaint {
  readonly pixels: Uint32Array
  readonly colours: Uint8Array
}

/**
 * The bounds a template's history covers: its artwork's, and those of every import into an earlier
 * version that had it elsewhere. Areas too far apart to capture together leave the artwork's own.
 * Returns `bbox` itself when no area widens it.
 */
export const historyBounds = (bbox: BoundingBox, areas: readonly BoundingBox[]): BoundingBox => {
  const art = boundsRect(bbox)
  let [left, right, top, bottom] = [art.x, art.x + art.width, art.y, art.y + art.height]
  for (const area of areas.map(boundsRect)) {
    // The canvas wraps, so each area joins on whichever side of the artwork is nearer.
    const x = area.x + Math.round((art.x - area.x) / WORLD_PIXELS) * WORLD_PIXELS
    left = Math.min(left, x)
    right = Math.max(right, x + area.width)
    top = Math.min(top, area.y)
    bottom = Math.max(bottom, area.y + area.height)
  }
  const widened =
    left < art.x || right > art.x + art.width || top < art.y || bottom > art.y + art.height
  if (!widened) return bbox
  const minX = ((left % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS
  const joined = { minX, minY: top, maxX: minX + right - left, maxY: bottom }
  return right - left <= WORLD_PIXELS &&
    timelapseCaptureTileCount(joined) <= MAX_TIMELAPSE_CAPTURE_TILES
    ? joined
    : bbox
}

/**
 * Play the canvas from `from` to `to` in ten seconds, then hold how it looked at `to` for five.
 * Each tile is read through all of its history at once, so only a few are in memory at a time
 * however many the view spans. History that shows only the map is left out, so a card that displays
 * the first frame has something to show. Null when nothing was painted there at any moment.
 */
export const renderCanvasHistory = async ({
  bbox,
  from,
  to,
  history,
  liveTile,
  readMapTile,
  width = SOCIAL_IMAGE_WIDTH,
  height = SOCIAL_IMAGE_HEIGHT,
}: {
  bbox: BoundingBox
  from: number
  to: number
  history: CanvasHistory
  /**
   * A tile's picture as it is now, as a PNG, or null when there is none to be had. Given only when
   * `to` is now: the hold then shows these where the recording doesn't reach that far.
   */
  liveTile?: (tile: TileCoord) => Promise<Uint8Array | null>
  readMapTile?: ReadMapTile
  width?: number
  height?: number
}): Promise<Uint8Array | null> => {
  const views = [...captureSamples(bbox, width, height)].map(([key, samples]) => {
    const tile = parseTileKey(key)
    if (tile === null) throw new RangeError(`${key} is not a canvas tile`)
    return {
      tile,
      targets: Uint32Array.from(samples, ([target]) => target / 4),
      sources: Uint32Array.from(samples, ([, source]) => source / 4),
    }
  })
  const recorded = await history.recorded()
  const live = to > recorded.until && views.length <= MAX_LIVE_TILES ? liveTile : undefined

  /** Each frame's repaints and the hold's, or null when they outgrow their memory. */
  const read = async (times: readonly number[]) => {
    const repaints: Repaint[][] = Array.from({ length: times.length + 1 }, () => [])
    let kept = 0
    let failed = false
    const full = () => kept > MAX_REPAINTED_PIXELS && times.length > 2

    const readView = async ({ tile, targets, sources }: (typeof views)[number]) => {
      const shown = new Uint8Array(targets.length).fill(TRANSPARENT_INDEX)
      const changed = new Uint32Array(targets.length)
      const show = (frame: number, canvas: Uint8Array | null) => {
        if (canvas === null) return
        let count = 0
        for (let at = 0; at < sources.length; at++) {
          const colour = canvas[sources[at]]
          if (colour === shown[at]) continue
          shown[at] = colour
          changed[count++] = at
        }
        if (count === 0) return
        const which = changed.subarray(0, count)
        repaints[frame].push({
          pixels: which.map((at) => targets[at]),
          colours: Uint8Array.from(which, (at) => shown[at]),
        })
        kept += count
      }
      for (const [frame, time] of times.entries()) {
        if (failed || full()) return
        show(frame, await history.tile(tile, time))
      }
      const png = live === undefined ? null : await live(tile)
      show(
        times.length,
        png === null
          ? await history.tile(tile, to)
          : quantiseToPalette((await decodePng(png)).pixels, PALETTE_RGB).indices,
      )
    }

    const waiting = views.values()
    await Promise.all(
      Array.from({ length: PARALLEL_TILES }, async () => {
        for (const view of waiting) {
          if (failed || full()) return
          try {
            await readView(view)
          } catch (error) {
            // The render is lost, so the other readers stop too.
            failed = true
            throw error
          }
        }
      }),
    )
    if (full()) return null
    return repaints
  }

  const timesOf = (count: number) =>
    Array.from({ length: count }, (_, i) => from + ((to - from) * i) / count)
  const halved = (times: readonly number[]) => timesOf(Math.max(2, Math.ceil(times.length / 2)))
  const requestsFor = async (times: readonly number[]) => {
    let requests = 0
    for (const { tile } of views) requests += await history.requests(tile, [...times, to])
    return requests
  }
  let times = timesOf(frameLimit(views.length))
  while (times.length > 2 && (await requestsFor(times)) > MAX_HISTORY_REQUESTS)
    times = halved(times)
  let painted = await read(times)
  while (painted === null) {
    times = halved(times)
    painted = await read(times)
  }
  if (painted.every((frame) => frame.length === 0)) return null
  const onlyMap = painted.slice(0, -1).every((frame) => frame.length === 0)
  const repaints = onlyMap ? painted.slice(-1) : painted

  const background = readMapTile
    ? await renderBasemap(bbox, width, height, readMapTile)
    : plainBackground(width, height)
  const stamps = [
    ...(readMapTile ? [await mapAttributionStamp(width, height)] : []),
    await museumCreditStamp(width, height, from < recorded.from),
  ]
  async function* frames(indices: readonly number[]) {
    const canvas = background.slice()
    let next = 0
    for (const index of indices) {
      for (; next <= index; next++)
        for (const { pixels, colours } of repaints[next])
          for (let at = 0; at < pixels.length; at++) {
            const offset = pixels[at] * 4
            const colour = colours[at]
            if (colour === TRANSPARENT_INDEX)
              canvas.set(background.subarray(offset, offset + 4), offset)
            else canvas.set(PALETTE_RGB[colour], offset)
          }
      const frame = canvas.slice()
      for (const stamp of stamps) stamp(frame)
      yield frame
    }
  }
  return encodeTimelapseGif(frames, width, height, onlyMap ? [to] : [...times, to])
}

/** The artwork itself, still, for a template whose canvas has nothing to show. */
const renderArtwork = (template: Template, read: ReadApi, readMapTile?: ReadMapTile) =>
  renderTimelapse({
    template: { ...template, finished: false },
    histories: new Map(),
    artwork: true,
    readMapTile,
    canvas: new Map(template.chunks.map((chunk) => [chunk.tile, chunk.hash])),
    readTile: async (hash) => new Uint8Array(await (await read(`chunks/${hash}`)).arrayBuffer()),
  })

/**
 * A template's share GIF: its area of the canvas from its creation, or from its imported history
 * when that starts earlier, until now or until it was finished. The artwork itself where nothing was
 * painted in that time, or in a season the recording doesn't cover.
 */
export const renderTemplateHistory = async ({
  template,
  season,
  read,
  history,
  readMapTile,
}: {
  template: Template
  season: number
  read: ReadApi
  history: CanvasHistory
  readMapTile?: ReadMapTile
}): Promise<Uint8Array | null> => {
  if (season !== history.season) return renderArtwork(template, read, readMapTile)
  const imported: ArchiveHistory = await (
    await read(
      `archive/templates/${encodeURIComponent(template.id)}?version=${encodeURIComponent(template.version)}`,
    )
  ).json()
  const from = Math.min(template.createdAt, ...imported.samples.map(({ at }) => at * 1_000))
  const bbox = historyBounds(template.bbox, imported.areas ?? [])
  // A finished template ends as it was then, not as it is now. A view that spans an earlier place of
  // the artwork ends on the recording throughout: the server passes on no live pictures of that
  // place, and beside live ones a moved artwork could show in both.
  const endsNow = template.finishedAt === null && bbox === template.bbox
  const played = await renderCanvasHistory({
    bbox,
    from,
    to: Math.max(from + 1, template.finishedAt ?? Date.now()),
    history,
    readMapTile,
    liveTile: endsNow
      ? async (tile) => {
          try {
            const picture = await read(liveTilePath(season, tile))
            return new Uint8Array(await picture.arrayBuffer())
          } catch (error) {
            // The recording's newest state stands in, at most about an hour old.
            console.warn(`${template.id}: no live picture of ${tile.x}/${tile.y}:`, error)
            return null
          }
        }
      : undefined,
  })
  return played ?? renderArtwork(template, read, readMapTile)
}
