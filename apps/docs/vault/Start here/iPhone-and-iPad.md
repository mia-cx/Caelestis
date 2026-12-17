---
title: Caelestis on iPhone and iPad
order: 2
---

Run Caelestis in Safari on your iPhone or iPad, so its moon appears on Wplace and you can paint templates by touch.

On iOS or iPadOS 18 or later, install the Caelestis app from its [public TestFlight beta](https://testflight.apple.com/join/7fCg824A) and follow [Set up the TestFlight app](#set-up-the-testflight-app). On older versions, use the free **Userscripts** app, which runs the Caelestis userscript in Safari.

## Install with Userscripts

1. Open [Userscripts by Justin Wasack](https://apps.apple.com/app/userscripts/id1463298887) in the App Store. Tap **Get**. Once it's installed, the button reads **Open**.

   ![Userscripts by Justin Wasack in the App Store.](images/ios/ios-userscripts-01-app-store.png)

2. Open **Userscripts** once. Note the folder under **Current Directory**: by default, **Userscripts** in **On My iPhone** (**On My iPad** on iPad).

3. Open **Settings** → **Apps** → **Safari** → **Extensions** → **Userscripts**. Turn on **Allow Extension**. On older iOS versions, **Safari** is directly under **Settings**.

   ![Apps, Safari, Extensions and Userscripts in Settings, then the Allow Extension switch turned on.](images/ios/ios-userscripts-03-enable.png)

4. In Safari, tap the [Caelestis userscript download](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js). Tap **Download**.

   ![Safari asks whether to download caelestis.user.js. Download is circled.](images/ios/ios-userscripts-04-download.png)

5. Open **Files** → **Downloads**. Touch and hold `caelestis.user.js` and choose **Move**. If Safari numbered a repeat download, such as `caelestis.user 2.js`, pick the newest one. Open the folder from step 2 and tap **Move**. If your downloads are in iCloud Drive, the button reads **Copy**.

   ![Downloads in Files, the Move action on the downloaded script, then the Userscripts folder and the Copy button circled.](images/ios/ios-userscripts-05-move.png)

   <!-- capture: recapture this step with one caelestis.user.js in Downloads, on-device storage so the button reads Move, and Move circled in the Userscripts folder. -->

6. Open [Wplace](https://wplace.live) in Safari. Tap the extensions button at the left of the address bar, then tap **Userscripts**. If Safari asks for website access, allow it on `wplace.live`. You don't need to grant access to every website.

   ![The extensions button at the left of Safari's address bar is circled. Its menu lists Userscripts.](images/ios/ios-userscripts-06-open.png)

   <!-- capture: recapture the same step with Userscripts as the only extension in Safari's extensions menu. -->

   Userscripts lists **Caelestis**.

   ![The Userscripts popup on Wplace lists Caelestis.](images/ios/ios-userscripts-07-scripts.png)

7. Reload Wplace and tap the Caelestis moon among the map buttons, at the bottom right in the default layout. Caelestis is ready when the panel opens with **Local** in the template list.

   <!-- capture: iPhone Safari on Wplace in the default layout, the Caelestis moon outlined among the map buttons, no alarm badge on the moon. -->

Next, [make your first template](Your-first-template). On a touchscreen, press and hold a row in the panel wherever this wiki says right-click.

To update the userscript later, see [Keep Caelestis up to date](Keep-Caelestis-up-to-date#iphone-and-ipad-with-userscripts).

## Set up the TestFlight app

The Caelestis app needs iOS or iPadOS 18 or later. You install it through **TestFlight**, Apple's free app for beta apps.

1. Install **TestFlight** from the App Store. Then open the [Caelestis TestFlight link](https://testflight.apple.com/join/7fCg824A) on your iPhone or iPad and install Caelestis.
2. Open the **Caelestis** app. It shows **Turn on Caelestis in Safari** and a short video of the switches to flip.
3. Tap **Open Safari Settings**. Before iOS 26.2 the app has no such button: open **Settings** → **Apps** → **Safari** → **Extensions** → **Caelestis** yourself.
4. Turn on **Allow Extension**, and set **wplace.live** to **Allow**.
5. Return to the app and tap **Open Wplace**. From iOS 26.2, the app first confirms **Caelestis is on in Safari**.
6. Tap the Caelestis moon among the map buttons. Caelestis is ready when the panel opens with **Local** in the template list.

<!-- capture: three iPhone screens side by side: the Caelestis app's "Turn on Caelestis in Safari" screen with Open Safari Settings, the Caelestis extension's page in Settings with Allow Extension on and wplace.live set to Allow, and Wplace in Safari with the moon outlined. -->

The app can also notify you when your [charges](Glossary#charges) are full. See [Charge and level reminders](Charge-and-level-reminders).
