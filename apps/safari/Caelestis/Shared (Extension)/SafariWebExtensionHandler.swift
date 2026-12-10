import SafariServices
import UserNotifications
import os.log

/// Answers the extension's background script (`apps/userscript/src/extension/background.ts`), which
/// passes on `NotificationRequest` from `apps/userscript/src/storage-bridge/protocol.ts`:
/// `{ action: "schedule", kind, at, observed }` or `{ action: "cancel", kind, observed }`, times in
/// epoch milliseconds. A request is taken only when its charges were observed no earlier than the
/// last one taken. When the painter has that kind on in the app, and has let the app notify, a taken
/// request replaces the kind's pending notification with one at `at`, or withdraws it. It answers
/// `{ on }`, whether the painter has the kind on, so the page can show that the notification will come.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any]

        Task {
            let on = await Self.handle(message)
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: ["on": on]]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }

    /// Take `message` and apply it if the painter has its kind on and lets the app notify. Returns
    /// whether they do.
    private static func handle(_ message: [String: Any]?) async -> Bool {
        guard
            let kind = (message?["kind"] as? String).flatMap(NotificationKind.init(rawValue:)),
            let observed = message?["observed"] as? Double
        else { return false }
        let at = (message?["at"] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) }
        let cancels = message?["action"] as? String == "cancel"
        guard cancels || at != nil else { return false }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        // Taken and applied on one actor with no suspension between, so two tabs' requests can't
        // interleave: the newest is the last to reach the notification center.
        return await MainActor.run {
            let on = kind.isOn && settings.authorizationStatus.allowsNotifications
            // Taken first, whether or not the painter has it on, so turning it on later can't let an
            // older tab's request in.
            guard kind.take(observed: observed), on else { return on }
            if cancels {
                kind.cancel()
            } else if let at, at > .now {
                kind.schedule(at: at)
            }
            // A time already past has nothing to schedule, and the pending one stays as it is.
            return true
        }
    }
}
