import AVKit
import SwiftUI

/// The looping demo of what to switch on in Settings. It plays in the app, and floats in a picture in
/// picture window while the painter is in Settings.
@Observable
final class GuidePlayer: NSObject, AVPictureInPictureControllerDelegate {
    let player = AVQueuePlayer()
    /// The demo's width over its height, known once its video track has loaded.
    private(set) var aspectRatio: CGFloat?

    @ObservationIgnored private let looper: AVPlayerLooper
    @ObservationIgnored private var pictureInPicture: AVPictureInPictureController?
    /// What to do once the demo floats: open Settings over it.
    @ObservationIgnored private var whenFloating: (() -> Void)?

    override init() {
        let asset = AVURLAsset(url: Bundle.main.url(forResource: "enable-guide", withExtension: "mp4")!)
        looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(asset: asset))
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        super.init()
        Task {
            do {
                guard let track = try await asset.loadTracks(withMediaType: .video).first else { return }
                let size = try await track.load(.naturalSize).applying(track.load(.preferredTransform))
                aspectRatio = abs(size.width / size.height)
            } catch {
                // The demo still plays, letterboxed in a square.
                print("Caelestis: couldn't read the demo's size: \(error)")
            }
        }
    }

    /// Takes the layer the in-app demo draws into, which picture in picture lifts out of the app.
    func attach(_ layer: AVPlayerLayer) {
        layer.player = player
        let controller = AVPictureInPictureController(playerLayer: layer)
        controller?.delegate = self
        pictureInPicture = controller
    }

    /// Floats the demo, then runs `next`. Runs `next` straight away where video can't float.
    func float(then next: @escaping () -> Void) {
        guard let pictureInPicture, pictureInPicture.isPictureInPicturePossible else { return next() }
        whenFloating = next
        pictureInPicture.startPictureInPicture()
    }

    /// Puts a floating demo back in the app.
    func dock() {
        pictureInPicture?.stopPictureInPicture()
    }

    private func floated() {
        whenFloating?()
        whenFloating = nil
    }

    nonisolated func pictureInPictureControllerDidStartPictureInPicture(_: AVPictureInPictureController) {
        MainActor.assumeIsolated { floated() }
    }

    nonisolated func pictureInPictureController(
        _: AVPictureInPictureController, failedToStartPictureInPictureWithError _: any Error
    ) {
        MainActor.assumeIsolated { floated() }
    }
}

/// The in-app demo, drawn by the guide's player.
struct GuideVideo: UIViewRepresentable {
    let guide: GuidePlayer

    func makeUIView(context _: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer.videoGravity = .resizeAspect
        guide.attach(view.playerLayer)
        return view
    }

    func updateUIView(_: PlayerView, context _: Context) {}

    final class PlayerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
