import SwiftUI
import UserNotifications

/// The kinds of notification the painter wants, one switch each, kept in the App Group where the
/// extension reads them. Turning one on asks for permission the first time; once the system has
/// refused, a button opens the app's notification settings.
struct NotificationSettings: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    /// The system's answer, or nil until it gives one.
    @State private var status: UNAuthorizationStatus?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Notifications")
                .font(.pixel(24, relativeTo: .title2))
            ForEach(NotificationKind.allCases) { kind in
                KindToggle(kind: kind, onTurnOn: requestPermission)
            }
            if status == .denied {
                Button("Allow notifications in Settings") {
                    openURL(URL(string: UIApplication.openNotificationSettingsURLString)!)
                }
                .font(.pixel(18, relativeTo: .body))
                .foregroundStyle(Color.accent)
                .frame(minHeight: 48)
            }
        }
        // Coming back from Settings, where the painter may have changed what the app can do.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await refresh()
        }
    }

    /// Asks the first time; the system answers later asks itself, without a prompt.
    private func requestPermission() {
        Task {
            do {
                _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            } catch {
                print("Caelestis: couldn't ask to notify: \(error)")
            }
            await refresh()
        }
    }

    /// Read what the app can do and, if it can notify, schedule each kind that's on from the newest
    /// forecast the extension kept, so a switch turned on notifies without a visit to Wplace.
    private func refresh() async {
        status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        guard status?.allowsNotifications == true else { return }
        for kind in NotificationKind.allCases where kind.isOn { kind.apply() }
    }
}

/// One kind's switch.
private struct KindToggle: View {
    let kind: NotificationKind
    let onTurnOn: () -> Void
    @AppStorage private var isOn: Bool

    init(kind: NotificationKind, onTurnOn: @escaping () -> Void) {
        self.kind = kind
        self.onTurnOn = onTurnOn
        _isOn = AppStorage(wrappedValue: false, kind.choiceKey, store: UserDefaults(suiteName: appGroup))
    }

    var body: some View {
        Toggle(kind.label, isOn: $isOn)
            .font(.pixel(18, relativeTo: .body))
            .tint(Color.accent)
            .frame(minHeight: 48)
            .onChange(of: isOn) { _, on in
                // Off takes effect at once, even for a notification already scheduled.
                if on { onTurnOn() } else { kind.cancel() }
            }
    }
}
