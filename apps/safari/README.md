# Caelestis for Safari

The Xcode wrapper that ships the browser extension to Safari on macOS, iOS, and iPadOS. It holds no
extension code: its extension targets reference `apps/userscript/dist/extension`, so build that first.

```sh
pnpm turbo run build --filter=@caelestis/userscript
open apps/safari/Caelestis/Caelestis.xcodeproj
```

Run the **Caelestis (macOS)** scheme, then turn Caelestis on in Safari → Settings → Extensions and
allow it on wplace.live.

Apple's `safari-web-extension-packager` generated this project. Regenerate it in place with
`xcrun safari-web-extension-packager --rebuild-project apps/safari/Caelestis/Caelestis.xcodeproj`.
