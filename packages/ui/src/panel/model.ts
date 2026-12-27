import type { PresenceBanScope } from '@caelestis/shared'
import type { AppearanceEditorIntent, AppearanceEditorModel } from '../appearance/model.js'
import type { SettingsIntent, SettingsModel } from '../settings/model.js'
import type { TemplateTreeIntent, TemplateTreeModel } from '../tree/model.js'

export type PanelView = 'tree' | 'settings' | 'appearance'

/** A page open inside Settings or Appearance, which the panel's header leads back from. */
export interface PanelCrumb {
  readonly id: string
  readonly title: string
}

export interface PanelModel {
  readonly view: PanelView
  readonly title?: string
  readonly showSettings?: boolean
  /**
   * The side of the screen the panel opens on, beside the rail its button is in. It slides in from
   * that edge and resizes from the other. Absent for the alliance drawer, which opens on the right.
   */
  readonly side?: 'left' | 'right'
  /**
   * Whether the panel has its own rail on its screen-edge side. The host slots its controls in as
   * `rail` and its Appearance and Settings buttons as `rail-end`, which then leave the header.
   */
  readonly rail?: boolean
  /**
   * While edit layout is open the panel stays docked and dims all but its rail's controls, which
   * edit layout arranges. A popped-out panel docks back.
   */
  readonly editingLayout?: boolean
  /** Whether only the rail's dock shows, as on a phone in edit layout, to leave the map's docks clear. */
  readonly railOnly?: boolean
  /** The panel's whole width, rail included. Equal min and max widths leave nothing to resize. */
  readonly width: number
  readonly minWidth: number
  readonly maxWidth: number
  readonly tree?: TemplateTreeModel
  readonly drawers?: PanelDrawersModel
  readonly appearance?: AppearanceEditorModel
  readonly settings?: SettingsModel
}

/** The drawers under the template tree: Favourites, and Painters while presence is connected. */
export interface PanelDrawersModel {
  /** The favourite templates, as a toolbar-less tree. */
  readonly tree: TemplateTreeModel
  readonly error: string
  readonly canShowOthers: boolean
  /** Whether Favourites lists everyone's favourites, not just the painter's own. */
  readonly showOthers: boolean
  readonly presence?: PresenceSummaryModel
}

/** One painter near the viewport, as the Painters drawer lists them. */
export interface PainterRowModel {
  /** Their presence session; stable across renders. */
  readonly key: string
  readonly name: string
  readonly userId: number
  /** The painter's presence colour, as CSS. */
  readonly colour: string
  /** On an event server, the event team they are on, with its colour as CSS. */
  readonly team?: { readonly name: string; readonly colour: string }
  /** What they are up to: "painting 120 px", "browsing", or "online" without a viewport. */
  readonly activity: string
  /** Whether Fly to has somewhere to go: their drafted pixels or their viewport. */
  readonly canFly: boolean
  /**
   * Where this painter can ban them, as an administrator of a server that sees them: `event` on an
   * event server's canvas, `server` on any. Absent or empty offers no ban.
   */
  readonly banScopes?: readonly PresenceBanScope[]
}

/** Someone banned from a server this painter administers, with Unban. */
export interface BannedRowModel {
  /** Their server, Wplace account and ban scope; stable across renders. */
  readonly key: string
  readonly name: string
  readonly userId: number
  /** Whether they are banned from the event or from the whole server. */
  readonly scope: PresenceBanScope
  /** The server they are banned from, named when more than one server lists bans. */
  readonly server?: string
}

/** One region claim, as the Painters drawer lists them. */
export interface ClaimRowModel {
  /** The claim's logical id; stable across renders. */
  readonly key: string
  /** The claimant's display name; "You" for the current painter. */
  readonly name: string
  readonly userId: number
  /** The claimant's presence colour, as CSS. */
  readonly colour: string
  /** The shapes and bounding size: "rectangle · 320×180". */
  readonly description: string
  /** Whether this claim belongs to the current painter. */
  readonly mine: boolean
  /** Whether the current connection can explicitly clear this claim. */
  readonly canClear?: boolean
  readonly clearing?: boolean
}

/** The server's painter headcount, and the painters it sends for the current viewport. */
export interface PresenceSummaryModel {
  readonly online: number
  readonly connected: boolean
  readonly players: readonly PainterRowModel[]
  /** Everyone banned from the servers this painter administers; absent when they administer none. */
  readonly banned?: readonly BannedRowModel[]
  /**
   * Every known region claim, the current painter's first. Absent while claims are switched off,
   * which takes the claim button away too.
   */
  readonly claims?: readonly ClaimRowModel[]
  /** Whether the claim tool can start: signed in, connected, and not already open. */
  readonly canClaim: boolean
  /** The claim tool's bound key as a title suffix, such as " (M)"; empty when unbound. */
  readonly claimShortcut: string
  readonly pending?: boolean
  readonly message?: string
}

export type PanelIntent =
  | { readonly type: 'favourites-retry' }
  | { readonly type: 'favourites-visibility'; readonly showOthers: boolean }
  | { readonly type: 'region-claim' }
  | { readonly type: 'presence-fly'; readonly key: string }
  /** Ban the painter of a Painters row within `scope`; the userscript asks to confirm first. */
  | { readonly type: 'presence-ban'; readonly key: string; readonly scope: PresenceBanScope }
  /** Lift a ban, by its `BannedRowModel` key. */
  | { readonly type: 'presence-unban'; readonly key: string }
  | { readonly type: 'claim-fly'; readonly key: string }
  | { readonly type: 'claim-clear'; readonly key: string }
  | { readonly type: 'favourites-tree'; readonly intent: TemplateTreeIntent }
  | { readonly type: 'navigate'; readonly view: PanelView }
  | { readonly type: 'close' }
  | { readonly type: 'reload-tiles' }
  | { readonly type: 'popout'; readonly open: boolean }
  | { readonly type: 'resize-preview'; readonly width: number }
  | { readonly type: 'resize-commit'; readonly width: number }
  | { readonly type: 'tree'; readonly intent: TemplateTreeIntent }
  | { readonly type: 'appearance'; readonly intent: AppearanceEditorIntent }
  | { readonly type: 'settings'; readonly intent: SettingsIntent }
