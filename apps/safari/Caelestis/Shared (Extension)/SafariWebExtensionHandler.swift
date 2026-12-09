import SafariServices
import UserNotifications
import os.log

/// Answers the extension's background script (`apps/userscript/src/extension/background.ts`), which
/// asks for a notification at a time: `{ kind, at }`, `at` in epoch milliseconds. When the painter
/// has that kind on in the app, and has let the app notify, it replaces the kind's pending
/// notification with one at `at`. It answers `{ on }`, whether the painter has the kind on, so the
/// page can show that the notification will come.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem
        let message = request?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        let kind = (message?["kind"] as? String).flatMap(NotificationKind.init(rawValue:))
        let at = (message?["at"] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) }

        Task {
            let on = await Self.notify(kind, at: at)
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: ["on": on]]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }

    /// Schedule `kind` at `date` if the painter has it on and lets the app notify. Returns whether
    /// they do.
    private static func notify(_ kind: NotificationKind?, at date: Date?) async -> Bool {
        guard let kind, let date, kind.isOn else { return false }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        guard settings.authorizationStatus.allowsNotifications else { return false }
        // A time already past has nothing to schedule, and the pending one stays as it is.
        guard date > .now else { return true }
        do {
            try await kind.schedule(at: date)
            return true
        } catch {
            os_log(.error, "Caelestis: couldn't schedule the %@ notification: %@", kind.rawValue, String(describing: error))
            return false
        }
    }
}
