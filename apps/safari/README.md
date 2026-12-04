# Caelestis for Safari

The Xcode wrapper that ships the browser extension to Safari on macOS, iOS, and iPadOS. It holds no
extension code: its extension targets reference `apps/userscript/dist/extension`, so build that first.

```sh
pnpm turbo run build --filter=@caelestis/userscript
open apps/safari/Caelestis/Caelestis.xcodeproj
```

Run the **Caelestis (macOS)** scheme, then turn Caelestis on in Safari → Settings → Extensions and
allow it on wplace.live.

The iOS app (`iOS (App)`, SwiftUI, iOS 26.2 and later) is the extension's setup guide. It asks Safari
whether Caelestis is on, and opens Safari's settings at the extension while `enable-guide.mp4`, a
looping demo of the switches to flip, floats over them in picture in picture. Once Caelestis is on, it
opens Wplace in Safari.

Apple's `safari-web-extension-packager` generated this project, and the iOS app replaced its
template. Don't regenerate it with `--rebuild-project`, which would bring the template back.
