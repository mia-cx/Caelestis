---
title: Wplace templates, built in and with Caelestis
description: How to put a template on Wplace using its built-in overlays step by step, and what my free Caelestis extension adds without losing any of your templates.
---

Wplace has templates built in already (they call them overlays): log in, open **Overlays** on the map, upload an image or a `.wplace` file, set its top-left pixel, and paint while it marks wrong and missing pixels for you. Caelestis is a free extension I make that works right on top of them, adding a template studio with dithering and colour control, markers that stay visible when you zoom out, and live sharing for alliances. It reads your Wplace personal and alliance templates too, so you don't lose anything you already made.

## Putting a template on Wplace

1. Log in and open **Overlays** from the map.
2. Upload a PNG, WebP, JPG, ORA or PSD file, import a `.wplace` file, or start a blank project in Pixel-art Studio. Wplace converts imported art to its palette automatically, so check the converted colours before you save.
3. Set the position. The anchor is the artwork's top-left pixel (not its center), entered as tile X, tile Y, pixel X and pixel Y, and use exact coordinates when your group needs the same starting point.
4. Open the overlay in paint mode and drop its opacity until you can see the canvas underneath. Wplace puts a red X on wrong pixels and a grey question mark on missing ones, and it can show just the colour selected in your palette.
5. To share it, export a `.wplace` file for teammates to import. If you're in an alliance and have the permission, you can share artwork through the alliance's overlay library at positions alliance staff set.

It's only a guide though: Wplace's guide says it does not place pixels on the shared map.

Wplace's patch notes list more too: remaining pixels and a percentage for every colour, Z to travel to a pixel that still needs the selected colour, a pixel editor with layers, export as PNG, JPEG, ORA or PSD, Google Drive sync, and overlays up to 4,096 pixels on a side.

Sources: [Wplace's overlays guide](https://wplace.live/guides/overlays), [Wplace's patch notes](https://wplace.live/patch-notes) (v1.3.2, v1.6.0, v1.6.3, v1.6.7 and v1.6.14). Checked on 6 December 2026.

## Wplace's overlays next to Caelestis

| Feature | Wplace | Caelestis |
| --- | --- | --- |
| Image to palette | :yes: | :yes: |
| Dither choice | :unknown: Not described | :yes: Algorithm and strength |
| Owned colours only | :unknown: Not described | :yes: |
| Wrong-pixel markers | :yes: | :yes: |
| Fixed-size markers | :unknown: Not described | :yes: Keep their size zoomed out |
| One colour at a time | :yes: | :yes: |
| Pixels left per colour | :yes: | :yes: |
| Largest template | 4,096 pixels a side | 64 megapixels |
| Pixel and layer editor | :yes: | :no: Edit the image elsewhere, then import it |
| Blue Marble import | :unknown: Not described | :yes: |
| Alliance sharing | :yes: Alliance overlay library | :yes: On a Caelestis server |
| Live viewports | :unknown: Not described | :yes: On a Caelestis server |
| Progress history | :unknown: Not described | :yes: Timelapses, on a Caelestis server |

Wplace's column comes from its [overlays guide](https://wplace.live/guides/overlays) and [patch notes](https://wplace.live/patch-notes), checked on 6 December 2026 ("Not described" just means those pages don't mention it). Caelestis's column comes from [its docs](/docs/), and if you wanna see other overlays too, check [Wplace overlays compared](/compare/).

## What Caelestis adds

**Control over the conversion.** In the [template studio](/docs/use-caelestis/template-studio/) you can crop and resize your image right on the map, limit it to all, free, premium or owned colours, and pick how colours get matched. You also get levels, curves and other effects for adjusting tones, a dither algorithm with adjustable strength for mixing palette colours, and scopes so you can compare the source with the output.

![The template studio's Dither window set to Floyd–Steinberg at 100% strength, beside a dithered photo of a dog placed on the map.](images/templates/studio-dither.webp)

**Markers you can actually see zoomed out.** Caelestis keeps crosshair markers the same size on screen as you zoom, so a griefed or missing pixel on a big artwork shows up without zooming into every part of it. Every swatch counts what's left of its colour, and holding Shift while you paint keeps the brush on unfinished pixels that still need the selected colour (more in [overlay and painting](/docs/use-caelestis/overlay-and-painting/)).

![Caelestis zoomed out over a large artwork on Wplace: crosshairs on the sleeve mark pixels still waiting for the selected colour, and each palette swatch counts the pixels left.](images/templates/markers-zoomed-out.webp)

**A library for lots of templates.** You can organise templates into folders with tags, filter them, and sort by remaining work. Import a Blue Marble export or a `.wplace` file straight to its saved position, or capture artwork right off the canvas, up to 64 megapixels per template. Details in [templates](https://caelest.is/docs/use-caelestis/templates/).

**Painting with an alliance.** Hook up a Caelestis server and your alliance can share templates that update live, see each painter's viewport and drafts, and claim regions to paint. The web dashboard tracks shared progress and plays each template's history back as a timelapse (see [progress and collaboration](/docs/use-caelestis/progress-and-collaboration/)).

The catch: alliance sharing needs a Caelestis server, so someone in the alliance has to [run one](/docs/run-a-server/self-hosting/) with Docker or on Cloudflare. Everything else works solo.

## Your Wplace templates come with you

Caelestis syncs its local templates with your Wplace personal templates, so any overlay you made in Wplace already shows up in its library, with Caelestis's own folders, appearance and source images kept alongside them. Your alliance's Wplace templates show up there too, and inside your alliance's headquarters, avatar and banner editors Caelestis places templates on that canvas as well. See [Wplace templates and events](https://caelest.is/docs/use-caelestis/templates/) and [alliance canvases](/docs/use-caelestis/alliance-canvases/).

Just like Wplace's overlays, Caelestis never paints for you: you place every pixel and hit Wplace's Paint button yourself. If you're wondering about your account, read [whether Caelestis is safe to use](/safe/).

## Try it

If you wanna give it a try, grab Caelestis from your browser's store:

- [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/)

For other browsers, the [install guide](/docs/start-here/install/) covers the userscript, and [iPhone and iPad](/docs/start-here/iphone-and-ipad/) works through Safari's Userscripts app (a Safari extension is in the works).
