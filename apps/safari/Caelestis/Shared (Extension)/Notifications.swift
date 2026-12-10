import Foundation
import UserNotifications
import os.log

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

    /// Where the observation time of the newest request the extension took is kept.
    private var observedKey: String { "notify.\(rawValue).observed" }
    /// Where that request's time is kept (epoch milliseconds), absent when it withdrew the notification.
    private var atKey: String { "notify.\(rawValue).at" }
    /// Where the unrounded time that request's forecast comes true is kept, alongside `at`.
    private var dueKey: String { "notify.\(rawValue).due" }

    /// Keep the newest request: one whose charges were observed at `observed` (epoch milliseconds),
    /// to notify at `at`, or to withdraw the notification when `at` is nil. `due` is when its forecast
    /// comes true, which `at` rounds up; a page that predates it sends none, and `at` stands in. Kept
    /// whether or not the painter has this kind on, so turning it on later picks up the newest
    /// forecast. Each Wplace tab sends its own, so one no older than the last kept replaces it, and a
    /// tab coming back into view can't move the notification back to what it knew earlier.
    func keep(observed: Double, at: Double?, due: Double?) {
        let defaults = UserDefaults(suiteName: appGroup)
        guard observed >= defaults?.double(forKey: observedKey) ?? 0 else { return }
        defaults?.set(observed, forKey: observedKey)
        defaults?.set(at, forKey: atKey)
        defaults?.set(at == nil ? nil : due ?? at, forKey: dueKey)
    }

    /// Keep a reading of full charges observed at `observed` (epoch milliseconds), if it is the
    /// newest request. Full before the notification was due, the charges beat its forecast, as after
    /// a refused paint, so it is withdrawn. Full once it was due, the forecast came true, and it stays.
    func keepFull(observed: Double) {
        let defaults = UserDefaults(suiteName: appGroup)
        let at = defaults?.object(forKey: atKey) as? Double
        let due = defaults?.object(forKey: dueKey) as? Double ?? at
        let came = due.map { observed >= $0 } ?? false
        keep(observed: observed, at: came ? at : nil, due: came ? due : nil)
    }

    /// When the newest request kept says to notify, or nil when it withdrew the notification or its
    /// time has passed.
    var due: Date? {
        guard let at = UserDefaults(suiteName: appGroup)?.object(forKey: atKey) as? Double else { return nil }
        let date = Date(timeIntervalSince1970: at / 1000)
        return date > .now ? date : nil
    }

    /// Make the pending notification match the newest request kept: one at its time, or none.
    /// Called while the painter has this kind on and lets the app notify. Returns whether one is pending.
    @discardableResult
    func apply() -> Bool {
        guard let due else {
            cancel()
            return false
        }
        schedule(at: due)
        return true
    }

    /// Notify the painter at `date`, replacing this kind's pending notification. Each kind keeps one,
    /// under its own identifier. The system delivers it at that time, with Safari and the app closed.
    /// Handed to the notification center at once, so requests reach it in the order they were kept.
    private func schedule(at date: Date) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.sound = .default
        let trigger = UNCalendarNotificationTrigger(
            dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date),
            repeats: false
        )
        let request = UNNotificationRequest(identifier: rawValue, content: content, trigger: trigger)
        UNUserNotificationCenter.current().add(request) { error in
            guard let error else { return }
            os_log(.error, "Caelestis: couldn't schedule the %@ notification: %@", rawValue, String(describing: error))
        }
    }

    /// Withdraw this kind's pending notification.
    func cancel() {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [rawValue])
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
