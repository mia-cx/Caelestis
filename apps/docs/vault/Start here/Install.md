---
title: Install Caelestis
order: 1
aliases:
  - start-here/install-the-userscript
---

<!-- story: As a painter, I want to install Caelestis in the browser I paint in, so that its moon appears on Wplace. -->
<!-- findings: F-IN1, F-IN2, F-IN3, F-IN5, F-IN6, N6, N7, N8, A4, A5 -->

Install Caelestis in the browser you use for Wplace. The extension and the userscript share the same interface at the same version.

For Safari on iPhone or iPad, follow [Caelestis on iPhone and iPad](iPhone-and-iPad).

The Caelestis app for Safari on Mac, iPhone and iPad is in a private TestFlight beta and isn't public yet. On a Mac, use Firefox or a Chromium browser for now.

[![Get the add-on for Firefox](images/install/banner-firefox-add-ons.svg)](https://addons.mozilla.org/en-US/firefox/addon/caelestis/) [![Available in the Chrome Web Store](images/install/banner-chrome-web-store.png)](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)

## Install the extension

1. Select your browser's store badge above and add the extension.
2. Open or reload [Wplace](https://wplace.live). Click the Caelestis moon in the bottom-right corner of the map, beside Wplace's **Favorite places**.
3. Follow [Getting started](Your-first-template) to place your first template.

## Move from the userscript to the extension

1. Leave the userscript enabled. Install the extension in the same browser profile.
2. Reload Wplace. An extension without saved settings takes over the userscript's server connections, tokens and settings. The page reloads after the transfer.
3. Open **Settings → Servers** and check your connections. Your local templates stay where they are, because both copies read the same ones. Once you see your artwork and settings, you can disable the userscript.

If both copies already have settings, open **Settings → About** on Wplace with both enabled. The transfer buttons appear there only while Caelestis finds the other copy. In the extension, **Import from userscript** replaces the extension's settings and reloads the page. **Send to userscript** replaces the userscript's settings with the extension's. When the userscript runs the panel, the buttons read **Import from extension** and **Send to extension**. Confirm **Import** or **Send** after checking which copy will receive the settings.

## Install the userscript

1. Install [Violentmonkey](https://violentmonkey.github.io/get-it/) for your browser.
2. On Chromium browsers, open Violentmonkey's extension details. Enable **Allow user scripts** if your browser offers it.

   ![Allow user scripts in the browser's extension settings.](images/install/allow-user-scripts.png)

3. Open the [Caelestis userscript installer](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js). Confirm **Install** in Violentmonkey.
4. Open or reload Wplace and click the Caelestis moon in the bottom-right corner of the map.


For shared artwork, [connect to your group's server](Join-your-groups-server).
