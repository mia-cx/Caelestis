/**
 * The storage bridge, between Caelestis in the page world and the world that holds its storage.
 *
 * Only the page world can hook Wplace, and only another world can keep values Wplace's scripts
 * cannot read: the extension's isolated world reaches `chrome.storage.local`, and the userscript
 * manager's world reaches `GM_*` storage. At document start, before any Wplace script exists, the
 * page-world script posts one `window` message carrying a `MessagePort`; the storage world takes
 * the port and stops the event there, so no later page listener sees it. A page-world script that
 * lost the page to the other build connects all the same, to serve its values to the build that
 * won (see `build-transfer.ts`). The message names its build, so with both installed each bridge
 * takes only its own.
 * Every stored value travels over the port, never over `window`, and nothing is kept in
 * page-readable storage.
 *
 * That is the boundary: Wplace's scripts cannot read Caelestis's storage or join the bridge. Values
 * Caelestis uses in the page world, such as a token on a request, are as observable to page code
 * that runs later as anything else in the page.
 *
 * Port messages are JSON strings, so Firefox's cross-world wrappers have no objects to wrap.
 */

/**
 * A notification the painter can turn on in the Safari extension's app. Keep in step with
 * `NotificationKind` in `apps/safari/Caelestis/Shared (Extension)/Notifications.swift`.
 */
export type NotificationKind = 'chargesFull'

/**
 * A change to the one notification of `kind` the Safari extension's app holds. `observed` is when the
 * page observed the charges behind it (epoch milliseconds). Each tab sends its own, so the app takes
 * a request only when it's no older than the last it took, and a tab coming back into view can't
 * move the notification back to what it knew earlier.
 */
export type NotificationRequest =
  /**
   * Notify at `at` (epoch milliseconds), replacing the time sent before. `due` is when the forecast
   * comes true, unrounded, which `at` rounds up; an app that predates it ignores it.
   */
  | {
      readonly action: 'schedule'
      readonly kind: NotificationKind
      readonly at: number
      readonly due: number
      readonly observed: number
    }
  /** Withdraw it: the forecast it was for no longer holds, as after signing out. */
  | { readonly action: 'cancel'; readonly kind: NotificationKind; readonly observed: number }
  /**
   * Charges were full when observed. Before the notification's `due`, they beat its forecast, as
   * after a refused paint, and it is withdrawn; from then on it is the forecast coming true, and it
   * stays. An app that predates it ignores it.
   */
  | { readonly action: 'full'; readonly kind: NotificationKind; readonly observed: number }

/** Storage world to page world. `null` stands for a deleted value. */
export type BridgeMessage =
  /** Once, first: every stored value. */
  | { readonly type: 'snapshot'; readonly values: Record<string, string> }
  /** Each change made elsewhere: the toolbar popup, another tab. The page skips values it holds. */
  | { readonly type: 'changes'; readonly changes: Record<string, string | null> }
  /**
   * The answer to a `sync`: every stored value, read after all earlier writes were stored. `null`
   * when storage could not be read or an earlier write failed, so the sync fails rather than
   * passing for empty storage.
   */
  | {
      readonly type: 'synced'
      readonly id: number
      readonly values: Record<string, string> | null
    }
  /**
   * The answer to a `watch`: the value the key already has. The page ignores it for a key it has
   * written itself, so a write or delete it made meanwhile is not undone.
   */
  | { readonly type: 'watched'; readonly key: string; readonly value: string }
  /** The answer to a `resource`: its `data:` URL, or `null` when it could not be read. */
  | { readonly type: 'resource'; readonly id: number; readonly url: string | null }
  /** The answer to a `notify`: whether a notification of that kind is pending, so one will arrive. */
  | { readonly type: 'notify'; readonly id: number; readonly pending: boolean }

/** Page world to storage world, handled in order. */
export type PageMessage =
  /** Every write the page made in one run of its code. */
  | { readonly type: 'write'; readonly changes: Record<string, string | null> }
  | { readonly type: 'sync'; readonly id: number }
  /**
   * A key the page read and does not have. A store that reports changes per key, such as the
   * userscript manager's, starts reporting this one as `changes`, and answers with `watched` when
   * the key already has a value.
   */
  | { readonly type: 'watch'; readonly key: string }
  /**
   * A userscript `@resource` or a file in the extension's `wasm/`, which only the storage world can
   * read. Answered out of order.
   */
  | { readonly type: 'resource'; readonly id: number; readonly name: string }
  /** For the app's notification. Only Safari's extension has an app to deliver it. Answered out of order. */
  | { readonly type: 'notify'; readonly id: number; readonly request: NotificationRequest }
