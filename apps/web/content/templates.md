---
title: Wplace templates, built in and with Caelestis
description: How to put a template on Wplace with its built-in overlays, step by step, and what the free Caelestis extension adds without losing your templates.
---

Wplace has templates built in, called overlays: log in, open **Overlays** on the map, upload an image or a `.wplace` file, set its top-left pixel, and paint while it marks wrong and missing pixels. Caelestis, a free extension, works on top of them. It adds a template studio with dithering and colour control, markers that stay visible zoomed out, and live sharing for alliances. It reads your Wplace personal and alliance templates, so none are lost.

## Put a template on Wplace

1. Log in and open **Overlays** from the map.
2. Upload a PNG, WebP, JPG, ORA or PSD file, import a `.wplace` file, or start a blank project in Pixel-art Studio. Wplace converts imported artwork to its palette. Check the converted colours before you save.
3. Set the position. The anchor is the artwork's top-left pixel, not its centre, entered as tile X, tile Y, pixel X and pixel Y. Use exact coordinates when your group needs the same starting point.
4. Open the overlay in paint mode and lower its opacity until you can see the canvas. Wplace marks wrong pixels with a red X and missing ones with a grey question mark, and can show only the colour selected in your palette.
5. To share it, export a `.wplace` file for teammates to import. Alliance members with the permission share artwork through the alliance's overlay library, at positions alliance staff set.

The overlay is only a guide: Wplace's guide says it does not place pixels on the shared map.

Wplace's patch notes list more: remaining pixels and a percentage for every colour, Z to travel to a pixel that still needs the selected colour, a pixel editor with layers, export as PNG, JPEG, ORA or PSD, Google Drive sync, and overlays up to 4,096 pixels on a side.

Sources: [Wplace's overlays guide](https://wplace.live/guides/overlays), [Wplace's patch notes](https://wplace.live/patch-notes) (v1.3.2, v1.6.0, v1.6.3, v1.6.7 and v1.6.14). Checked on 6 December 2026.

## Wplace's overlays beside Caelestis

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

Wplace's column comes from its [overlays guide](https://wplace.live/guides/overlays) and [patch notes](https://wplace.live/patch-notes), checked on 6 December 2026. "Not described" means those pages don't mention it. Caelestis's column comes from [its docs](/docs/). For other overlays as well, see [Wplace overlays compared](/compare/).

## What Caelestis adds

**Control over the conversion.** The [template studio](/docs/use-caelestis/template-studio/) crops and resizes your image on the map, limits it to all, free, premium or owned colours, and lets you choose how colours match. Levels, curves and other effects adjust tones, and a dither algorithm with adjustable strength mixes palette colours. Scopes compare the source with the output.

![The template studio's Dither window set to Floyd–Steinberg at 100% strength, beside a dithered photo of a dog placed on the map.](images/templates/studio-dither.webp)

**Markers you can see zoomed out.** Caelestis's crosshair markers keep their size on screen as you zoom, so a griefed or missing pixel on a large artwork shows without zooming in on every part. Each swatch counts what's left of its colour, and holding Shift while you paint keeps the brush on unfinished pixels that need the selected colour. See [overlay and painting](/docs/use-caelestis/overlay-and-painting/).

![Caelestis zoomed out over a large artwork on Wplace: crosshairs on the sleeve mark pixels still waiting for the selected colour, and each palette swatch counts the pixels left.](images/templates/markers-zoomed-out.webp)

**A library for many templates.** Keep templates in folders with tags, filter them, and sort by remaining work. Import a Blue Marble export or a `.wplace` file at its saved position, or capture artwork straight from the canvas. A template can hold up to 64 megapixels. See [templates](https://caelest.is/docs/use-caelestis/templates/).

**An alliance that paints together.** On a Caelestis server, your alliance shares templates that update live, sees each painter's viewport and drafts, and claims regions to paint. The web dashboard shows shared progress and plays each template's history as a timelapse. See [progress and collaboration](/docs/use-caelestis/progress-and-collaboration/).

The catch: alliance sharing needs a Caelestis server, and someone in the alliance has to [run one](/docs/run-a-server/self-hosting/) with Docker or on Cloudflare. Everything else works alone.

## Your Wplace templates come with you

Caelestis syncs its local templates with your Wplace personal templates, so the overlays you made in Wplace show up in its library, and its own folders, appearance and source images are kept alongside them. Your alliance's Wplace templates appear in the library too. Inside your alliance's headquarters, avatar and banner editors, Caelestis places templates on that canvas as well. See [Wplace templates and events](https://caelest.is/docs/use-caelestis/templates/) and [alliance canvases](/docs/use-caelestis/alliance-canvases/).

Like Wplace's overlays, Caelestis never paints for you: you place every pixel and press Wplace's Paint button yourself. Read [whether Caelestis is safe to use](/safe/).

## Try it

Add Caelestis from your browser's store:

- [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/)

The [install guide](/docs/start-here/install/) covers the userscript for other browsers, and [iPhone and iPad](/docs/start-here/iphone-and-ipad/) through Safari's Userscripts app. A Safari extension is in the works.
