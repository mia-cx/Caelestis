---
title: Is Caelestis safe to use?
description: What the Caelestis Wplace extension does on your account, which switches trip Wplace's anti-cheat flags, where your data goes, and what its browser permissions are for.
---

<!--
Every claim here comes from the source: the Dangerous settings from
packages/shared/src/simulated-input.ts and packages/ui/src/settings/GlobalSettings.svelte, the
data from src/legal/privacy/, the permissions from apps/userscript/build.mjs. Change this page
when they change.
-->

Caelestis draws your templates over Wplace and reads the map. It never paints on its own. With its default settings it trips none of the flags Wplace's anti-cheat records. The features that would are off until you switch them on. Your data goes to a Caelestis server only if you connect one. The extension asks only for storage and for access to wplace.live, and its code is public.

## Your Wplace account

Wplace decides who it bans, and nobody outside Wplace can promise it won't ban you. Its rules ban painting with automation tools, multiple accounts, and other "technical means to interact with pixels in an unauthorised manner", as the [Wplace modding guide](https://build.wikiplace.live/) quotes them.

Caelestis sends a paint only when you press Paint, or a key you bound to it. In territory event capture lobbies it counts down to your slot, and you press Paint yourself.

Pawtect, Wplace's anti-cheat, sets a flag when a script holds a paint key, moves the pointer while you paint, clicks a palette colour, or clicks Paint. It sends the flag with every paint until you reload Wplace. What Wplace does with the flags happens on its servers, out of view. [Read what Pawtect collects.](https://build.wikiplace.live/anti-cheat/)

These run by default and set no flag:

- Holding Shift while you paint filters your own key presses and mouse moves, so the brush paints only pixels your template still needs in that colour. It adds no input of its own.
- In the territory event's Paint panel, Caelestis adds an Erase button. When you tap it, it presses Wplace's eraser key, which Pawtect doesn't check.
- Under **Wplace performance**, six fixes cut waste in Wplace's own client, such as redrawing the map when nothing moves and downloading tiles that haven't changed. They leave Pawtect, Wplace's bot check, and its Turnstile captcha running as they would without Caelestis. You can turn each one off.

## What you can switch on

[Dangerous settings](/docs/use-caelestis/settings-and-shortcuts/#dangerous-settings) holds every feature that sends Wplace simulated input on the world map. All five start off, and each names the flags it sets.

- **Keep picking while dragging**\
  Holding the middle button picks each template colour it passes, so Space paints the template as you drag. Sets UntrustedPalette and UntrustedPointer.
- **Update cursor after flying**\
  After a flight, jump or pan ends under a still mouse, Wplace's hover square moves to where the mouse points. Sets UntrustedPointer.
- **Paint past skipped pixels**\
  Shift+Space keeps painting past pixels it skips by pressing Space and moving the pointer for you. Sets UntrustedPaintHold and UntrustedPointer.
- **Cycle unfinished colours**\
  The next- and previous-colour keys click Wplace's palette. Sets UntrustedPalette.
- **Paint key commits drafts**\
  The paint key clicks Wplace's Paint button to send your draft. Sets UntrustedPaintSubmit.

Wplace's alliance canvases, the HQ, avatar and banner, check no input, so these features work there without their switches. Paint past skipped pixels still needs its switch while Wplace's world paint drawer is open underneath.

## Your data

Your templates and settings stay in your browser. Caelestis reads your Wplace user ID, display name, owned colours, charges and templates from Wplace. It never reads your Wplace session cookie.

Without a server, Caelestis sends data only to:

- Wplace, as you paint.
- Image addresses you paste into the template studio, without your cookies.
- GitHub, from the userscript only, to check for a new release while **Userscript updates** is on.

A server you connect to receives your access token if you entered one, random IDs for your browser and tabs, and your IP address. Once Caelestis opens a live connection for painters, it also receives your Wplace user ID and display name. Three switches, all on by default, send it more: **Report my activity** sends the pixels you paint, **Share tiles** sends the map tiles you load, and **Share where I am** shows other painters where you are looking and what you drafted. Reports and tiles go only to servers with a template on that map tile.

The privacy policy names every service that receives data, and the Caelestis project runs none of them. Caelestis has no ads. [Read the privacy policy.](/legal/privacy/)

## The software

- The source code is public on [GitHub](https://github.com/mia-cx/Caelestis) under the [MCX License](https://github.com/mia-cx/Caelestis/blob/main/LICENSE), based on the Mozilla Public License 2.0.
- Get the extension from the Chrome Web Store or Firefox Add-ons, or the userscript from [GitHub releases](https://github.com/mia-cx/Caelestis/releases).
- The extension asks for two permissions: storage, for your settings and server tokens, which the Wplace page can't read; and access to wplace.live, to draw templates over the map and compare them with Wplace's tiles. It runs on no other site.
- On Firefox, the extension also declares the data it can send: your Wplace ID and name, server tokens, your painting activity, and map tiles. All of it goes only to servers you connect.
- You need no Caelestis account. Servers are optional: templates, the overlay and the studio all work without one.

## What can still go wrong

- Wplace can change its rules and its anti-cheat at any time.
- A server's owner sees what your connection sends it and decides how long to keep it. Ask them for their privacy policy. A standard Caelestis server records which Wplace accounts connect from your browser, with a keyed hash of your IP address rather than the address, so its administrators can spot one person using several accounts. It deletes each record 30 days after you last connect.
- The userscript runs inside a userscript manager, which can run code on any site you allow it. The manager downloads the userscript and its updates from GitHub releases, and its dithering library from jsDelivr. The extension updates through its store.
- Your local templates live in Wplace's own site storage, which Wplace and any other userscript on wplace.live can read.

## Install Caelestis

- [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/)

Not on Chrome or Firefox? [Follow the install guide.](/docs/start-here/install/)
