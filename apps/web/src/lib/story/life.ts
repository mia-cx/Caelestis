import type { Cell } from '../demo/artwork.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

/**
 * What changes on the homepage canvas. The visitor paints the moon. When the friends chapter
 * comes into view, each friend's viewport fades in and pans the map while they browse, settles
 * on their claim and switches to painting, and then they draft a few pixels and place them.
 */

/** Time between one friend's drafted pixels. */
const DRAFT_MS = 220
/** How long a full draft shows before the friend places it: Wplace's cooldown, sped up. */
const PLACE_MS = 700
/** Pixels a friend drafts before placing them together. */
const BATCH = 4
/** Each friend arrives this long after the one before. */
const STAGGER_MS = 280
/** Arrival fade, the userscript's (gl/fade.ts). */
const FADE_MS = 300
/** When a viewport stops panning and its painter starts painting, after it appears. */
const LOCK_MS = 2200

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
  /** Where the viewport starts panning from, relative to the claim. */
  readonly from: { readonly x: number; readonly y: number }
  drafted: Cell[]
  since: number
}

const easeOut = (t: number) => 1 - (1 - t) ** 3
/** Cubic ease-in-out, like the userscript's fade. */
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
const clamp01 = (t: number) => Math.min(1, Math.max(0, t))

export class Life {
  readonly moon = new Map(MOON_CELLS.map((cell) => [cellKey(cell), cell]))
  readonly stars = new Map(STAR_CELLS.map((cell) => [cellKey(cell), cell]))
  private readonly friends: Friend[] = PAINTERS.map((painter, index) => ({
    ...painter,
    from: { x: [-26, 22, -14][index] ?? 0, y: [14, 18, -20][index] ?? 0 },
    drafted: [],
    since: 0,
  }))

  get moonCells(): Cell[] {
    return [...this.moon.values()]
  }

  get starCells(): Cell[] {
    return [...this.stars.values()]
  }

  /** Paint a template pixel its colour, or erase it: the moon's, and with `stars` the sky's too. */
  brush(key: string, erase: boolean, stars = false) {
    const layer = this.moon.has(key) ? this.moon : stars ? this.stars : undefined
    const cell = layer?.get(key)
    if (cell) layer?.set(key, { ...cell, painted: erase ? null : cell.colour })
  }

  /** Friends' viewports, `elapsed` ms after the chapter came into view. */
  viewports(elapsed: number): Viewport[] {
    return this.friends.map((friend, index) => {
      const local = elapsed - index * STAGGER_MS
      const travel = easeOut(clamp01(local / LOCK_MS))
      // A small wander on top of the glide, gone once it settles. `elapsed` may be Infinity.
      const wobble = travel < 1 ? (1 - travel) * 3 : 0
      const swayX = wobble && Math.sin(local / 300 + index) * wobble
      const swayY = wobble && Math.cos(local / 360 + index) * wobble
      const { claim } = friend
      return {
        name: friend.name,
        colour: friend.colour,
        x: claim.x + friend.from.x * (1 - travel) + swayX,
        y: claim.y + friend.from.y * (1 - travel) + swayY,
        w: claim.w,
        h: claim.h,
        opacity: easeInOut(clamp01(local / FADE_MS)),
        painting: local >= LOCK_MS,
      }
    })
  }

  /** Let every painting friend draft and place, `elapsed` ms into the chapter at time `now`. */
  step(elapsed: number, now: number) {
    this.friends.forEach((friend, index) => {
      if (elapsed < index * STAGGER_MS + LOCK_MS) return
      const drafted = new Set(friend.drafted.map(cellKey))
      const next = workIn(friend.claim, this.starCells).find((cell) => !drafted.has(cellKey(cell)))
      if (next && friend.drafted.length < BATCH) {
        if (now - friend.since < DRAFT_MS) return
        friend.drafted.push(next)
      } else {
        if (friend.drafted.length === 0 || now - friend.since < PLACE_MS) return
        for (const cell of friend.drafted)
          this.stars.set(cellKey(cell), { ...cell, painted: cell.colour })
        friend.drafted = []
      }
      friend.since = now
    })
  }

  /** Each friend's drafted pixels, not placed yet. */
  drafts(): Draft[] {
    return this.friends.map(({ colour, drafted }) => ({ colour, cells: drafted }))
  }
}
