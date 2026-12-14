import type { AlarmKind, ColourProgress, Progress } from '@caelestis/shared'
import type { ContextMenuItem, ContextMenuModel } from '../foundations/context-menu.js'
import type { IconName } from '../foundations/icons.svelte.js'
import type { PaceWindowKey } from '../progress/history/progress-pace.js'
import type { HistorySource } from '../progress/history/scope-sources.js'

export type TreeIcon = Extract<
  IconName,
  | 'tag'
  | 'folder'
  | 'image'
  | 'server'
  | 'search'
  | 'createFolder'
  | 'uploadFile'
  | 'extension'
  | 'kebab'
  | 'palette'
  | 'check'
  | 'rename'
  | 'move'
  | 'trash'
  | 'eye'
  | 'eyeOff'
  | 'expandMore'
  | 'expandLess'
  | 'reset'
  | 'download'
  | 'fitScreen'
  | 'flag'
  | 'snowflake'
  | 'taskAlt'
  | 'tune'
  | 'flyTo'
  | 'capture'
  | 'snapshot'
  | 'newTemplate'
>

export interface TreeActionModel {
  readonly id: string
  readonly label: string
  readonly icon: TreeIcon
  /** Return from the popout before opening the canvas or native file picker. */
  readonly returnToCanvas?: boolean
  /** The button opens a menu of its own, through a `context-menu` intent carrying this action's id. */
  readonly menu?: boolean
}

/** Palette indices for a template preview, at whatever resolution the caller has. */
export interface TreePreviewArt {
  readonly width: number
  readonly height: number
  readonly indices: Uint8Array
}

export interface TreeRowModel {
  readonly favourites?: FavouritesModel
  readonly type: 'row'
  readonly key: string
  readonly name: string
  readonly icon: Extract<TreeIcon, 'folder' | 'image' | 'server'>
  readonly depth: number
  readonly branches?: readonly boolean[]
  readonly parentKey: string | null
  readonly container: boolean
  readonly expanded: boolean
  readonly forceExpanded?: boolean
  readonly visible: boolean
  readonly muted?: boolean
  readonly meta?: string
  readonly preview?: {
    /** The template's size, for the caption and aspect ratio. */
    readonly width: number
    readonly height: number
    /** Pixels to draw: the artwork or a smaller copy of it. */
    readonly art?: TreePreviewArt | undefined
    /** Fetch `art` when it is absent and the preview scrolls into view. */
    readonly loadArt?: (() => Promise<TreePreviewArt | undefined>) | undefined
    readonly ownership: string
  }
  /** Includes descendants hidden by collapsed folders or search. */
  readonly descendantAlarmKind?: AlarmKind | undefined
  readonly lifecycle?: {
    readonly finished: boolean
    readonly frozen: boolean
    readonly griefed: boolean
    readonly alarmKind?: AlarmKind | undefined
    readonly pixelsLost?: number | undefined
  }
  readonly progress?: Progress
  /** Per palette colour; names and swatches come from the palette. */
  readonly colourProgress?: readonly ColourProgress[]
  /** The published templates whose summed progress over time Expand progress graphs. */
  readonly history?: readonly HistorySource[]
  /** Fly to the template: the artwork and a heading button in grid, the first row action in tree. */
  readonly navigate?: TreeActionModel
  readonly actions?: readonly TreeActionModel[]
  readonly contextMenu?: boolean
  readonly draggable?: boolean
  /** The row may move under another parent, and, on a folder, take rows dropped inside it. */
  readonly canReparent?: boolean
}

/** Who keeps a template among their favourites, and what the current painter may change. */
export interface FavouritesModel {
  /** False until an authoritative collection has arrived. */
  readonly known?: boolean
  readonly people: readonly import('@caelestis/shared').PainterIdentity[]
  readonly mine: boolean
  readonly canAssign: boolean
  readonly canClaim: boolean
}

export interface TreeNoticeModel {
  readonly type: 'notice'
  readonly key: string
  readonly depth: number
  readonly branches?: readonly boolean[]
  readonly text: string
  readonly action?: TreeActionModel
}

