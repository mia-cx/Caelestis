---
title: Install Caelestis
order: 1
aliases:
  - start-here/install-the-userscript
---

Install Caelestis in the browser you paint in. When it works, a moon button appears among Wplace's map controls, and clicking it opens the Caelestis panel.

Caelestis follows the language you choose in Wplace. The dashboard and Wplace Museum follow your browser. Untranslated text appears in English. You can [help translate Caelestis](https://translate.caelest.is/).

## Choose how to install

| You paint in | Install |
| --- | --- |
| Chrome, Edge, Brave or another Chromium browser, version 111 or later | [The extension from the Chrome Web Store](#install-the-extension) |
| Firefox 140 or later | [The extension from Firefox Add-ons](#install-the-extension) |
| An Android phone or tablet | Firefox for Android 142 or later, with [the extension from Firefox Add-ons](#install-the-extension). Chrome on Android can't install extensions. |
| Safari on iPhone or iPad | [Caelestis on iPhone and iPad](iPhone-and-iPad) |
| Safari on Mac, macOS 13 or later | [The Caelestis app from TestFlight](#safari-on-mac) |

Choose the extension where you can: the store keeps it up to date for you. The [userscript](#install-the-userscript) has the same features. Use it if you already run scripts in Violentmonkey, or your browser can't install the extension.

[![Get the add-on for Firefox](images/install/banner-firefox-add-ons.svg)](https://addons.mozilla.org/en-US/firefox/addon/caelestis/) [![Available in the Chrome Web Store](images/install/banner-chrome-web-store.png)](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)

## Install the extension

1. Select your browser's store badge above and add Caelestis. On Android, open Firefox Add-ons in Firefox for Android.
2. Open or reload [Wplace](https://wplace.live).
3. Click the Caelestis moon in the bottom-right corner of the map, beside Wplace's **Favorite places**. The panel opens with **Local** at the top of the template list.

   ![The bottom-right corner of the Wplace map, with the Caelestis moon outlined below Favorite places.](images/install/moon-desktop.png)

Next, [make your first template](Your-first-template).

## Safari on Mac

The Caelestis app for Safari is in a public beta on TestFlight, and needs macOS 13 or later.

1. Install **TestFlight** from the Mac App Store. Then open the [Caelestis TestFlight link](https://testflight.apple.com/join/7fCg824A) and install Caelestis.
2. In Safari, open **Settings → Extensions** and turn on Caelestis.
3. Allow Caelestis on `wplace.live`.
4. Reload [Wplace](https://wplace.live) and click the Caelestis moon in the bottom-right corner of the map.

Next, [make your first template](Your-first-template).

## Install the userscript

1. Install [Violentmonkey](https://violentmonkey.github.io/get-it/) for your browser.
2. On a Chromium browser, open Violentmonkey's extension details and turn on **Allow user scripts** if your browser shows it.

   ![Allow user scripts in the browser's extension settings.](images/install/allow-user-scripts.png)

3. Open the [Caelestis userscript installer](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) and confirm **Install** in Violentmonkey.
4. Open or reload Wplace and click the Caelestis moon in the bottom-right corner of the map.

Next, [make your first template](Your-first-template).

## Move from the userscript to the extension

Your templates stay where they are, because the userscript and the extension read the same ones. Only your server connections and settings need to move.

1. Leave the userscript on, and install the extension in the same browser profile.
2. Reload Wplace. A new extension copies your server connections, tokens and settings from the userscript, then reloads the page.
3. Open **Settings → Servers** and check that your servers are listed. Once you see your templates and settings, turn the userscript off in Violentmonkey.

If the extension already had settings of its own, it doesn't copy anything. Move them by hand, with both still on:

1. Open the Caelestis panel and choose **Settings → About**. Only one copy runs the panel at a time, and About names it: **Extension** or **Userscript**. The transfer buttons appear only while Caelestis finds the other copy.
2. Choose **Import from userscript** to replace the running copy's servers and settings with the other copy's. Choose **Send to userscript** to replace the other copy's with the running copy's.
3. Read which copy the dialog says will be replaced, then confirm **Import** or **Send**. An import reloads Wplace.

When the userscript runs the panel, the same buttons read **Import from extension** and **Send to extension**.

For shared artwork, [join your group's server](Join-your-groups-server).
