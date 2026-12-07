# Caelestis for Safari

The Xcode wrapper that ships the browser extension to Safari on macOS, iOS, and iPadOS. It holds no
extension code: its extension targets reference `apps/userscript/dist/extension`, so build that first.

```sh
pnpm turbo run build --filter=@caelestis/userscript
open apps/safari/Caelestis/Caelestis.xcodeproj
```

Run the **Caelestis (macOS)** scheme, then turn Caelestis on in Safari → Settings → Extensions and
allow it on wplace.live.

The apps need iOS 18 and macOS 13, the first systems with Safari 18, which runs the extension's
main-world content script. The iOS app (`iOS (App)`, SwiftUI) is the extension's setup guide. It opens
Settings while `enable-guide.mp4`, a looping demo of the switches to flip, floats over them in picture
in picture. From iOS 26.2 it also asks Safari whether Caelestis is on, opens Settings at the extension
itself, and once Caelestis is on, offers Wplace in Safari.

Each userscript release uploads both apps to App Store Connect and sends them to Beta App Review for
the [public TestFlight](https://testflight.apple.com/join/7fCg824A). App Store review stays manual.

Apple's `safari-web-extension-packager` generated this project, and the iOS app replaced its
template. Don't regenerate it with `--rebuild-project`, which would bring the template back.
