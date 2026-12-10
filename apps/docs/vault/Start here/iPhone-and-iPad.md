---
title: Caelestis on iPhone and iPad
order: 2
---

On iOS or iPadOS 18 or later, install the Caelestis app through [TestFlight](https://testflight.apple.com/join/7fCg824A). Open the app and follow its steps to turn on the extension in Safari and allow it on Wplace.

## Charges-full notifications

With the Caelestis extension enabled, open the Caelestis app. Under **Notifications**, turn on **Charges full** and allow notifications. If you already declined permission, tap **Allow notifications in Settings**.

The countdown on Wplace shows a bell while a notification is scheduled. Its time follows your latest charge balance, even if you paint in another tab. The notification arrives with Safari closed. Tap it to open Wplace.

## Install with Userscripts

You can also run Caelestis in Safari with the free **Userscripts** extension.

1. Open [Userscripts by Justin Wasack](https://apps.apple.com/app/userscripts/id1463298887) in the App Store. Tap **Get**. Once it’s installed, the button reads **Open**.

   ![Userscripts by Justin Wasack in the App Store.](images/ios/ios-userscripts-01-app-store.png)

2. Open **Userscripts** once. Note the folder under **Current Directory**: by default, **Userscripts** in **On My iPhone** (**On My iPad** on iPad).

3. Open **Settings** → **Apps** → **Safari** → **Extensions** → **Userscripts**. Turn on **Allow Extension**. On older iOS versions, **Safari** is directly under **Settings**.

   ![Apps, Safari, Extensions and Userscripts in Settings, then the Allow Extension switch turned on.](images/ios/ios-userscripts-03-enable.png)

4. In Safari, tap the [Caelestis userscript download](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js). Tap **Download**.

   ![Safari asks whether to download caelestis.user.js. Download is circled.](images/ios/ios-userscripts-04-download.png)

5. Open **Files** → **Downloads**. Touch and hold `caelestis.user.js` and choose **Move**. If Safari numbered a repeat download, such as `caelestis.user 2.js`, pick the newest one. Open the folder from step 2 and tap **Move**. If your downloads are in iCloud Drive, the button reads **Copy**.

   ![Downloads in Files, the Move action on the downloaded script, then the Userscripts folder and the Copy button circled.](images/ios/ios-userscripts-05-move.png)

6. Open [Wplace](https://wplace.live) in Safari. Tap the extensions button at the left of the address bar, then tap **Userscripts**. If Safari asks for website access, allow it on `wplace.live`. You don’t need to grant access to every website.

   ![The extensions button at the left of Safari’s address bar is circled. Its menu lists Userscripts.](images/ios/ios-userscripts-06-open.png)

   Userscripts lists **Caelestis**.

   ![The Userscripts popup on Wplace lists Caelestis.](images/ios/ios-userscripts-07-scripts.png)

7. Reload Wplace. Tap the Caelestis moon beside the map controls. If the panel opens with **Local** in the template list, Caelestis is ready. Continue with [Getting started](Getting-started).

   ![The Caelestis moon, circled, in the Wplace map controls.](images/ios/ios-caelestis-button.png)

## Update the userscript

Userscripts can check for new versions, but it doesn’t install them automatically by default. Open its Safari popup, tap the **Show updates** icon, then tap **Check Updates**. If Caelestis appears, tap **Update** beside it and reload Wplace.

You can also repeat steps 4 and 5 under **Install with Userscripts**. Replace the old `caelestis.user.js` rather than keeping two copies. See the [Userscripts guide](https://github.com/quoid/userscripts#ios-ipados) for its folder and update settings.
