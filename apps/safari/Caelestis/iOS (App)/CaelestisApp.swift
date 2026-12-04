import AVFoundation
import SwiftUI

/// The iOS app is the setup guide for the Safari extension it carries. It checks whether Safari runs
/// Caelestis, and opens Safari's settings at the extension with a demo floating over them.
@main
struct CaelestisApp: App {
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
