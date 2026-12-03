import type { PresenceBanScope } from '@caelestis/shared'

/** A painter whose viewport is under the pointer, and whom this administrator can moderate. */
export interface PainterMenuRowModel {
  /** Their presence session. */
  readonly key: string
  readonly name: string
  readonly userId: number
  /** The painter's presence colour, as CSS: the colour their viewport is outlined in. */
  readonly colour: string
  /** Where this administrator can ban them: `event` on an event server's canvas, `server` on any. */
  readonly banScopes: readonly PresenceBanScope[]
}

/**
 * An administrator's right-click on the map, at a viewport point: every painter whose viewport or
 * draft is under it, each with its moderation actions. A new `id` is a new menu.
 */
export interface PainterMenuModel {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly painters: readonly PainterMenuRowModel[]
}

export type PainterMenuIntent =
  | { readonly type: 'fly'; readonly key: string }
  | { readonly type: 'ban'; readonly key: string; readonly scope: PresenceBanScope }
  /** A press outside the menu, or Escape. */
  | { readonly type: 'dismiss' }
