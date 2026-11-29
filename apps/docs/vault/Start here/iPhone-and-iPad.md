---
title: Caelestis on iPhone and iPad
order: 2
---

Use the free **Userscripts** extension to run Caelestis in Safari. Tampermonkey also works on iOS and is easier to set up, but it’s paid.

1. Open [Userscripts by Justin Wasack](https://apps.apple.com/app/userscripts/id1463298887) in the App Store. Tap **Get**.

   <!-- screenshot: ios-userscripts-01-app-store.png — The Userscripts listing identifies Justin Wasack as the developer. -->
   ![The Userscripts listing identifies Justin Wasack as the developer.](images/ios/ios-userscripts-01-app-store.svg)
   *Illustration: which app to get.*

2. Open **Userscripts** once. Note the folder under **Current Directory**. The app picks a local folder for you. To use a different one, tap **Change Userscripts Directory**.

   <!-- screenshot: ios-userscripts-02-directory.png — The current directory is where Userscripts looks for scripts. -->
   ![The current directory is where Userscripts looks for scripts.](images/ios/ios-userscripts-02-directory.svg)
   *Illustration: where to find the scripts folder.*

3. Open **Settings** → **Apps** → **Safari** → **Extensions** → **Userscripts**. Turn on **Allow Extension**. On older iOS versions, **Safari** is directly under **Settings**.

   <!-- screenshot: ios-userscripts-03-enable.png — Path from Safari settings to the Allow Extension switch. -->
   ![Path from Safari settings to the Allow Extension switch.](images/ios/ios-userscripts-03-enable.svg)
   *Illustration: enabling Userscripts for Safari.*

4. In Safari, touch and hold the [Caelestis userscript download](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js). Choose **Download Linked File**.

   <!-- screenshot: ios-userscripts-04-download.png — Download the link as a file rather than opening the script text. -->
   ![Download the link as a file rather than opening the script text.](images/ios/ios-userscripts-04-download.svg)
   *Illustration: downloading the installer.*

5. Open **Files** → **Downloads** in your Safari download location. Touch and hold `caelestis.user.js`, choose **Move**, then select the folder from step 2 and tap **Move**. Keep the `.user.js` ending.

   <!-- screenshot: ios-userscripts-05-move.png — Move caelestis.user.js from Downloads into the directory selected in Userscripts. -->
   ![Move caelestis.user.js from Downloads into the directory selected in Userscripts.](images/ios/ios-userscripts-05-move.svg)
   *Illustration: the source file and its destination.*

6. Open [Wplace](https://wplace.live) in Safari. Open the page menu beside the address bar (or the extensions button on iPad) and tap **Userscripts**. If Safari asks for website access, allow it on `wplace.live`. You don’t need to grant access to every website.

   <!-- screenshot: ios-userscripts-06-permission.png — Grant the extension access to wplace.live. -->
   ![Grant the extension access to wplace.live.](images/ios/ios-userscripts-06-permission.svg)
   *Illustration: granting access on this website.*

7. Reload Wplace. Tap the Caelestis moon beside the map controls. If the panel opens with **Local** in the template list, Caelestis is ready. Continue with [Getting started](Getting-started).

   <!-- screenshot: ios-userscripts-07-open.png — The moon opens the template panel. -->
   ![The moon opens the template panel.](images/ios/ios-userscripts-07-open.svg)
   *Illustration: checking that Caelestis loaded.*

## Update Caelestis

Userscripts can check for new versions, but it doesn’t install them automatically by default. Open its Safari popup, tap the **Show updates** icon, then tap **Check Updates**. If Caelestis appears, tap **Update** beside it and reload Wplace.

<!-- screenshot: ios-userscripts-08-update.png — Check Updates finds a new version; Update installs it. -->
![Check Updates finds a new version; Update installs it.](images/ios/ios-userscripts-08-update.svg)
*Illustration: checking for and installing an update.*

You can also repeat steps 4 and 5. Replace the old `caelestis.user.js` rather than keeping two copies. See the [Userscripts guide](https://github.com/quoid/userscripts#ios-ipados) for its folder and update settings.
