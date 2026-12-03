# Product site

caelest.is answers one question for a Wplace painter who already uses an overlay: what does Caelestis do that mine doesn't? The homepage answers by doing it, on a live canvas, while the reader scrolls.

## Composition

- **Story.** One sticky, full-bleed map canvas sits behind four chapters (`src/lib/story/`): the Caelestis moon (brand/logo/Caelestis64.png) at the centre, original star templates around it, three friends with claims, and a dusk picture for the studio.
  1. Hero: the visitor's canvas. Headline, lede, store badges and userscript link sit left on the page container, like the nav. The moon is drawn into a slot in the layout to their right, so it scrolls with the page, with the appearance settings below it. On phones the three stack. Past the hero, the settings fold into an Appearance button at the bottom right. Click or Space paints a pixel its template colour, the right button erases, a drag pans, and a pinch or Ctrl/⌘ + wheel zooms around the pointer. A plain wheel scrolls the page, so the hero never traps it. The stars stay hidden here.
  2. Markers: the camera zooms far out over the sky, and every magenta crosshair keeps its size while the art shrinks to specks, the visitor's moon included.
  3. Friends: drawn as the userscript draws other painters (`presence.ts`). Each friend's viewport fades in and pans the map while they browse (dashed edge, dotted grid), settles on their claim and switches to painting (solid edge, stripes), and then they draft a few damaged star pixels (striped, outlined) and place them together. Name chips match the userscript's.
  4. Template studio: the dusk picture wipes from smooth to ordered-dithered Wplace colours.
- Crossing a chapter's top past the middle of the viewport starts a timed glide to that chapter's camera (`scene.ts`), so each reveal plays the same however fast the reader scrolls. Zoom eases in log space. A runway after the last chapter lets the studio scene play on screen.
- The overlay settings use the extension's labels, presets and ranges (Zoom, Pixel style, Size, Rounding, Rotation, Opacity, Mark mismatched pixels). Choosing a preset morphs the stamps over 240ms.
- **Close.** A heading, the project line, and the store badges again.
- Install actions are the stores' official badges, never restyled.
- Legal policies are single-column documents at `/legal/<policy>/`, with no client JavaScript. Once a policy has more than one version, each page lists every version.

## Style

- The dashboard's palette, as role tokens in `src/app.css`: map paper (`--paper`), white panels (`--surface`), Wplace canvas blue (`--accent`). Light and dark follow the system through `light-dark()`. The story canvas takes the page background (`--paper`), so the art sits on the page itself. Stars are Gold, Orange and Blue so they read in both themes.
- FalseType for all page text, from `@caelestis/ui/pixel-grid.css`. The painters' name chips on the canvas keep the userscript's system sans, as they look on Wplace. Copy is 18px, chapter headings 36px, the headline 36px on phones and 60px from 64rem. Line heights sit on the 1.5px grid.
- Panels and buttons wear the shared stair-stepped corners. No shadows.
- The demo's controls wear the extension's pixel chrome: ink frames, shaded wells, bevelled thumbs and buttons.
- Markers are magenta, the extension's default, because Wplace cannot paint it. Painter colours come from `presenceColour` in `@caelestis/shared`, the colour Wplace gives each user id: pink, violet and emerald.

## Motion and cost

- The story canvas draws only while it is on screen (IntersectionObserver), on one requestAnimationFrame loop. Scroll updates a plain variable, never component state. Stars off screen are culled, and cells under 4 CSS pixels skip the per-cell clip.
- Under reduced motion, nothing moves on its own: glides and preset morphs finish instantly, friends' viewports appear already painting on their claims, and the dither shows finished.

## Copy

Gemini 4 Neon wrote the homepage copy from a brief listing only true claims, with the rule that nothing every overlay does earns a line.
