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
  /** The answer to a `notify`: whether the painter has that kind on, so it will arrive. */
  | { readonly type: 'notify'; readonly id: number; readonly on: boolean }

/** Page world to storage world, handled in order. */
export type PageMessage =
  | { readonly type: 'write'; readonly key: string; readonly value: string | null }
  | { readonly type: 'sync'; readonly id: number }
  /**
   * A key the page read and does not have. A store that reports changes per key, such as the
   * userscript manager's, starts reporting this one as `changes`, and answers with `watched` when
   * the key already has a value.
   */
  | { readonly type: 'watch'; readonly key: string }
  /** A `@resource` of the userscript, which only the manager's world can read. Answered out of order. */
  | { readonly type: 'resource'; readonly id: number; readonly name: string }
  /**
   * Notify the painter of `kind` at `at` (epoch milliseconds), replacing the time sent before. Only
   * Safari's extension has an app to deliver it. Answered out of order.
   */
  | {
      readonly type: 'notify'
      readonly id: number
      readonly kind: NotificationKind
      readonly at: number
    }
