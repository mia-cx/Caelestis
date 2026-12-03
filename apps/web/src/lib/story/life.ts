import {
  fadeProgress,
  PRESENCE_DRAFT_MIN_MS,
  PRESENCE_VIEWPORT_MIN_MS,
  presenceMotionProgress,
} from '@caelestis/shared'
import type { Cell } from '../demo/artwork.js'
import { Sky, type TileUrl } from './sky.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

/**
 * What changes on the homepage canvas. The visitor paints the moon and the stars. When the
 * friends chapter comes into view, each friend arrives zoomed out, pans towards their claim,
 * zooms in and starts painting, then drafts pixels and places them.
 *
 * Friends move the way peers move in the extension: a painter's client publishes its viewport at
 * most every `PRESENCE_VIEWPORT_MIN_MS` and its drafts every `PRESENCE_DRAFT_MIN_MS`, and each
 * viewport update glides from where it was drawn with the userscript's own curve.
 */

/*
 * How friends move, from a painter's own presence updates recorded on Wplace
 * (docs/research/presence-motion.md).
 */
/** How far out a friend arrives, as a multiple of their painting view. Real painters arrive 40 to 100 times out; this is as far as the scene can show. */
const ARRIVE_ZOOM = 2.5
/** How long a friend pans at that zoom before zooming in. */
const PAN_MS = 1800
/** How much each viewport update zooms in: real painters step by about three quarters. */
const ZOOM_STEP = 0.75
/** When a friend has zoomed in to paint, after arriving. */
const LOCK_MS =
  PAN_MS + Math.ceil(Math.log(ARRIVE_ZOOM) / Math.log(1 / ZOOM_STEP)) * PRESENCE_VIEWPORT_MIN_MS
/** A Wplace screen's aspect, as painters' viewports report it. */
const ASPECT = 1.73
/** How often a painting friend nudges their view. */
const NUDGE_MS = 7000
/** Pixels each friend adds to their draft per draft update: painters add three to six. */
const PER_UPDATE = [4, 3, 5]
/** Each friend arrives this long after the one before. */
const STAGGER_MS = 280

export interface Viewport {
  readonly name: string
  readonly colour: Painter['colour']
  /** In cells, fractional while it moves. */
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly opacity: number
  /** Browsing until it settles on the claim, then painting. */
  readonly painting: boolean
}

export interface Draft {
  readonly colour: Painter['colour']
  readonly cells: readonly Cell[]
}

interface Friend extends Painter {
  /** Where the viewport starts browsing from, relative to the claim, in cells. */
  readonly from: { readonly x: number; readonly y: number }
  /** The claim's template cells, by key: the only stars this friend paints. */
  readonly work: readonly string[]
  drafted: Cell[]
  /** The draft update the friend last published. */
  update: number
}

interface Rect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export class Life {
  readonly moon = new Map(MOON_CELLS.map((cell) => [cellKey(cell), cell]))
  /** Every star cell, in a stable order; painting replaces a cell in place. */
  readonly starCells: Cell[] = [...STAR_CELLS]
  /** The sky's chunk index and far-zoom tiles, over `starCells`. */
  readonly sky: Sky
  private readonly starIndex = new Map(STAR_CELLS.map((cell, index) => [cellKey(cell), index]))
  /** Stars that disagree with the canvas: painted wrong, or not painted. Markers only look here. */
  readonly damaged = new Set(
    STAR_CELLS.flatMap((cell, index) => (cell.painted === cell.colour ? [] : [index])),
  )
  /** Bumped whenever a star changes, so a cached drawing of the sky knows it is stale. */
  version = 0
  private unpainted = STAR_CELLS.filter((cell) => cell.painted === null).length
  private readonly friends: Friend[] = PAINTERS.map((painter, index) => ({
    ...painter,
    from: { x: [-40, 36, -24][index] ?? 0, y: [20, 24, -30][index] ?? 0 },
    work: workIn(painter.claim, STAR_CELLS).map(cellKey),
    drafted: [],
    update: 0,
  }))

  /** `tileUrl` serves the sky's prerendered far tiles; without it, they are built here. */
  constructor(tileUrl?: TileUrl) {
    this.sky = new Sky(this.starCells, tileUrl)
  }

  get moonCells(): Cell[] {
    return [...this.moon.values()]
  }

  /** The share of the sky nobody has painted. */
  get starsUnpainted(): number {
    return this.unpainted / this.starCells.length
  }

  /** The damaged stars, as cells. */
  damagedStars(): Cell[] {
    return [...this.damaged].flatMap((index) => this.starCells[index] ?? [])
  }

  /** Paint a template pixel its colour, or erase it: the moon's, and with `stars` the sky's too. */
  brush(key: string, erase: boolean, stars = false) {
    const cell = this.moon.get(key)
    if (cell) this.moon.set(key, { ...cell, painted: erase ? null : cell.colour })
    else if (stars) this.paintStar(key, erase ? null : undefined)
  }

