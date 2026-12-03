# Product site

caelest.is answers one question for a Wplace painter who already uses an overlay: what does Caelestis do that mine doesn't? The homepage answers by doing it, on a live canvas, while the reader scrolls.

## Composition

- **Story.** One sticky, full-bleed canvas sits behind five chapters (`src/lib/story/`). The canvas is a night sky painted on Wplace: the Caelestis moon (brand/logo/Caelestis64.png) at the centre, original star templates around it, three painters with claims, and a dusk picture for the studio. The art sits right of the text panels on wide screens and above them on narrow ones.
  1. Hero: a griefer drops wrong pixels on the moon, markers flag them, and a painter glides over and fixes each one.
  2. Pixel styles: scrolling morphs the overlay from Small pixel to Full pixel to Corner.
  3. Markers: the camera pulls far back over the sky. The art shrinks to specks while every magenta crosshair keeps its size.
  4. Alliance: each painter drafts and paints the damaged stars inside their own dashed claim.
  5. Template studio: the dusk picture wipes from smooth to ordered-dithered Wplace colours.
- Scroll progress is the chapter crossing the viewport's middle plus how far through it is (`scene.ts`). The camera eases between stops held at each chapter's middle, zooming in log space. A runway after the last chapter lets the dither finish on screen.
- **Try it.** The interactive demo (`src/lib/demo/`) follows the story: the same moon over a map, with the extension's labels, presets and ranges (Pixel style, Size, Rounding, Rotation, Opacity, Mark mismatched pixels). Click or Space paints a pixel its template colour, the right button erases, a drag pans, and the wheel or a pinch zooms around the pointer. + and − zoom for keyboard and touch. Choosing a preset morphs the stamps over 240ms.
- **Close.** A heading, the project line, and the store badges again.
- Install actions are the stores' official badges, never restyled.
- Legal policies are single-column documents at `/legal/<policy>/`, with no client JavaScript. Once a policy has more than one version, each page lists every version.

## Style

- The dashboard's palette, as role tokens in `src/app.css`: map paper (`--paper`), white panels (`--surface`), Wplace canvas blue (`--accent`). Light and dark follow the system through `light-dark()`. The story canvas is always night (`SKY` in `world.ts`), so the panels float on it in either theme.
- FalseType for all text, from `@caelestis/ui/pixel-grid.css`, including the painters' name tags on the canvas. Copy is 18px, chapter headings 36px, the headline 36px on phones and 60px from 64rem. Line heights sit on the 1.5px grid.
- Panels and buttons wear the shared stair-stepped corners. No shadows.
- The demo's controls wear the extension's pixel chrome: ink frames, shaded wells, bevelled thumbs and buttons.
- Markers are magenta, the extension's default, because Wplace cannot paint it. Painter colours are Wplace colours: Light Pink, Light Indigo, Light Green.

## Motion and cost

- The story canvas draws only while it is on screen (IntersectionObserver), on one requestAnimationFrame loop. Scroll updates a plain variable, never component state. Stars off screen are culled, and cells under 4 CSS pixels skip the per-cell clip.
- Under reduced motion, nothing moves on its own: each chapter shows its settled frame (full pixels, the far view, the alliance, the finished dither), redrawn only on scroll.

## Copy

Gemini 4 Neon wrote the homepage copy from a brief listing only true claims, with the rule that nothing every overlay does earns a line.
