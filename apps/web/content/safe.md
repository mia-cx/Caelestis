---
title: Is Caelestis safe to use?
description: What Caelestis actually does on your Wplace account, which switches trip Wplace's anti-cheat flags, where your data goes, and what its permissions are for.
---

<!--
Every claim here comes from the source: the Dangerous settings from
packages/shared/src/simulated-input.ts and packages/ui/src/settings/GlobalSettings.svelte, the
data from src/legal/privacy/, the permissions from apps/userscript/build.mjs. Change this page
when they change.
-->

Caelestis draws your templates over Wplace and reads the map, and it never paints on its own. Out of the box it doesn't trip any of the flags Wplace's anti-cheat records, cause every feature that would starts turned off until you flip it on yourself. Your data only goes to a Caelestis server if you actually connect one, the extension only asks for storage and access to wplace.live, and all the code is public.

## Your Wplace account

Wplace decides who it bans, so I can't promise it won't ban you (nobody outside Wplace can). Its rules ban painting with automation tools, multiple accounts, and other "technical means to interact with pixels in an unauthorised manner", as quoted in the [Wplace modding guide](https://build.wikiplace.live/).

Caelestis only sends a paint when you press Paint, or a key you bound to it. In territory event capture lobbies it counts down to your slot, and you still press Paint yourself.

Pawtect (Wplace's anti-cheat) sets a flag whenever a script holds a paint key, moves the pointer while you paint, clicks a palette colour, or clicks Paint, and it keeps sending that flag with every paint until you reload Wplace. What Wplace actually does with those flags happens on its servers, out of view. [Read what Pawtect collects.](https://build.wikiplace.live/anti-cheat/)

These run by default and don't set any flag:

- Holding Shift while you paint just filters your own key presses and mouse moves, so your brush only paints pixels your template still needs in that colour (it doesn't add any input of its own).
- In the territory event's Paint panel, Caelestis adds an Erase button, and tapping it presses Wplace's eraser key, which Pawtect doesn't check.
- Under **Wplace performance**, six fixes cut out waste in Wplace's own client, like redrawing the map when nothing moved and downloading tiles that haven't changed. They leave Pawtect, Wplace's bot check, and its Turnstile captcha running just as they would without Caelestis, and you can turn each one off.

## What you can switch on

Everything that sends Wplace simulated input on the world map lives under [Dangerous settings](/docs/use-caelestis/settings-and-shortcuts/#dangerous-settings). All five start turned off, and each one names the flags it sets.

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

Wplace's alliance canvases (the HQ, avatar and banner) don't check input, so those features work there without flipping the switches, though Paint past skipped pixels still needs its switch on while Wplace's world paint drawer is open underneath.

## Where your data goes

Your templates and settings stay right in your browser. Caelestis reads your Wplace user ID, display name, owned colours, charges and templates from Wplace, and it never reads your Wplace session cookie.

Without a server connected, it only sends data to:

- Wplace, as you paint.
- Image addresses you paste into the template studio (without your cookies).
- GitHub, and only from the userscript, to check for a new release while **Userscript updates** is on.

If you do connect a server, it gets your access token (if you entered one), random IDs for your browser and tabs, and your IP address. Once Caelestis opens a live connection for painters, the server also gets your Wplace user ID and display name. Three switches, all on by default, send more: **Report my activity** sends the pixels you paint, **Share tiles** sends the map tiles you load, and **Share where I am** shows other painters where you're looking and what you drafted. Reports and tiles only go to servers with a template on that map tile.

The privacy policy lists every service that receives data, and the Caelestis project doesn't run any of them (and there are no ads). [Read the privacy policy.](/legal/privacy/)

## The code and permissions

- All the source code is public on [GitHub](https://github.com/mia-cx/Caelestis) under the [MCX License](https://github.com/mia-cx/Caelestis/blob/main/LICENSE), based on the Mozilla Public License 2.0.
- Grab the extension from the Chrome Web Store or Firefox Add-ons, or get the userscript from [GitHub releases](https://github.com/mia-cx/Caelestis/releases).
- The extension only asks for two permissions: storage (for your settings and server tokens, which the Wplace page can't read) and access to wplace.live (to draw templates over the map and compare them with Wplace's tiles). It doesn't run on any other site.
- On Firefox, the extension also declares what data it can send: your Wplace ID and name, server tokens, your painting activity, and map tiles, and all of that only goes to servers you connect.
- There's no Caelestis account to make. Servers are completely optional, so templates, the overlay and the studio all work without one.

## What can still go wrong

- Wplace can change its rules and its anti-cheat whenever it wants.
- Whoever runs a server sees what your connection sends it and decides how long to keep it, so ask them for their privacy policy. A standard Caelestis server records which Wplace accounts connect from your browser using a keyed hash of your IP address in stead of the address itself, so admins can spot one person using several accounts, and it deletes each record 30 days after you last connect.
- The userscript lives inside a userscript manager, which can run code on any site you allow it on. The manager pulls the userscript and its updates from GitHub releases, and its dithering library from jsDelivr (the extension just updates through its store).
- Your local templates sit in Wplace's own site storage, which means Wplace and any other userscript on wplace.live can read them.

## Install Caelestis

- [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/)

Not on Chrome or Firefox? Check the [install guide](/docs/start-here/install/).
