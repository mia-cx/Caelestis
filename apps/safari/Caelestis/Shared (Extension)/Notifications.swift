import Foundation
import UserNotifications

/// The App Group the app and its Safari extension share: the app writes the painter's choices here,
/// and the extension reads them.
let appGroup = "group.cx.mia.caelestis"

/// A notification the painter can turn on in the app. Keep the raw values in step with
/// `NotificationKind` in `apps/userscript/src/storage-bridge/protocol.ts`.
enum NotificationKind: String, CaseIterable, Identifiable {
    case chargesFull

    var id: String { rawValue }

    /// The switch's label in the app.
    var label: String {
        switch self {
        case .chargesFull: "Charges full"
        }
    }

    /// What the notification says.
    var title: String {
        switch self {
        case .chargesFull: "Wplace charges full"
        }
    }

    /// Where the painter's choice is kept in the App Group.
    var choiceKey: String { "notify.\(rawValue)" }

    /// Whether the painter turned this kind on. Off until they do.
    var isOn: Bool { UserDefaults(suiteName: appGroup)?.bool(forKey: choiceKey) ?? false }

    /// Notify the painter at `date`, replacing this kind's pending notification. Each kind keeps one,
    /// under its own identifier. The system delivers it at that time, with Safari and the app closed.
    func schedule(at date: Date) async throws {
        let content = UNMutableNotificationContent()
        content.title = title
        content.sound = .default
        let trigger = UNCalendarNotificationTrigger(
            dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date),
            repeats: false
        )
        try await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: rawValue, content: content, trigger: trigger)
        )
    }
}

extension UNAuthorizationStatus {
    /// Whether the system shows the app's notifications.
    var allowsNotifications: Bool {
        switch self {
        case .authorized, .provisional: true
        default: false
        }
    }
}
