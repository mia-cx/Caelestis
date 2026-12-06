---
title: "Blue Marble alternative: move your templates to Caelestis"
description: Blue Marble is unmaintained since 1 December 2026. Caelestis is a free Wplace overlay that takes your Blue Marble templates. What carries over, and how to move.
---

On 1 December 2026, SwingTheVine marked Blue Marble as unmaintained. Caelestis is a free, open-source Wplace overlay you can move to: an extension for Chrome and Firefox, and a userscript for other browsers. Your Blue Marble templates come with you. Download them from Blue Marble's Template Wizard and import each image into Caelestis. It opens where it was on the map, under its own name.

Thank you, SwingTheVine, for Blue Marble. Its README invites anyone to fork the project and distribute a maintained copy, and its code is open under the Mozilla Public License 2.0. If you would rather keep Blue Marble itself, a maintained fork is the way its author suggests.

## Move your templates

You need Blue Marble still enabled, and [Caelestis installed](/docs/start-here/install/) in the same browser. Both can run on Wplace at once while you move.

1. In Blue Marble's main window, click the wizard button (🧙, **Template Wizard**). Click **Download all templates**. Blue Marble saves each template as a PNG at its real size, one image pixel per map pixel.
2. On Wplace, open the Caelestis moon. Click the import button beside **Local**, or **Import a template** below the list, and choose one of the PNGs. It opens in the [template studio](/docs/use-caelestis/template-studio/) at 100% scale, at the position its file name records, named after the template. A file named `323-1784-809-148_Strawberry.png` opens in tile 323, 1784, at pixel 809, 148, named `Strawberry`.

   ![The Caelestis panel with the import button beside Local circled, and Import a template below the list.](images/blue-marble/import-template.webp)

3. In **Palette**, choose **All**. The studio starts with only the colours your Wplace account owns, and swaps any other colour for the nearest owned one.
4. Click **Save**. The template appears under **Local**.

Repeat steps 2 to 4 for each PNG. Once your artwork lines up on the map, you can turn Blue Marble off in your userscript manager.

## Import Blue Marble .json files

Caelestis also imports Blue Marble `.json` files in one step, in both its older format and the one it has used since version 0.88. Choose the file in step 2. Each template in it, up to 64 per file, lands at its saved position with its name. Caelestis moves any colour that isn't a Wplace colour to the nearest one and tells you how many pixels it moved.

## What carries over

- **Pixels and size.** Each PNG holds the template's pixels at their size on the map.
- **Position.** The file name holds it, and Caelestis places the template there.
- **Colours.** Pixels already in Wplace colours stay as they are with **Palette** on **All**. The studio's **Dither** starts on **None**, so it doesn't mix colours unless you ask.
- **Name.** The part of the file name after the position becomes the template name. Blue Marble writes spaces as hyphens when it downloads, so `My Template` arrives as `My-Template`.

Blue Marble's colour filter choices, which templates were enabled, and its settings stay in Blue Marble. In Caelestis, set colours per template under **Colours** in the template display menu, as [Overlay and painting](/docs/use-caelestis/overlay-and-painting/) shows.

## What Blue Marble does that Caelestis doesn't

- **Paint the Transparent colour.** Blue Marble reads `#deface` pixels as Wplace's Transparent colour. In a Caelestis template, a transparent pixel means any colour is fine, so a template can't ask for Transparent paint.
- **Pixels to your next level.** Blue Marble shows how many pixels you need to level up. Caelestis doesn't.
- **Tile and pixel coordinates.** Blue Marble shows a pixel's tile and pixel coordinates when you click it. Caelestis doesn't show them.
- **Palette at the top.** Blue Marble can move Wplace's colour palette to the top of the screen while you paint. Caelestis leaves it where Wplace puts it.

## What works differently

| Task | Blue Marble | Caelestis |
| --- | --- | --- |
| Install | Userscript, in Tampermonkey | Chrome, Firefox, or userscript |
| iPhone and iPad | :yes: Its README lists Safari | :yes: Userscript, in the Userscripts app |
| Place a template | Type tile and pixel coordinates | Drag it on the map, or type X and Y |
| Wplace colours | Convert the image first, elsewhere | The template studio converts it |
| One colour at a time | :yes: Colour filter | :yes: Colour toggles per template |
| Pick a template colour | :yes: Wplace's eyedropper | :yes: Wplace's picker or middle-click |
| Pixels left to paint | :unknown: Not in its README | :yes: Markers and counts per colour |
| Paint with an alliance | :unknown: Not in its README | :yes: On a [Caelestis server](/docs/start-here/connect-to-a-server/) |
| Licence | Mozilla Public License 2.0 | MCX License, based on MPL 2.0 |

Sources: [Blue Marble's README](https://github.com/SwingTheVine/Wplace-BlueMarble/blob/main/docs/README.md), [the commit that marks it unmaintained](https://github.com/SwingTheVine/Wplace-BlueMarble/commit/a9e1e8a6), [its template storage and download code](https://github.com/SwingTheVine/Wplace-BlueMarble/blob/main/src/templateManager.js). Checked on 6 December 2026.

## Get Caelestis

Comparing other overlays too? See [Wplace overlays compared](/compare/). Wondering about your account? Read [whether Caelestis is safe to use](/safe/).

1. Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or install [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) for other browsers. On iPhone and iPad, follow [Caelestis on iPhone and iPad](/docs/start-here/iphone-and-ipad/).
2. Follow the [install guide](/docs/start-here/install/), then move your first Blue Marble template with the steps above.
