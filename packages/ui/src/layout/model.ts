import type { DockId, ItemSize, LayoutRect, Side, StageDockId } from '@caelestis/shared'

/** One control or widget as edit layout shows it: a handle over where it sits on screen. */
export interface EditLayoutItem {
  readonly id: string
  readonly label: string
  /** Wplace's own controls and Caelestis's are told apart by their handle's marker. */
  readonly owner: 'wplace' | 'caelestis'
  readonly rect: LayoutRect
  /** False when a click would end edit layout: it still drags and opens its size, but a click does nothing. */
  readonly pressable?: false
  /** On a rail that scrolls: a finger swiping up or down over it scrolls the rail rather than carrying it. */
  readonly swipes?: true
}

/** An item as a chip, in the hidden tray or a dock's overflow menu, to drag back out. */
export interface EditLayoutChip {
  readonly id: string
  readonly label: string
}

/** Which way a popover opens from its anchor, and which way an overflow caret points. */
export type EditLayoutSide = Side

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
  /** The bar stays below this: the panel's rail, which shares the middle of a phone's screen with it. */
  readonly barFrom?: number
  readonly items: readonly EditLayoutItem[]
  /** Every dock on screen, the panel's rail included while the panel is open, and the open group. */
  readonly zones: readonly {
    readonly dock: StageDockId | 'group'
    readonly rect: LayoutRect
    readonly target: boolean
  }[]
  /**
   * What scrolls under wheel and touch input, to bring its lower docks into view: an open menu, and
   * the panel's rail on a short screen.
   */
  readonly scrollable?: readonly LayoutRect[]
  /** Every saved layout, by name, and the one being edited, which is the one shown. */
  readonly layouts?: {
    readonly items: readonly { readonly id: string; readonly name: string }[]
    readonly active: string
  }
  readonly hidden: readonly EditLayoutChip[]
  /** Whether a drop now would hide the dragged item. */
  readonly trayTarget: boolean
  readonly selected?: string
  readonly dragging?: string
  /** The control or group a drop now would group the dragged control with. */
  readonly grouping?: string
  /** Where a drop now would float the dragged item. */
  readonly guide?: LayoutRect
  /** The selected item's sizes, Hide and grouping, beside its dock. */
  readonly toolbar?: {
    readonly id: string
    readonly label: string
    readonly anchor: LayoutRect
    readonly side: EditLayoutSide
    readonly size: ItemSize
    /** None for a control in a group, which takes its group's. */
    readonly sizes: readonly ItemSize[]
    readonly hideable: boolean
    /** The groups and controls it can be grouped with. */
    readonly groupWith: readonly EditLayoutChip[]
    /** What it undoes, if anything: the group it is, or its place in one. */
    readonly ungroups?: 'group' | 'control'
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
  /** An item was right-clicked, or its handle pressed from the keyboard: open its toolbar. */
  | { readonly type: 'select'; readonly id: string }
  | { readonly type: 'size'; readonly id: string; readonly size: ItemSize }
  | { readonly type: 'hide'; readonly id: string }
  /** Group a control with a group or another control. */
  | { readonly type: 'group'; readonly id: string; readonly with: string }
  /** Undo a group, or take a control out of the one it's in. */
  | { readonly type: 'ungroup'; readonly id: string }
  | { readonly type: 'overflow'; readonly dock: DockId }
  /** A press on the stage itself, outside every item and popover. */
  | { readonly type: 'dismiss' }
  | { readonly type: 'done' }
  /** Leave edit layout, undoing everything since it opened: arrangements and layouts alike. */
  | { readonly type: 'cancel' }
  | { readonly type: 'reset' }
  /** Edit, and show, another saved layout. */
  | { readonly type: 'layout-switch'; readonly id: string }
  /** A new layout matching the default, edited next. */
  | { readonly type: 'layout-new' }
  /** A copy of the layout being edited, edited next. */
  | { readonly type: 'layout-duplicate' }
  | { readonly type: 'layout-rename'; readonly name: string }
  /** Delete the layout being edited and edit another; the last layout stays. */
  | { readonly type: 'layout-delete' }
