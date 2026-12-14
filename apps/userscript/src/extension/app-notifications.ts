import type { NotificationRequest } from '../storage-bridge/protocol.js'

/**
 * Notifications delivered by the app that carries Safari's extension, which reach an iPhone with
 * Safari closed. A content script can't message the app, so the isolated world asks the background
 * script (`background.ts`), which can. Only Safari's manifest asks for `nativeMessaging` and lists
 * that script, so every other browser has no app to ask.
 */

/** What the app answers: whether a notification of that kind is pending once it has applied the request. */
interface AppReply {
  readonly pending?: unknown
}

declare const chrome: {
  readonly runtime: {
    getManifest(): { readonly permissions?: readonly string[] }
    sendMessage(message: NotificationRequest): Promise<AppReply | undefined>
  }
}

/**
 * Pass `request` to the app. Resolves whether a notification of that kind is pending: always
 * `false` in a build without an app.
 */
export const notifyThroughApp = async (request: NotificationRequest): Promise<boolean> => {
  if (!chrome.runtime.getManifest().permissions?.includes('nativeMessaging')) return false
  const reply = await chrome.runtime.sendMessage(request)
  return reply?.pending === true
}
