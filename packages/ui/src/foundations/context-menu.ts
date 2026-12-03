import type { IconName } from './icons.svelte.js'

/** One row of a `ContextMenu`: an action, or a submenu when it has `children`. */
export interface ContextMenuItem {
  readonly id: string
  readonly label: string
  /** The glyph in the leading icon column. */
  readonly icon?: IconName
  /** A colour swatch in the leading icon column instead of a glyph, such as a painter's colour. */
  readonly colour?: string
  /** Consecutive items sharing a group sit together; a hairline separates one group from the next. */
  readonly group?: string
  readonly danger?: boolean
  /** Present on a `menuitemcheckbox` row, carrying the state the action toggles. */
  readonly checked?: boolean
  /** A submenu the row opens on hover, tap, Enter, or ArrowRight instead of running an action. */
  readonly children?: readonly this[]
}

/** A context menu open at a viewport point. A new `id` is a new menu: focus moves into it. */
export interface ContextMenuModel<Item extends ContextMenuItem = ContextMenuItem> {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly items: readonly Item[]
}
