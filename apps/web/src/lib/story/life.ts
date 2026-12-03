import type { Cell } from '../demo/artwork.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

/**
 * What happens on the story's canvas over time. On the moon, a griefer drops wrong pixels and a
 * painter puts each one right, so the markers come and go. In the alliance's stretch of sky, each
 * painter drafts the next pixel in their claim and then paints it.
 */

const GRIEF = ['#ED1C24', '#13E67B', '#AA38B9', '#E45C1A']
/** Time between one painter's pixels: Wplace's cooldown, sped up. */
const PAINT_MS = 520
/** How long a draft shows before the painter places it. */
const DRAFT_MS = 300
/** How long the moon stays clean before the next grief. */
const CALM_MS = 1600
const GRIEF_PIXELS = 5

export interface Cursor {
  readonly name: string
  readonly colour: string
  /** In cells, fractional while gliding. */
  readonly x: number
  readonly y: number
}

export interface Draft {
  readonly x: number
  readonly y: number
  readonly colour: string
}

interface Worker {
  readonly name: string
  readonly colour: string
  readonly claim?: Painter['claim']
  x: number
  y: number
  target?: Cell
  /** When the current target was drafted. */
  since: number
}

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

export class Life {
  readonly moon = new Map(MOON_CELLS.map((cell) => [cellKey(cell), cell]))
  readonly stars = new Map(STAR_CELLS.map((cell) => [cellKey(cell), cell]))
  private readonly roll = random(3)
  private calmSince = 0
  private readonly moonPainter: Worker = {
    name: 'patch',
    colour: '#F38DA9',
    x: 14,
    y: 4,
    since: 0,
  }
  private readonly allies: Worker[] = PAINTERS.map((painter) => ({
    name: painter.name,
    colour: painter.colour,
    claim: painter.claim,
    x: painter.claim.x + painter.claim.w / 2,
    y: painter.claim.y + painter.claim.h / 2,
    since: 0,
  }))

  /** Grieve the moon once up front, so the first frame already has markers. */
  constructor() {
    this.grieve()
  }

  get moonCells(): Cell[] {
    return [...this.moon.values()]
  }

  get starCells(): Cell[] {
    return [...this.stars.values()]
  }

  private grieve() {
    const cells = [...this.moon.values()]
    for (let n = 0; n < GRIEF_PIXELS; n++) {
      const cell = cells[Math.floor(this.roll() * cells.length)]
      if (!cell) continue
      const colour = GRIEF[Math.floor(this.roll() * GRIEF.length)] ?? null
      this.moon.set(cellKey(cell), { ...cell, painted: colour })
    }
  }

  /** Move one worker: glide toward the target, draft it, then paint it and pick the next. */
  private work(
    worker: Worker,
    cells: Map<string, Cell>,
    todo: () => Cell | undefined,
    now: number,
  ) {
    if (worker.target) {
      worker.x += (worker.target.x + 0.5 - worker.x) * 0.2
      worker.y += (worker.target.y + 0.5 - worker.y) * 0.2
      if (now - worker.since < PAINT_MS) return
      const key = cellKey(worker.target)
      const cell = cells.get(key)
      if (cell) cells.set(key, { ...cell, painted: cell.colour })
      worker.target = undefined
    }
    worker.target = todo()
    worker.since = now
  }

  /** Advance to `now` (ms). */
  step(now: number) {
    const moonTodo = () => [...this.moon.values()].find((cell) => cell.painted !== cell.colour)
    this.work(this.moonPainter, this.moon, moonTodo, now)
    if (!this.moonPainter.target) {
      if (this.calmSince === 0) this.calmSince = now
      else if (now - this.calmSince > CALM_MS) {
        this.grieve()
        this.calmSince = 0
      }
    }
    for (const ally of this.allies) {
      const claim = ally.claim
      if (!claim) continue
      this.work(ally, this.stars, () => workIn(claim, [...this.stars.values()])[0], now)
    }
  }

  /** Painters with a pixel to place: the moon's painter, then the alliance. */
  get cursors(): Cursor[] {
    return [this.moonPainter, ...this.allies].map(({ name, colour, x, y }) => ({
      name,
      colour,
      x,
      y,
    }))
  }

  /** Pixels drafted but not placed yet, shown the way peers' drafts show in Caelestis. */
  drafts(now: number): Draft[] {
    return [this.moonPainter, ...this.allies].flatMap((worker) =>
      worker.target && now - worker.since > PAINT_MS - DRAFT_MS
        ? [{ x: worker.target.x, y: worker.target.y, colour: worker.colour }]
        : [],
    )
  }
}
