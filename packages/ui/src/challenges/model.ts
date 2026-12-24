/** How rare Wplace makes a sticker. */
export type StickerRarity = 'common' | 'rare' | 'epic' | 'legendary'

/** One sticker another painter offers a race for. */
export interface ChallengeModel {
  /** Names the challenge in the `go` intent. */
  readonly key: string
  readonly sticker: string
  /** Absent for a sticker Caelestis doesn't know. */
  readonly rarity: { readonly id: StickerRarity; readonly label: string } | undefined
  /** Whose village it is in. */
  readonly village: string
}

/** The Christmas event's challenges, opened from their own control. */
export interface ChallengesModel {
  readonly open: boolean
  /** What the menu hangs from while open. */
  readonly anchor: Element | null
  /** The painter takes part in the event. */
  readonly joined: boolean
  /**
   * Reading the villages again: `ready` to, `busy` with it, `failed` when none could be read, or
   * `unavailable` before there are any.
   */
  readonly refresh: 'ready' | 'busy' | 'failed' | 'unavailable'
  /** Challenges for stickers the painter's album misses, in the order to list them. */
  readonly missing: readonly ChallengeModel[]
  /** The other challenges, in the order to list them. */
  readonly others: readonly ChallengeModel[]
}

export type ChallengesIntent =
  /** Move the map to the challenge's village, clear of what the menu `covers`. */
  | { readonly type: 'go'; readonly key: string; readonly covers: DOMRect }
  /** Read every village again. */
  | { readonly type: 'refresh' }
  /** Escape in the menu, or what it hangs from is gone. */
  | { readonly type: 'close' }
