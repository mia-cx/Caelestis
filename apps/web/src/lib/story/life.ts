import type { Cell } from '../demo/artwork.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

/**
 * What changes on the homepage canvas. The visitor paints the moon. When the friends chapter
 * comes into view, each friend's viewport fades in and wanders the map the way a painter pans
 * around, locks onto their claim, and then they draft and paint the stars inside it.
 */

/** Time between one friend's pixels: Wplace's cooldown, sped up. */
const PAINT_MS = 520
/** How long a draft shows before the friend places it. */
const DRAFT_MS = 300
/** Each friend arrives this long after the one before. */
const STAGGER_MS = 280
const FADE_MS = 500
/** When a viewport stops wandering and locks onto its claim, after it appears. */
const LOCK_MS = 2200
/** How long the lock-in flash lasts. */
const PULSE_MS = 360

export interface Viewport {
  readonly name: string
  readonly colour: string
  /** In cells, fractional while it moves. */
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly opacity: number
  /** 1 the moment it locks in, easing to 0. */
  readonly pulse: number
}

export interface Draft {
  readonly x: number
  readonly y: number
  readonly colour: string
}

interface Friend extends Painter {
  /** Where the viewport starts wandering from, relative to the claim. */
  readonly from: { readonly x: number; readonly y: number }
  target?: Cell
  since: number
}

const easeOut = (t: number) => 1 - (1 - t) ** 3
const clamp01 = (t: number) => Math.min(1, Math.max(0, t))

export class Life {
  readonly moon = new Map(MOON_CELLS.map((cell) => [cellKey(cell), cell]))
  readonly stars = new Map(STAR_CELLS.map((cell) => [cellKey(cell), cell]))
  private readonly friends: Friend[] = PAINTERS.map((painter, index) => ({
    ...painter,
    from: { x: [-26, 22, -14][index] ?? 0, y: [14, 18, -20][index] ?? 0 },
    since: 0,
  }))

  get moonCells(): Cell[] {
    return [...this.moon.values()]
  }

  get starCells(): Cell[] {
    return [...this.stars.values()]
  }

  /** Paint a moon pixel its template colour, or erase it. Returns whether `key` is on the moon. */
  brush(key: string, erase: boolean): boolean {
    const cell = this.moon.get(key)
    if (!cell) return false
    this.moon.set(key, { ...cell, painted: erase ? null : cell.colour })
    return true
  }

  /** Milliseconds into the friends chapter at which `friend` locks in. */
  private lockAt = (index: number) => index * STAGGER_MS + LOCK_MS

  /** Friends' viewports, `elapsed` ms after the chapter came into view. */
  viewports(elapsed: number): Viewport[] {
    return this.friends.map((friend, index) => {
      const local = elapsed - index * STAGGER_MS
      const travel = easeOut(clamp01(local / LOCK_MS))
      // A small wander on top of the glide, gone once it locks. `elapsed` may be Infinity.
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
        opacity: clamp01(local / FADE_MS),
        pulse: local >= LOCK_MS ? 1 - clamp01((local - LOCK_MS) / PULSE_MS) : 0,
      }
    })
  }

  /** Let every locked-in friend draft and paint, `elapsed` ms into the chapter at time `now`. */
  step(elapsed: number, now: number) {
    this.friends.forEach((friend, index) => {
      if (elapsed < this.lockAt(index) + PULSE_MS) return
      if (friend.target) {
        if (now - friend.since < PAINT_MS) return
        const key = cellKey(friend.target)
        const cell = this.stars.get(key)
        if (cell) this.stars.set(key, { ...cell, painted: cell.colour })
      }
      friend.target = workIn(friend.claim, this.starCells)[0]
      friend.since = now
    })
  }

  /** Pixels drafted but not placed yet, shown the way friends' drafts show in Caelestis. */
  drafts(now: number): Draft[] {
    return this.friends.flatMap((friend) =>
      friend.target && now - friend.since > PAINT_MS - DRAFT_MS
        ? [{ x: friend.target.x, y: friend.target.y, colour: friend.colour }]
        : [],
    )
  }
}