  /** Set a star's painted colour: its template colour, or `null` to erase. */
  private paintStar(key: string, painted?: null) {
    const index = this.starIndex.get(key)
    const cell = index === undefined ? undefined : this.starCells[index]
    if (index === undefined || !cell) return
    const next = { ...cell, painted: painted === null ? null : cell.colour }
    this.unpainted += (next.painted === null ? 1 : 0) - (cell.painted === null ? 1 : 0)
    this.starCells[index] = next
    this.version++
    if (next.painted === next.colour) this.damaged.delete(index)
    else this.damaged.add(index)
  }

  /**
   * Where a friend's screen is `local` ms after they arrive, as a painter's screen moves on Wplace
   * (docs/research/presence-motion.md): zoomed out, panning towards their claim; then zooming in a
   * step per viewport update; then still over the claim while they paint, nudged now and then.
   */
  private screen(friend: Friend, index: number, local: number): Rect {
    const { claim } = friend
    const cx = claim.x + claim.w / 2
    const cy = claim.y + claim.h / 2
    // The painting view: the claim with a margin, at a screen's aspect.
    const paintW = Math.max(claim.w * 1.2, claim.h * ASPECT * 1.1)
    let zoom = 1
    let x = cx
    let y = cy
    if (local < PAN_MS) {
      zoom = ARRIVE_ZOOM
      x += friend.from.x * (1 - local / PAN_MS)
      y += friend.from.y * (1 - local / PAN_MS)
    } else if (local < LOCK_MS) {
      const steps = Math.floor((local - PAN_MS) / PRESENCE_VIEWPORT_MIN_MS) + 1
      zoom = Math.max(1, ARRIVE_ZOOM * ZOOM_STEP ** steps)
    } else {
      const nudge = Math.floor((local - LOCK_MS) / NUDGE_MS)
      x += nudge && Math.round(Math.sin(nudge * 2.3 + index) * 2)
      y += nudge && Math.round(Math.cos(nudge * 1.7 + index) * 1)
    }
    const w = paintW * zoom
    const h = w / ASPECT
    return { x: x - w / 2, y: y - h / 2, w, h }
  }

  /** Friends' viewports, `elapsed` ms after the chapter came into view. `elapsed` may be Infinity. */
  viewports(elapsed: number): Viewport[] {
    return this.friends.flatMap((friend, index) => {
      const local = elapsed - index * STAGGER_MS
      if (local < 0) return []
      const { name, colour } = friend
      if (!Number.isFinite(local)) {
        return [
          { name, colour, ...this.screen(friend, index, LOCK_MS), opacity: 1, painting: true },
        ]
      }
      // The viewport as last published, gliding from the update before it.
      const tick = Math.floor(local / PRESENCE_VIEWPORT_MIN_MS)
      const at = tick * PRESENCE_VIEWPORT_MIN_MS
      const from = this.screen(friend, index, Math.max(0, at - PRESENCE_VIEWPORT_MIN_MS))
      const to = this.screen(friend, index, at)
      const t = presenceMotionProgress(local - at)
      return [
        {
          name,
          colour,
          x: lerp(from.x, to.x, t),
          y: lerp(from.y, to.y, t),
          w: lerp(from.w, to.w, t),
          h: lerp(from.h, to.h, t),
          opacity: fadeProgress(local),
          painting: at >= LOCK_MS,
        },
      ]
    })
  }

  /**
   * Let every painting friend draft and place, `elapsed` ms into the chapter. Each draft update
   * adds a few pixels; once the claim's work is all drafted, the next update places the lot.
   */
  step(elapsed: number) {
    this.friends.forEach((friend, index) => {
      const painting = elapsed - index * STAGGER_MS - LOCK_MS
      if (painting < 0) return
      const update = Math.floor(painting / PRESENCE_DRAFT_MIN_MS) + 1
      if (update === friend.update) return
      friend.update = update
      const drafted = new Set(friend.drafted.map(cellKey))
      const next = friend.work
        .map((key) => this.starCells[this.starIndex.get(key) ?? -1])
        .filter(
          (cell): cell is Cell =>
            cell !== undefined && cell.painted !== cell.colour && !drafted.has(cellKey(cell)),
        )
        .slice(0, PER_UPDATE[index % PER_UPDATE.length])
      if (next.length > 0) {
        friend.drafted = [...friend.drafted, ...next]
        return
      }
      for (const cell of friend.drafted) this.paintStar(cellKey(cell))
      friend.drafted = []
    })
  }

  /** Each friend's drafted pixels, not placed yet. */
  drafts(): Draft[] {
    return this.friends.map(({ colour, drafted }) => ({ colour, cells: drafted }))
  }
}
