import SafariServices
import UserNotifications
import os.log

/// Answers the extension's background script (`apps/userscript/src/extension/background.ts`), which
/// passes on `NotificationRequest` from `apps/userscript/src/storage-bridge/protocol.ts`:
/// `{ action: "schedule", kind, at, due, observed }`, `{ action: "cancel", kind, observed }` or
/// `{ action: "full", kind, observed }`, times in epoch milliseconds. The kind keeps the newest
/// request, by when its charges were observed (`keep`, `keepFull`). When the
/// painter has that kind on in the app, and has let the app notify, the kind's pending notification
/// follows the newest request: one at its `at`, or none. It answers `{ pending }`, whether a
/// notification is pending once it has, so the page shows that one will come only when it will.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any]

        Task {
            let pending = await Self.handle(message)
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: ["pending": pending]]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }

    /// Keep `message`, then apply the newest request if the painter has its kind on and lets the app
    /// notify. Returns whether a notification is pending.
    private static func handle(_ message: [String: Any]?) async -> Bool {
        guard
            let kind = (message?["kind"] as? String).flatMap(NotificationKind.init(rawValue:)),
            let observed = message?["observed"] as? Double,
            let action = message?["action"] as? String
        else { return false }
        let at = action == "schedule" ? message?["at"] as? Double : nil
        let due = message?["due"] as? Double
        guard at != nil || action == "cancel" || action == "full" else { return false }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        // Kept and applied on one actor with no suspension between, so two tabs' requests can't
        // interleave: the newest is the last to reach the notification center.
        return await MainActor.run {
            if action == "full" {
                kind.keepFull(observed: observed)
            } else {
                kind.keep(observed: observed, at: at, due: due)
            }
            guard kind.isOn && settings.authorizationStatus.allowsNotifications else { return false }
            return kind.apply()
        }
    }
}
