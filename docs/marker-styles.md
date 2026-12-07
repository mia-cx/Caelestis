# Marker styles

Caelestis draws four kinds of marker, and every kind takes the same marker style. Words are defined in [`CONTEXT.md`](../CONTEXT.md). The shapes come from [Choose a pixel shape for the overlay](https://github.com/mia-cx/Caelestis/issues/1183).

The throwaway prototype that settled this standard is on the [`prototype/marker-style`](https://github.com/mia-cx/Caelestis/tree/prototype/marker-style/apps/userscript/prototype/marker-style) branch. Run `node build.mjs` there and open `index.html`. It uses the panel's real styles, so its layout and behaviour are the reference for anything this page leaves open.

## The four kinds

| Kind | Marks | Colour | Shows |
| --- | --- | --- | --- |
| Template marker | Each pixel a template asks for | The pixel's template colour | Always, for every visible template |
| Mismatch marker | A pixel that differs from its template | One colour, picked per kind | While switched on |
| Target marker | A pixel that still needs the colour selected in Wplace | One colour, picked per kind | While switched on and a colour is selected |
| Overflow marker | A draft outside every template, or on a pixel that is already correct | One colour, picked per kind | While switched on and painting |

A template's transparent pixels aren't part of the template, so a draft on one is outside it.

## Units

Every length in a marker style is in pixels, of one of two kinds:

- **Art pixels**: one per canvas pixel. A marker measured in art pixels grows as the map zooms in.
- **Screen pixels**: CSS pixels. A marker measured in screen pixels is the same size at any zoom.

A marker style has two units: **Measured in** for the shape, its corners and its offset, and **Outline measured in** for its outline. Switching a unit converts every length it covers at the current zoom, so the marker looks the same on screen at the moment of the switch.

| Length | Art pixels: min, max, step | Screen pixels: min, max, step |
| --- | --- | --- |
| Size, Width, Height, Length | 0.05, 2, 0.05 | 2, 64, 1 |
| Outer radius, Inner radius | 0.025, 1, 0.025 | 1, 32, 0.5 |
| Thickness | 0.01, 1, 0.01 | 0.5, 24, 0.5 |
| Corners, Outer corners, Inner corners | 0, 1, 0.01 | 0, 32, 0.5 |
| Offset X, Offset Y | −1, 1, 0.05 | −32, 32, 1 |
| Outline thickness | 0.01, 0.5, 0.01 | 0.5, 8, 0.5 |

## The marker style

Every kind shows these controls, in this order:

1. **Measured in**: Screen pixels or Art pixels. Its hint reads "Grows as the map zooms in." or "The same size at any zoom.".
2. **Shape**: Polygon, Star, Cross or Sprite, shown as pictures of themselves (a hexagon, a star, a plus, a framed picture), each named in its tooltip.
3. A section named after the chosen shape, holding that shape's own controls:
   - **Polygon**: **Sides** (3 to 12), **Separate width and height**, then **Size**, or **Width** and **Height** while separated, then **Corners**.
   - **Star**: **Points** (3 to 12), **Outer radius**, **Inner radius**, **Outer corners**, **Inner corners**.
   - **Cross**: **Arms** (2 to 8), **Length**, **Thickness**, **Outer corners**, **Inner corners**. Inner corners grey out with 2 arms, which have none.
   - **Sprite**: **Image** (a PNG or SVG) and **Size**, the length of the image's longest side.
4. **Fill and outline**: **Colour** (the template marker shows "Each pixel's template colour" in its place), **Opacity**, **Contrast outline**, **Outline measured in** and **Outline thickness**. The last two grey out while the outline is off.
5. **Position**: **Rotation**, **Offset X**, **Offset Y**.

Counts (Sides, Points, Arms) are sliders like every other number, so every value field sits in one column.

### Shapes

- A **polygon** is regular. One with an even number of sides sits flat on its base. Size scales it evenly until the longer side of its unrotated bounding box reaches the size, so its sides stay equal and a square fills its pixel at size 1 art pixel. Separating width and height stretches it, starting from the polygon's own proportions so nothing jumps.
- A **star** alternates its outer and inner radius. An inner radius past the outer one is drawn at the outer one.
- A **cross** has arms of the given length from end to end and thickness from side to side, spread evenly around its centre.
- Every corner is outer (convex) or inner (concave). A polygon only has outer corners. Rounding is a radius in the marker's unit, capped at the most the corner can take before its arcs meet: half the shorter neighbouring edge times the tangent of half the corner's angle.

### Position

The marker's centre sits on the pixel's centre and it rotates about that point. Offset then moves it along its own rotated axes. A template marker is clipped to its own pixel.

Rotation is signed and runs from minus to plus half the shape's symmetry, in whole degrees so 0 is always a stop: ±45° for a square or a four-armed cross, ±60° for a triangle, ±180° for a sprite. Turning further would only repeat the shape. Changing a count or the shape keeps the rotation at the same place along its slider, so +45° on a square becomes +60° on a triangle.

### Fill and outline

The contrast outline is drawn below the fill, the given thickness outside the shape's edge, so opacity fades the fill and leaves the outline whole. A template marker's outline is the inverse of the map beneath it, so it contrasts whatever it sits on: black on a white map, dark orange on light blue, light grey on dark grey. Every other kind's outline is black.

### Sprites

A sprite is any PNG or SVG a painter chooses, drawn as a marker:

1. **Size**: an SVG is drawn at 128 pixels on its longest side. A PNG larger than that is shrunk to it, and a smaller one keeps its pixels.
2. **Greyscale**: each pixel becomes its luma, with its alpha kept.
3. **Average 50% grey**: a gamma, found by bisection, moves the alpha-weighted average of the opaque pixels to 50% grey while keeping black and white in place. An even shift covers what a gamma cannot move, such as an all-white image.
4. **Tint**: the grey image is laid over the marker colour (or the pixel's template colour) in hard light. 50% grey becomes exactly the colour, darker greys darken it and lighter greys lighten it. The result keeps the image's alpha.

The processed image is what Caelestis stores, so it never keeps the original file. It scales without smoothing when drawn larger than it is stored, so pixel art stays crisp, and with smoothing when drawn smaller. Its contrast outline traces its alpha. A sprite has no corners. Every kind starts with a built-in four-point sparkle until a painter chooses an image.

Sprites stay on the device that chose them, because browser sync storage holds 8 KB per item and 100 KB in all. Once appearances sync, everything else in an appearance travels, and a device without the sprite draws the sparkle until a painter chooses the image there. Once appearances export to a file, the file carries their sprites.

## Appearance

Appearance is one long list of collapsible groups in this order: Template markers, Mismatch markers, Target markers, Overflow markers, Colours. Every marker group shows the same controls in the same order, so a painter learns them once.

- **A group's header** holds its caret and title, then for mismatch, target and overflow markers the kind's on/off switch, in the same column as every other switch. Last is a reset that puts every setting in the group back to its default, the switch included. It greys out while every setting is already at its default. Turning a kind off collapses its group, and turning it on (directly or by resetting it) expands it.
- **A group's body** opens with the kind's description under the header (for example "Pixels that differ from the template."), then its preview, then Presets for the template marker, then the marker style.
- **The preview** shows the kind on a small patch of canvas twice, side by side: **Zoomed out** at 8 screen pixels per art pixel and **Zoomed in** at 24, centred on that kind's markers. Template markers show on the pixels still to paint, mismatch markers on wrongly painted pixels, target markers on pixels that still need the selected colour, and overflow markers on drafts outside the template or on correct pixels. The two zooms show the difference between art and screen pixels.
- **Sections** (the shape's own section, Fill and outline, Position) start collapsed. A collapsed section shows a summary of its values in the value column, such as "4 sides · 0.6 px" or "0° · 0, 0 px", so a changed value never hides behind its heading. Its title sits in the label column and its caret in the reset column, so a section adds a level without indenting anything.
- **Every row ends in a reset button**, in one column. It stays in place, greyed out, while the value is at its default. Double-clicking or middle-clicking a slider also resets it. A row with nothing to reset keeps the reset's space empty.
- **Presets**, the template marker's shortcuts, are 32-pixel picture buttons, the same size as the shape buttons. A preset sets controls and never replaces one.

## Defaults

Each kind starts out looking as it did before marker styles.

| Kind | Shape | Measured in | Size | Opacity | Contrast outline | Colour |
| --- | --- | --- | --- | --- | --- | --- |
| Template marker | Polygon, 4 sides | Art pixels | 0.6 | 85% | On, 0.05 art pixels | Template colour |
| Mismatch marker | Cross, 4 arms | Screen pixels | Length 12, thickness 2 | 100% | Off, 1 screen pixel | `#ff00ff` |
| Target marker | Cross, 4 arms | Screen pixels | Length 12, thickness 2 | 100% | Off, 1 screen pixel | `#00e5ff` |
| Overflow marker | Cross, 4 arms, rotated 45° | Screen pixels | Length 12, thickness 2 | 100% | Off, 1 screen pixel | `#ff3b30` |

Every other control starts at zero or off: no corners, no offset, width and height not separated. A star starts with 5 points, and a sprite with the sparkle.

## Settings that stay with one kind

- Template marker: the Presets.
- Mismatch marker: **Include unpainted pixels** with **Only under**, and **Dim other colours** with **Faded to** and **Marked in**.

## Not in this standard yet

- A hollow (border-only) fill.

## Build order

Each slice ships working end to end:

1. ~~The shared marker style model and its migration from the earlier appearance settings.~~ Shipped. It now grows to this standard: the two units, lengths in pixels in place of fractions, per-shape lengths, outer and inner corners, signed rotation and sprites, with a migration from the first model.
2. One shape renderer for every kind: the template pass and the point markers draw the same shapes, sprites included, from the same style.
3. Appearance rebuilt as described above.
4. The overflow marker: finding drafts outside templates or on correct pixels, and drawing them while painting.
5. The template marker's outline contrasting the map beneath it. The outline draws under Wplace's art, and at that point in the frame the map's own colours aren't there to invert yet: blending against them gives white everywhere. Until this slice finds where the map's colour can be read, the outline is black on the light map and white on the dark one.
