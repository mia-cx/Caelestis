import {
  fadeProgress,
  PRESENCE_DRAFT_MIN_MS,
  PRESENCE_VIEWPORT_MIN_MS,
  presenceMotionProgress,
} from '@caelestis/shared'
import type { Cell } from '../demo/artwork.js'
import { Sky } from './sky.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

/**
 * What changes on the homepage canvas. The visitor paints the moon and the stars. When the
 * friends chapter comes into view, each friend arrives browsing, panning and zooming around the
 * map, settles on their claim and starts painting, then drafts pixels and places them.
 *
 * Friends move the way peers move in the extension: a painter's client publishes its viewport at
 * most every `PRESENCE_VIEWPORT_MIN_MS` and its drafts every `PRESENCE_DRAFT_MIN_MS`, and each
 * viewport update glides from where it was drawn with the userscript's own curve.
 */

/** Pixels a friend drafts before placing them together. */
const BATCH = 4
/** Pixels added to a friend's draft between two of its draft updates. */
const PER_UPDATE = 2
/** Each friend arrives this long after the one before. */
const STAGGER_MS = 280
/** How long a friend browses before settling on their claim to paint, after arriving. */
const LOCK_MS = 2400
/** A friend's screen, as a multiple of their claim: what they see around what they paint. */
const SCREEN = 1.15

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

const smoothstep = (t: number) => {
  const x = Math.min(1, Math.max(0, t))
  return x * x * (3 - 2 * x)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export class Life {
  readonly moon = new Map(MOON_CELLS.map((cell) => [cellKey(cell), cell]))
  /** Every star cell, in a stable order; painting replaces a cell in place. */
  readonly starCells: Cell[] = [...STAR_CELLS]
  /** The sky's chunk index and far-zoom tiles, over `starCells`. */
  readonly sky = new Sky(this.starCells)
  private readonly starIndex = new Map(STAR_CELLS.map((cell, index) => [cellKey(cell), index]))
  /** Stars that disagree with the canvas: painted wrong, or not painted. Markers only look here. */
  readonly damaged = new Set(
    STAR_CELLS.flatMap((cell, index) => (cell.painted === cell.colour ? [] : [index])),
  )
  private unpainted = STAR_CELLS.filter((cell) => cell.painted === null).length
  private readonly friends: Friend[] = PAINTERS.map((painter, index) => ({
    ...painter,
    from: { x: [-30, 26, -18][index] ?? 0, y: [16, 20, -24][index] ?? 0 },
    work: workIn(painter.claim, STAR_CELLS).map(cellKey),
    drafted: [],
    update: 0,
  }))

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
    if (next.painted === next.colour) this.damaged.delete(index)
    else this.damaged.add(index)
  }

  /**
   * Where a friend's screen is `local` ms after they arrive: browsing in from afar while zooming
   * in and out, then settled on the claim with small pans and zooms while they paint.
   */
  private screen(friend: Friend, index: number, local: number): Rect {
    const { claim } = friend
    const settle = smoothstep(local / LOCK_MS)
    const phase = index * 1.7
    // Zoomed far out on arrival, breathing in and out, closing to the painting zoom.
    const zoom = lerp(2.2, 1, settle) + Math.sin(local / 520 + phase) * lerp(0.35, 0.04, settle)
    const driftX = Math.sin(local / 700 + phase) * lerp(6, 1.2, settle)
    const driftY = Math.cos(local / 830 + phase) * lerp(4, 0.8, settle)
    const w = claim.w * SCREEN * zoom
    const h = claim.h * SCREEN * zoom
    const cx = claim.x + claim.w / 2 + friend.from.x * (1 - settle) + driftX
    const cy = claim.y + claim.h / 2 + friend.from.y * (1 - settle) + driftY
    return { x: cx - w / 2, y: cy - h / 2, w, h }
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
   * Let every painting friend draft and place, `elapsed` ms into the chapter. A friend's draft
   * grows with each draft update, and once it is full the next update places it.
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
        .slice(0, PER_UPDATE)
      // A full draft, or the last of the claim's work, gets placed.
      if (friend.drafted.length >= BATCH || (next.length === 0 && friend.drafted.length > 0)) {
        for (const cell of friend.drafted) this.paintStar(cellKey(cell))
        friend.drafted = []
        return
      }
      friend.drafted = [...friend.drafted, ...next]
    })
  }

  /** Each friend's drafted pixels, not placed yet. */
  drafts(): Draft[] {
    return this.friends.map(({ colour, drafted }) => ({ colour, cells: drafted }))
  }
}