export interface TreeStandaloneActionModel {
  readonly type: 'action'
  readonly key: string
  readonly depth: number
  /** A text button, led by the icon when one is set. */
  readonly action: Omit<TreeActionModel, 'icon'> & { readonly icon?: TreeIcon }
  readonly variant: 'compact' | 'ghost'
  readonly title: string
}

export type TreeEntryModel = TreeRowModel | TreeNoticeModel | TreeStandaloneActionModel

export type TreeSortModel = import('@caelestis/shared').TemplateSortOrder

export interface TemplateTreeModel {
  readonly query: string
  readonly sort: TreeSortModel
  /** The saved layout, with a tree/grid switcher in the toolbar; absent where only the tree is offered. */
  readonly displayMode?: 'tree' | 'grid' | undefined
  /** The window every progress graph's pace line and finish estimate average over. */
  readonly paceWindow?: PaceWindowKey | undefined
  readonly filters?: import('@caelestis/shared').TemplateFilters
  readonly serverFiltersAvailable?: boolean
  readonly tagOptions?: readonly {
    readonly id: string
    readonly name: string
    readonly owner: string
  }[]
  readonly entries: readonly TreeEntryModel[]
  /** The template row at the centre of the active canvas. */
  readonly focusedKey?: string
  readonly renamingKey?: string
  readonly contextMenu?: TreeContextMenuModel
  readonly operation?: TreeOperationModel
}

export interface TreeContextMenuItemModel extends ContextMenuItem {
  readonly icon: TreeIcon
  readonly returnToCanvas?: boolean
}

export interface TreeContextMenuModel extends ContextMenuModel<TreeContextMenuItemModel> {
  /** The row whose actions this menu presents. */
  readonly rowKey: string
  /** The row action whose own menu this is; absent for the row's menu. */
  readonly actionId?: string
}

export interface TreeOperationOptionModel {
  readonly value: string
  readonly label: string
}

export interface TreeOperationModel {
  readonly id: string
  readonly label: string
  readonly options?: readonly TreeOperationOptionModel[]
  readonly note?: string
  readonly confirmLabel?: string
  readonly pending?: boolean
  readonly cancellable?: boolean
}

export type TemplateTreeIntent =
  | {
      /** Add (`release: false`) or remove a favourite; `person` names someone other than the current painter. */
      readonly type: 'favourite'
      readonly key: string
      readonly release: boolean
      readonly person?: import('@caelestis/shared').PainterIdentity
    }
  | { readonly type: 'display-mode'; readonly mode: 'tree' | 'grid' }
  | { readonly type: 'pace-window'; readonly window: PaceWindowKey }
  | { readonly type: 'search'; readonly query: string }
  | { readonly type: 'sort'; readonly sort: TreeSortModel }
  | { readonly type: 'filter'; readonly filters: import('@caelestis/shared').TemplateFilters }
  | { readonly type: 'toggle-expanded'; readonly key: string }
  | { readonly type: 'toggle-visible'; readonly key: string; readonly visible: boolean }
  /** `returnToCanvas` echoes the action's own flag, so a popout host can dock before acting. */
  | {
      readonly type: 'action'
      readonly key: string
      readonly actionId: string
      readonly returnToCanvas: boolean
    }
  /** Open the row's menu at a point, or with `actionId` that `menu` action's own menu. */
  | {
      readonly type: 'context-menu'
      readonly key: string
      readonly x: number
      readonly y: number
      readonly actionId?: string
    }
  | { readonly type: 'rename'; readonly key: string; readonly name: string }
  | { readonly type: 'cancel-rename'; readonly key: string }
  | { readonly type: 'drag-state'; readonly active: boolean }
  | {
      readonly type: 'context-menu-action'
      readonly menuId: string
      readonly actionId: string
      readonly returnToCanvas: boolean
    }
  | { readonly type: 'dismiss-context-menu'; readonly menuId: string }
  | {
      readonly type: 'tree-operation-confirm'
      readonly operationId: string
      readonly value: string
    }
  | { readonly type: 'tree-operation-cancel'; readonly operationId: string }
  | {
      readonly type: 'drop'
      readonly draggedKey: string
      readonly targetKey: string
      readonly position: 'before' | 'inside' | 'after'
    }
