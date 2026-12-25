/** What a worldwide board ranks. */
export type BoardKind = 'player' | 'alliance' | 'country' | 'region'
export type Period = 'today' | 'week' | 'month' | 'all-time'

export type Row = {
  /** Wplace's id of the player, alliance, country or region. */
  id: number
  name: string
  /** Pixels painted in the period. */
  pixels: number
  /** The picture's address on the museum's CDN; without one, draw a placeholder from `seed`. */
  picture?: string
  seed?: string
  /** A player's alliance. */
  alliance?: { id: number; name: string }
  /** The country whose flag a player shows, or a region's country. */
  country?: number
  /** Where a region is, in canvas pixels: its centre. */
  at?: [x: number, y: number]
}

/** A board as it stood at `at`, in Unix milliseconds, in rank order. */
export type Ranking = { at: number; rows: Row[] }

/** An alliance's headquarters on the map, in canvas pixels. */
export type Headquarters = {
  alliance: number
  name: string
  at: [x: number, y: number]
  picture?: string
  seed?: string
  /** When it was first recorded like this, in Unix milliseconds. */
  since: number
  /** Pixels its alliance had painted: where headquarters crowd, the most painted goes first. */
  pixels?: number
}

export type Alliance = {
  id: number
  name: string
  /** Plain text. */
  description: string
  pixels: number
  members: number
  /** Unix milliseconds. */
  created: number
  picture?: string
  banner?: string
  seed?: string
  /** `at` is where its pin stands on the world map, in canvas pixels. `image` is the headquarters
   * itself: a canvas of the alliance's own, apart from the world map, as last recorded. Without
   * one, nothing was painted there. */
  headquarters?: { at: [x: number, y: number]; image?: string }
  /** When this was recorded, in Unix milliseconds. */
  recorded: number
}

/** Every answer is what was last recorded at or before `t` (Unix milliseconds), or undefined when
 * nothing was: before recording began, or in a period with no record yet. */
export interface Rankings {
  /** When the first of each was recorded, in Unix milliseconds. */
  readonly start: { boards: number; alliances: number }
  world(
    kind: BoardKind,
    period: Period,
    t: number,
    signal?: AbortSignal,
  ): Promise<Ranking | undefined>
  /** Who painted most in a region on the UTC day of `t`. Wplace's region number. */
  region(
    region: number,
    kind: 'player' | 'alliance',
    t: number,
    signal?: AbortSignal,
  ): Promise<Ranking | undefined>
  headquarters(t: number, signal?: AbortSignal): Promise<Headquarters[] | undefined>
  alliance(id: number, t: number, signal?: AbortSignal): Promise<Alliance | undefined>
}
