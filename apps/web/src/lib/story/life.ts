import { PRESENCE_DRAFT_MIN_MS } from '@caelestis/shared'
import type { Cell } from '../demo/artwork.js'
import { friendPeers, type Viewport, viewportsAt, wandererPeers } from './peers.js'
import { Sky, type TileUrl } from './sky.js'
import { cellKey, MOON_CELLS, PAINTERS, type Painter, STAR_CELLS, workIn } from './world.js'

export type { Viewport }

/**
 * What changes on the homepage canvas. The visitor paints the moon and the stars. On the friends
 * slide, painters' screens move as recorded on Wplace (`peers.ts`): three friends arrive, settle
 * on their claims and paint, drafting pixels and placing them, while others roam the map around.
 * Drafts update every `PRESENCE_DRAFT_MIN_MS`, as peers' drafts do in the extension.
 */

/** Pixels each friend adds to their draft per draft update: painters add three to six. */
const PER_UPDATE = [4, 3, 5]

export interface Draft {
  readonly colour: Painter['colour']
  readonly cells: readonly Cell[]
}

interface Friend extends Painter {
  /** The claim's template cells, by key: the only stars this friend paints. */
  readonly work: readonly string[]
  /** When they start painting, after the slide comes into view. */
  readonly paintsAt: number
  drafted: Cell[]
  /** The draft update the friend last published. */
  update: number
}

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
  /** The friends' screens and everyone else's on the map. */
  private readonly peers = [...friendPeers(PAINTERS), ...wandererPeers()]
  private readonly friends: Friend[] = PAINTERS.map((painter, index) => {
    const peer = this.peers[index]
    return {
      ...painter,
      work: workIn(painter.claim, STAR_CELLS).map(cellKey),
      paintsAt: (peer?.start ?? 0) + (peer?.paintsAt ?? 0),
      drafted: [],
      update: 0,
    }
  })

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

  /** Every painter's screen, `elapsed` ms after the slide came into view: friends and others. */
  viewports(elapsed: number): Viewport[] {
    return viewportsAt(this.peers, elapsed)
  }

  /**
   * Let every painting friend draft and place, `elapsed` ms into the chapter. Each draft update
   * adds a few pixels; once the claim's work is all drafted, the next update places the lot.
   */
  step(elapsed: number) {
    this.friends.forEach((friend, index) => {
      const painting = elapsed - friend.paintsAt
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
