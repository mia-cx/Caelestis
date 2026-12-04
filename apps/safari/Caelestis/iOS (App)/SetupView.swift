import AVFoundation
import SafariServices
import SwiftUI
import UIKit

/// The Safari web extension's bundle identifier, as its target sets it.
private let extensionIdentifier = "cx.mia.caelestis.Extension"

/// Wplace, opened in Safari whatever the default browser is, since only Safari runs the extension.
private let wplaceInSafari = URL(string: "x-safari-https://wplace.live")!

/// Whether Safari reports Caelestis's state and opens Settings at it. Before iOS 26.2 the app can only
/// open its own page in Settings, and the painter finds Caelestis from there.
private let safariGuides: Bool = if #available(iOS 26.2, *) { true } else { false }

/// The app's one screen. While Safari has Caelestis off, it shows what to switch on and opens Settings,
/// with the demo floating over them. Once Caelestis is on, it opens Wplace.
struct SetupView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    /// Whether Safari runs Caelestis, or nil until Safari says.
    @State private var enabled: Bool?
    @State private var settingsFailed = false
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
            Button(safariGuides ? "Open Safari Settings" : "Open Settings", action: openSettings)
                .buttonStyle(PixelButtonStyle())
            if !safariGuides {
                // Nothing here can tell whether Caelestis is on, so Wplace stays one tap away.
                Button("Open Wplace") { openURL(wplaceInSafari) }
                    .font(.pixel(18, relativeTo: .body))
                    .foregroundStyle(Color.accent)
                    .frame(maxWidth: .infinity, minHeight: 48)
            }
            if settingsFailed {
                Text("Settings didn't open. Go to Settings > Apps > Safari > Extensions > Caelestis.")
                    .font(.pixel(18, relativeTo: .body))
                    .foregroundStyle(Color.muted)
            }
        }
    }

    private var ready: some View {
        VStack(alignment: .leading, spacing: 24) {
            Text("Caelestis is on in Safari")
                .font(.pixel(36, relativeTo: .largeTitle))
            Button("Open Wplace") { openURL(wplaceInSafari) }
                .buttonStyle(PixelButtonStyle())
            Button("Safari Settings", action: openSettings)
                .font(.pixel(18, relativeTo: .body))
                .foregroundStyle(Color.accent)
                .frame(maxWidth: .infinity, minHeight: 48)
        }
    }

    /// What to do in Settings. Without the deep link, the painter first finds Caelestis.
    private var steps: [LocalizedStringKey] {
        (safariGuides ? [] : ["Go to Apps > Safari > Extensions > Caelestis."])
            + ["Turn on Allow Extension.", "Set wplace.live to Allow."]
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

    private func openSettings() {
        settingsFailed = false
        guide.float {
            guard #available(iOS 26.2, *) else { return openURL(URL(string: UIApplication.openSettingsURLString)!) }
            SFSafariSettings.openExtensionsSettings(forIdentifiers: [extensionIdentifier]) { error in
                guard error != nil else { return }
                guide.dock()
                settingsFailed = true
            }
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
