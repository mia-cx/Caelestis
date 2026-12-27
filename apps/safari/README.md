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
when the page observed the charges. The handler keeps the newest one in the App Group, whether or not
the kind is on, so Wplace tabs can't overwrite each other with older forecasts. While the painter has
that kind on, its pending notification follows the newest forecast: one at its time, or none when the
forecast no longer holds (signed out, a refused paint). iOS delivers it with Safari closed. The
handler answers whether one is pending, which is when the countdown shows a bell. Turning the switch
on schedules from the newest forecast; turning it off withdraws the pending notification. Only Safari's manifest, `dist/extension/safari/manifest.json`,
asks for `nativeMessaging` and lists the background script, so other browsers keep the calendar event.
To add a kind, add a case to `NotificationKind` in `Shared (Extension)/Notifications.swift` and its
raw value to `NotificationKind` in `apps/userscript/src/storage-bridge/protocol.ts`.

Each userscript release uploads both apps to App Store Connect and sends them to Beta App Review for
the [public TestFlight](https://testflight.apple.com/join/7fCg824A). App Store review stays manual.
[App releases](../../docs/app-releases.md#publish) describes how they are signed. An entitlement added
to an iOS target must go in its `.entitlements` file, which the release signs with.

Apple's `safari-web-extension-packager` generated this project, and the iOS app replaced its
template. Don't regenerate it with `--rebuild-project`, which would bring the template back.
