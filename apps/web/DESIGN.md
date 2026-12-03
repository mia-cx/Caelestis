# Product site

caelest.is answers one question for a Wplace painter who already uses an overlay: what does Caelestis do that mine doesn't? The homepage answers by doing it, on a live canvas, while the reader scrolls.

## Composition

- **Deck.** The homepage is five full-screen slides (`[data-slide]`). One wheel gesture, arrow key (down or right, up or left) or Page key moves exactly one slide (`deck.ts`); CSS scroll snapping holds them for touch and scrollbars. Each slide ends with links to its neighbours, labelled with where they go. The header lies over the first slide.
- **Story.** One sticky, full-bleed map canvas sits behind the first four slides (`src/lib/story/`): the Caelestis moon (brand/logo/Caelestis64.png) at the centre, original star templates around it, three friends with claims, and a dusk picture for the studio.
  1. Hero: the visitor's moon. Headline, lede, store badges, userscript link and a Try it out link sit left on the page container, like the nav. The moon is drawn into a slot in the layout to their right, with the appearance settings below it. On phones the three stack. Click, a held mouse button or Space paints pixels their template colour, and the right button erases. The view is fixed, so the wheel always pages. The stars stay hidden here.
  2. Sky: the camera zooms far out, and every magenta crosshair keeps its size while the art shrinks to specks. Then the sky is the visitor's: a drag pans, the wheel or a pinch zooms around the pointer, as on Wplace, and they paint and erase the stars as well as the moon. Each visit starts from the same zoom-out.
  3. Friends: drawn as the userscript draws other painters (`presence.ts`). Each friend's viewport fades in and pans the map while they browse (dashed edge, dotted grid), settles on their claim and switches to painting (solid edge, stripes), and then they draft a few damaged star pixels (striped, outlined) and place them together. Name chips match the userscript's.
  4. Template studio: the dusk picture wipes from smooth to ordered-dithered Wplace colours.
- Crossing a slide's top past the middle of the viewport starts a timed glide to that slide's camera (`scene.ts`), so each reveal plays the same however fast the reader scrolls. Zoom eases in log space.
- **Appearance settings** are the extension's own overlay menu (`caelestis-overlay-controls` from `@caelestis/ui/elements`, loaded after first paint) over the values, presets and slider ranges the userscript uses (`@caelestis/ui/appearance`). The canvas honours every setting it can (`demo/render.ts`): pixel style, offsets, contrast outline, opacity, mismatch and remaining-pixel markers, marker size and colour, and colour visibility. Selected-colour options do nothing without Wplace's paint drawer, as in the extension with it shut. Choosing a preset morphs the stamps over 240ms. Leaving the hero folds the menu into the extension's Appearance rail button (`caelestis-rail-control`, the tune icon) at the bottom right as one view transition; the button unfolds it again, and returning to the hero restores it under the moon.
- **Close.** The fifth slide: a heading, the project line, and the store badges again. The footer is the last scroll stop.
- Install actions are the stores' official badges, never restyled.
- Legal policies are single-column documents at `/legal/<policy>/`, with no client JavaScript. Once a policy has more than one version, each page lists every version.

## Style

- The dashboard's palette, as role tokens in `src/app.css`: map paper (`--paper`), white panels (`--surface`), Wplace canvas blue (`--accent`). Light and dark follow the system through `light-dark()`. The story canvas takes the page background (`--paper`), so the art sits on the page itself. Stars are Gold, Orange and Blue so they read in both themes.
- FalseType for all page text, from `@caelestis/ui/pixel-grid.css`. The painters' name chips on the canvas keep the userscript's system sans, as they look on Wplace. Copy is 18px, chapter headings 36px, the headline 36px on phones and 60px from 64rem. Line heights sit on the 1.5px grid.
- The site's own panels and buttons wear the shared stair-stepped corners, with no shadows.
- The extension's elements draw in Wplace's pixel style, as the userscript does over Wplace's game UI. `app.css` maps the site's palette onto their theme tokens, so they keep their flat offset shadows, and from 40rem scales the menu by 1.5 so its 12px type reads at the copy's 18px.
- Markers are magenta, the extension's default, because Wplace cannot paint it. Painter colours come from `presenceColour` in `@caelestis/shared`, the colour Wplace gives each user id: pink, violet and emerald.

## Motion and cost

- The story canvas draws only while it is on screen (IntersectionObserver), on one requestAnimationFrame loop. Scroll updates a plain variable, never component state. Stars off screen are culled, and cells under 4 CSS pixels skip the per-cell clip.
- Under reduced motion, nothing moves on its own: glides and preset morphs finish instantly, friends' viewports appear already painting on their claims, and the dither shows finished.

## Copy

Gemini 4 Neon wrote the homepage copy from a brief listing only true claims, with the rule that nothing every overlay does earns a line.
