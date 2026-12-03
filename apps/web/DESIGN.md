# Product site

caelest.is answers one question for someone deciding what to install: what does Caelestis show me on Wplace? The page answers with the overlay itself, so the homepage leads with a working demo beside the install buttons.

## Composition

- The hero pairs the headline, two sentences and the store buttons with the demo panel. Below 64rem the demo follows the buttons.
- The demo is a canvas of the Caelestis moon (brand/logo/Caelestis64.png) as a template over the map, with a few pixels unpainted and a few painted the wrong colour. Its controls use the extension's labels, presets and ranges (Pixel style, Size, Rounding, Rotation, Opacity, Mark mismatched pixels), so what a visitor tries here is what they get in Wplace. Choosing a preset morphs the stamps into it over 240ms; reduced motion switches at once.
- The map handles like Wplace: the wheel and pinches zoom around the pointer, a drag pans, a click or Space paints the pixel under the pointer in its template colour, and the right button erases. + and − buttons zoom for keyboard and touch. Zooming out shows the point: markers keep their screen size while the art shrinks.
- The nav, favicon and demo all use the Wplace-palette moon from brand/logo.
- The demo's controls wear the extension's pixel chrome: ink frames, shaded wells, bevelled thumbs and buttons.
- Three short feature columns link to the docs page that covers each one, and to the dashboard.
- Legal policies are single-column documents at `/legal/<policy>/`, with no client JavaScript. Once a policy has more than one version, each page lists every version.

## Style

- The dashboard's palette, as role tokens in `src/app.css`: map paper (`--paper`), white panels (`--surface`), Wplace canvas blue (`--accent`). Light and dark follow the system through `light-dark()`.
- FalseType for all text, from `@caelestis/ui/pixel-grid.css`. Copy is 18px, feature headings 24px, page headings 36px, the headline 36px on phones and 60px from 64rem. Line heights sit on the 1.5px grid.
- Panels and buttons wear the shared stair-stepped corners (`--pixel-corners-lg`, `--pixel-btn-outer`). No shadows.
- Inline links underline at one canvas pixel. Navigation links underline on hover.
- The demo map is pale OpenStreetMap green by day and dark teal by night (`--map`). Markers are magenta, the extension's default, because Wplace cannot paint it.
