import type { DockId, ItemSize, LayoutRect, StageDockId } from '@caelestis/shared'

/** One control or widget as edit layout shows it: a handle over where it sits on screen. */
export interface EditLayoutItem {
  readonly id: string
  readonly label: string
  /** Wplace's own controls and Caelestis's are told apart by their handle's marker. */
  readonly owner: 'wplace' | 'caelestis'
  readonly rect: LayoutRect
}

/** An item as a chip, in the hidden tray or a dock's overflow menu, to drag back out. */
export interface EditLayoutChip {
  readonly id: string
  readonly label: string
}

/** Which way a popover opens from its anchor, and which way an overflow caret points. */
export type EditLayoutSide = 'down' | 'up' | 'left' | 'right'

/** The overlay over a stage: overflow buttons always, and edit layout itself while it's open. */
export interface EditLayoutModel {
  readonly editing: boolean
  /** Each dock that overflows, with its button. `open` while its menu shows. */
  readonly overflow: readonly {
    readonly dock: DockId
    readonly rect: LayoutRect
    readonly side: EditLayoutSide
    readonly open: boolean
  }[]
  /** The rest is for edit layout only. */
  readonly items: readonly EditLayoutItem[]
  /** Every dock on screen, the panel's rail included while the panel is open. */
  readonly zones: readonly {
    readonly dock: StageDockId
    readonly rect: LayoutRect
    readonly target: boolean
  }[]
  readonly hidden: readonly EditLayoutChip[]
  /** Whether a drop now would hide the dragged item. */
  readonly trayTarget: boolean
  readonly selected?: string
  readonly dragging?: string
  /** Where a drop now would float the dragged item. */
  readonly guide?: LayoutRect
  /** The tapped item's sizes and Hide, beside its dock. */
  readonly toolbar?: {
    readonly id: string
    readonly label: string
    readonly anchor: LayoutRect
    readonly side: EditLayoutSide
    readonly size: ItemSize
    readonly sizes: readonly ItemSize[]
    readonly hideable: boolean
  }
  /** A dock's overflowed items, opened from its overflow button in edit layout. */
  readonly overflowMenu?: {
    readonly dock: DockId
    readonly anchor: LayoutRect
    readonly side: EditLayoutSide
    readonly items: readonly EditLayoutChip[]
  }
}

export type EditLayoutIntent =
  /**
   * The pointer at (x, y) is carrying an item, from a handle or a chip, grabbed where it was first
   * pressed. `overTray` while it's over the hidden tray.
   */
  | {
      readonly type: 'drag'
      readonly id: string
      readonly from: 'item' | 'chip'
      readonly grab: { readonly x: number; readonly y: number }
      readonly x: number
      readonly y: number
      readonly overTray: boolean
    }
  | { readonly type: 'drop' }
  /** An item was pressed and let go without moving: open its toolbar. */
  | { readonly type: 'tap'; readonly id: string }
  | { readonly type: 'size'; readonly id: string; readonly size: ItemSize }
  | { readonly type: 'hide'; readonly id: string }
  | { readonly type: 'overflow'; readonly dock: DockId }
  /** A press on the stage itself, outside every item and popover. */
  | { readonly type: 'dismiss' }
  | { readonly type: 'done' }
  | { readonly type: 'cancel' }
  | { readonly type: 'reset' }
