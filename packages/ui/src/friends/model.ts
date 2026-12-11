/** One saved friend, as the friends menu lists them. */
export interface FriendRowModel {
  /** Their Wplace user id. */
  readonly id: number
  readonly name: string
  /** Empty when they have no alliance. */
  readonly allianceName: string
  readonly note: string
  readonly tags: readonly string[]
  /** Whether their last pixel is known, so the row offers to fly there. */
  readonly located: boolean
  /** False while this device keeps them, or an edit to them, out of sync. */
  readonly synced: boolean
}

/** A player whose form the menu opens on: a friend to edit, or a painter to add. */
export interface FriendFormModel {
  readonly id: number
  readonly name: string
  readonly note: string
  /** Comma-separated, as the tag field shows them. */
  readonly tags: string
}

/** The longest name, note and tag the store keeps. */
export interface FriendLimits {
  readonly name: number
  readonly note: number
  readonly tag: number
}

/**
 * The friends menu: the painter's friends, opened from its own control, or straight on one
 * player's form from Wplace's pixel card.
 */
export interface FriendsMenuModel {
  readonly open: boolean
  /** What the menu hangs from while open. */
  readonly anchor: Element | null
  readonly friends: readonly FriendRowModel[]
  /**
   * Opens the menu on this player's form. Each open that asks for one carries a new `key`, so
   * asking again for the same player resets the form.
   */
  readonly form?: { readonly key: number; readonly player: FriendFormModel } | undefined
  readonly limits: FriendLimits
  /** Why the last import failed, until the next one. */
  readonly importError?: string | undefined
}

export type FriendsMenuIntent =
  /**
   * Add a friend with every field, or edit the one with this id. An edit carries only the fields
   * the painter changed since the form opened, so a change synced in meanwhile keeps the rest.
   */
  | {
      readonly type: 'save'
      readonly id: number
      readonly name?: string
      readonly note?: string
      readonly tags?: string
    }
  | { readonly type: 'remove'; readonly id: number }
  | { readonly type: 'fly'; readonly id: number }
  /** The text of a CSV file the painter picked. */
  | { readonly type: 'import'; readonly text: string }
  | { readonly type: 'export' }
  /** A press outside the menu, or Escape. */
  | { readonly type: 'close' }
