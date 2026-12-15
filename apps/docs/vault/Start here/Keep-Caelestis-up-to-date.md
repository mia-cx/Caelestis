---
title: Keep Caelestis up to date
order: 5
---

Update Caelestis to get the latest fixes and features. How depends on how you installed it. To see which version you run, open **Settings → About** in the Caelestis panel.

## The extension

The Chrome Web Store and Firefox Add-ons update the extension for you. Reload Wplace to start using the new version.

## The userscript in Violentmonkey

When a new version is out, Caelestis says so on Wplace: **Caelestis v… is available.**

1. Click **Update userscript** in that message. Violentmonkey opens the installer.
2. Confirm the update in Violentmonkey.
3. Reload Wplace.

<!-- capture: The "Caelestis v… is available." message on Wplace with its Update userscript button, current pixel UI. Crop to the message. -->

To stop these messages, turn off **Userscript updates** in **Settings → Notifications**. Violentmonkey also checks for updates on its own schedule.

## iPhone and iPad with Userscripts

Userscripts can check for new versions, but doesn't install them unless you ask:

1. On Wplace in Safari, open the Userscripts popup from the extensions button at the left of the address bar.
2. Tap the **Show updates** icon, then **Check Updates**.
3. If Caelestis appears, tap **Update** beside it, and reload Wplace.

You can also download the userscript again and move it into the Userscripts folder, as in steps 4 and 5 of [Install with Userscripts](iPhone-and-iPad#install-with-userscripts). Replace the old `caelestis.user.js` rather than keeping two copies. See the [Userscripts guide](https://github.com/quoid/userscripts#ios-ipados) for its update settings.

## The TestFlight app

New versions of the Caelestis app arrive through TestFlight. Open **TestFlight** and tap **Update** beside Caelestis, or turn on automatic updates there.
