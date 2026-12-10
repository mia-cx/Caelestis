import AVFoundation
import SafariServices
import SwiftUI

/// The Safari web extension's bundle identifier, as its target sets it.
private let extensionIdentifier = "cx.mia.caelestis.Extension"

/// Wplace, opened in Safari whatever the default browser is, since only Safari runs the extension.
let wplaceInSafari = URL(string: "x-safari-https://wplace.live")!

/// Whether Safari reports Caelestis's state and opens Settings at it, which it does from iOS 26.2.
private let safariGuides: Bool = if #available(iOS 26.2, *) { true } else { false }

/// The app's one screen. While Safari has Caelestis off, it shows what to switch on, and the demo floats
/// over Settings when the painter goes there. Once Caelestis is on, it opens Wplace.
struct SetupView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    /// Whether Safari runs Caelestis, or nil until Safari says.
    @State private var enabled: Bool?
    /// Whether iOS refused the last tap on the settings button.
    @State private var settingsRefused = false
    @State private var guide = GuidePlayer()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Image("Moon")
                    .resizable()
                    .interpolation(.none)
                    .frame(width: 13 * 4, height: 16 * 4)
                    .accessibilityHidden(true)
                if enabled == true { ready } else { setup }
                // Notifications need the extension on. Before iOS 26.2, Safari can't say, so they show.
                if enabled == true || !safariGuides { NotificationSettings() }
            }
            .padding(24)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .foregroundStyle(Color.text)
        .background(Color.paper)
        .preferredColorScheme(.dark)
        // Coming back from Settings: put the demo back and see whether the painter switched Caelestis on.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            guide.dock()
            await refresh()
            // Open Wplace paused the demo so it wouldn't float over the map.
            if enabled != true { guide.player.play() }
        }
    }

    private var setup: some View {
        VStack(alignment: .leading, spacing: 24) {
            Text("Turn on Caelestis in Safari")
                .font(.pixel(36, relativeTo: .largeTitle))
            GuideVideo(guide: guide)
                .aspectRatio(guide.aspectRatio ?? 1, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .background(Color.surface)
                .clipShape(PixelCorners.large)
                .onAppear { guide.player.play() }
                .onDisappear { guide.player.pause() }
                .accessibilityLabel("Demo: turning on Caelestis in Safari's settings")
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(steps.enumerated()), id: \.offset) { Step(number: $0.offset + 1, text: $0.element) }
            }
            if safariGuides {
                Button("Open Safari Settings", action: openSettings)
                    .buttonStyle(PixelButtonStyle())
                refusal
            } else {
                // Nothing here can tell whether Caelestis is on, so Wplace stays one tap away. Pausing
                // first keeps the demo from floating over the map.
                Button("Open Wplace") {
                    guide.player.pause()
                    openURL(wplaceInSafari)
                }
                    .font(.pixel(18, relativeTo: .body))
                    .foregroundStyle(Color.accent)
                    .frame(maxWidth: .infinity, minHeight: 48)
            }
        }
    }

    private var ready: some View {
        VStack(alignment: .leading, spacing: 24) {
            Text("Caelestis is on in Safari")
                .font(.pixel(36, relativeTo: .largeTitle))
            // Safari doesn't report site access, so the last step stays in view.
            Text("Check that wplace.live is set to Allow, then open Wplace.")
                .font(.pixel(18, relativeTo: .body))
            Button("Open Wplace") { openURL(wplaceInSafari) }
                .buttonStyle(PixelButtonStyle())
            Button("Safari Settings", action: openSettings)
                .font(.pixel(18, relativeTo: .body))
                .foregroundStyle(Color.accent)
                .frame(maxWidth: .infinity, minHeight: 48)
            refusal
        }
    }

    /// What to do in Settings. Without the settings button, the painter first finds Caelestis.
    private var steps: [LocalizedStringKey] {
        (safariGuides ? [] : ["Open Settings, then Apps > Safari > Extensions > Caelestis."])
            + [
                "Turn on Allow Extension.",
                "Optional: turn on Allow in Private Browsing.",
                "Set wplace.live to Allow.",
            ]
    }

    @ViewBuilder private var refusal: some View {
        if settingsRefused {
            Text("Settings didn't open. Try again in a minute, or go to Settings > Apps > Safari > Extensions > Caelestis.")
                .font(.pixel(18, relativeTo: .body))
                .foregroundStyle(Color.muted)
        }
    }

    private func refresh() async {
        guard #available(iOS 26.2, *) else { return }
        do {
            enabled = try await SFSafariExtensionManager.stateOfExtension(withIdentifier: extensionIdentifier).isEnabled
        } catch {
            // Without an answer the screen keeps showing setup, which works whether Caelestis is on or not.
            print("Caelestis: Safari didn't report the extension's state: \(error)")
        }
    }

    /// Opens Settings at Caelestis. Leaving the app floats the demo, if setup shows it.
    private func openSettings() {
        guard #available(iOS 26.2, *) else { return }
        settingsRefused = false
        SFSafariSettings.openExtensionsSettings(forIdentifiers: [extensionIdentifier]) { error in
            guard let error else { return }
            // iOS opens Settings at an extension at most twice a minute, and refuses past that.
            print("Caelestis: Settings didn't open at the extension: \(error)")
            Task { @MainActor in settingsRefused = true }
        }
    }
}

/// One numbered instruction for Settings.
private struct Step: View {
    let number: Int
    let text: LocalizedStringKey

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .foregroundStyle(Color.muted)
                .monospacedDigit()
            Text(text)
        }
        .font(.pixel(18, relativeTo: .body))
    }
}
