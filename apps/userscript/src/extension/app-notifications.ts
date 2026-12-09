import type { NotificationKind } from '../storage-bridge/protocol.js'

/**
 * Notifications delivered by the app that carries Safari's extension, which reach an iPhone with
 * Safari closed. A content script can't message the app, so the isolated world asks the background
 * script (`background.ts`), which can. Only Safari's manifest asks for `nativeMessaging` and lists
 * that script, so every other browser has no app to ask.
 */

/** What the app answers: whether the painter has that kind on, with permission to notify. */
interface AppReply {
  readonly on?: unknown
}

declare const chrome: {
  readonly runtime: {
    getManifest(): { readonly permissions?: readonly string[] }
    sendMessage(message: unknown): Promise<AppReply | undefined>
  }
}

/** The app's message: notify of `kind` at `at`, epoch milliseconds. */
export interface AppNotification {
  readonly kind: NotificationKind
  readonly at: number
}

/**
 * Ask the app to notify the painter of `kind` at `at`, replacing the time it holds. Resolves
 * whether the painter has that kind on: always `false` in a build without an app.
 */
export const notifyThroughApp = async (kind: NotificationKind, at: number): Promise<boolean> => {
  if (!chrome.runtime.getManifest().permissions?.includes('nativeMessaging')) return false
  const message: AppNotification = { kind, at }
  const reply = await chrome.runtime.sendMessage(message)
  return reply?.on === true
}
