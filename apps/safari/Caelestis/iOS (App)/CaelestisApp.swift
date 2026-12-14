import AVFoundation
import SwiftUI
import UserNotifications

/// The iOS app is the setup guide for the Safari extension it carries. It checks whether Safari runs
/// Caelestis, and opens Safari's settings at the extension with a demo floating over them. Once
/// Caelestis is on, it holds the switches for the notifications the extension schedules.
@main
struct CaelestisApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate

    init() {
        // Picture in picture needs a playback session. Mixing keeps whatever the painter is listening
        // to playing, since the demo is silent. Without the session, the demo doesn't float and the
        // setup button opens Settings on its own.
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, options: .mixWithOthers)
        } catch {
            print("Caelestis: no playback session, so the demo won't float: \(error)")
        }
    }

    var body: some Scene {
        WindowGroup {
            SetupView()
        }
    }
}

/// Opens Wplace when the painter taps a notification: each one says it's time to paint. Set as the
/// notification delegate at launch, before the tap that launched the app is delivered.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await UIApplication.shared.open(wplaceInSafari)
    }
}
