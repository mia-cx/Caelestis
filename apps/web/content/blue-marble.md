---
title: "Blue Marble alternative: move your templates to Caelestis"
description: "Blue Marble is unmaintained since 1 December 2026. Caelestis is a free Wplace overlay that imports its templates: what carries over, and how to move them."
---

On 1 December 2026, SwingTheVine marked Blue Marble as unmaintained. If you're looking for somewhere to move, I make Caelestis, a free, open-source Wplace overlay (an extension for Chrome and Firefox, and a userscript for other browsers), and your Blue Marble templates come with you. Just download them from Blue Marble's Template Wizard and import each image into Caelestis, and it opens right where it was on the map under its own name.

Genuinely though, thank you SwingTheVine for Blue Marble. Its README invites anyone to fork the project and distribute a maintained copy, and the code is open under the Mozilla Public License 2.0, so if you'd rather keep using Blue Marble itself, a maintained fork is what its author suggests.

## Moving your templates over

Leave Blue Marble enabled while you do this, and have [Caelestis installed](/docs/start-here/install/) in the same browser (both can run on Wplace at once while you move stuff over).

1. In Blue Marble's main window, click the wizard button (🧙, **Template Wizard**) and hit **Download all templates**. Blue Marble saves each template as a PNG at its real size, one image pixel per map pixel.
2. On Wplace, open the Caelestis moon, click the import button next to **Local** (or **Import a template** below the list), and pick one of the PNGs. It opens in the [template studio](/docs/use-caelestis/template-studio/) at 100% scale, at the position recorded in its file name and named after the template (so `323-1784-809-148_Strawberry.png` opens in tile 323, 1784, at pixel 809, 148, named `Strawberry`).

   ![The Caelestis panel with the import button beside Local circled, and Import a template below the list.](images/blue-marble/import-template.webp)

3. In **Palette**, pick **All** (the studio starts with only the colours your Wplace account owns, so otherwise it swaps any other colour for the nearest owned one).
4. Click **Save**, and the template shows up under **Local**.

Just repeat steps 2 to 4 for each PNG. Once everything lines up on the map, you can turn Blue Marble off in your userscript manager.

## Importing Blue Marble .json files

If you have Blue Marble `.json` files, Caelestis imports those in one step too, in both the older format and the one it's used since version 0.88. Pick the file in step 2, and each template inside (up to 64 per file) lands at its saved position with its name. If a colour isn't a Wplace colour, Caelestis moves it to the nearest one and tells you how many pixels it moved.

## What carries over

- **Pixels and size.** Each PNG holds the template's pixels at their real size on the map.
- **Position.** The file name holds it, so Caelestis drops the template straight there.
- **Colours.** Pixels already in Wplace colours stay untouched once **Palette** is on **All**, and the studio's **Dither** starts on **None** so it won't mix colours unless you ask it to.
- **Name.** Whatever comes after the position in the file name becomes the template name. Blue Marble writes spaces as hyphens when it downloads though, so `My Template` comes in as `My-Template`.

Your Blue Marble colour filter choices, which templates were enabled, and its settings stay behind in Blue Marble. In Caelestis you set colours per template under **Colours** in the template display menu (see [Overlay and painting](/docs/use-caelestis/overlay-and-painting/)).

## Stuff Blue Marble does that Caelestis doesn't

- **Paint the Transparent colour.** Blue Marble treats `#deface` pixels as Wplace's Transparent colour, whereas in a Caelestis template a transparent pixel just means any colour is fine, so a template can't ask for Transparent paint.
- **Pixels to your next level.** Blue Marble shows how many pixels you need to level up, and Caelestis doesn't.
- **Tile and pixel coordinates.** Blue Marble shows a pixel's tile and pixel coordinates when you click it; Caelestis doesn't show those.
- **Palette at the top.** Blue Marble can move Wplace's colour palette to the top of the screen while you paint, while Caelestis just leaves it where Wplace puts it.

## What works differently

| Task | Blue Marble | Caelestis |
| --- | --- | --- |
| Install | Userscript, in Tampermonkey | Chrome, Firefox, or userscript |
| iPhone and iPad | :yes: Its README lists Safari | :yes: App in TestFlight beta, or userscript in the Userscripts app |
| Place a template | Type tile and pixel coordinates | Drag it on the map, or type X and Y |
| Wplace colours | Convert the image first, elsewhere | The template studio converts it |
| One colour at a time | :yes: Colour filter | :yes: Colour toggles per template |
| Pick a template colour | :yes: Wplace's eyedropper | :yes: Wplace's picker or middle-click |
| Pixels left to paint | :unknown: Not in its README | :yes: Markers and counts per colour |
| Paint with an alliance | :unknown: Not in its README | :yes: On a [Caelestis server](/docs/start-here/connect-to-a-server/) |
| Licence | Mozilla Public License 2.0 | MCX License, based on MPL 2.0 |

Sources: [Blue Marble's README](https://github.com/SwingTheVine/Wplace-BlueMarble/blob/main/docs/README.md), [the commit that marks it unmaintained](https://github.com/SwingTheVine/Wplace-BlueMarble/commit/a9e1e8a6), [its template storage and download code](https://github.com/SwingTheVine/Wplace-BlueMarble/blob/main/src/templateManager.js). Checked on 6 December 2026.

## Get Caelestis

Looking at other overlays too? Check [Wplace overlays compared](/compare/), and if you're wondering about your account, read [whether Caelestis is safe to use](/safe/).

1. Grab it from the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or install [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) for other browsers (on iPhone and iPad, follow [Caelestis on iPhone and iPad](/docs/start-here/iphone-and-ipad/)).
2. Follow the [install guide](/docs/start-here/install/), then move your first Blue Marble template with the steps above :)
