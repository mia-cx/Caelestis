import type { NotificationRequest } from '../storage-bridge/protocol.js'

/**
 * Safari's background script: the one part of the extension that can message its app, which
 * schedules notifications (`SafariWebExtensionHandler.swift`). It passes each message from the
 * isolated world through and returns the app's reply. Other browsers' manifests don't list it.
 */

declare const browser: {
  readonly runtime: {
    readonly onMessage: {
      addListener(listener: (message: NotificationRequest) => Promise<unknown>): void
    }
    /** Safari ignores the application ID and always asks the extension's own app. */
    sendNativeMessage(application: string, message: NotificationRequest): Promise<unknown>
  }
}

browser.runtime.onMessage.addListener((message) =>
  browser.runtime.sendNativeMessage('cx.mia.caelestis', message),
)
