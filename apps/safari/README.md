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

Once Caelestis is on, the iOS app also holds a switch for each kind of notification, and asks for
permission when the painter turns one on. Their choices live in the `group.cx.mia.caelestis` App Group.
The extension's background script passes each forecast to `SafariWebExtensionHandler`, stamped with
when the page observed the charges, and the handler ignores one older than the last it took, so
Wplace tabs can't overwrite each other. If the painter has turned that kind on, the handler replaces
the kind's pending notification with one at the new time, or withdraws it when the forecast no longer
holds (signed out, a refused paint), and iOS delivers it with Safari closed. Turning the switch off
withdraws it too. Only Safari's manifest, `dist/extension/safari/manifest.json`,
asks for `nativeMessaging` and lists the background script, so other browsers keep the calendar event.
To add a kind, add a case to `NotificationKind` in `Shared (Extension)/Notifications.swift` and its
raw value to `NotificationKind` in `apps/userscript/src/storage-bridge/protocol.ts`.

Each userscript release uploads both apps to App Store Connect and sends them to Beta App Review for
the [public TestFlight](https://testflight.apple.com/join/7fCg824A). App Store review stays manual.

Apple's `safari-web-extension-packager` generated this project, and the iOS app replaced its
template. Don't regenerate it with `--rebuild-project`, which would bring the template back.
