# Marker styles

Caelestis draws four kinds of marker, and every kind takes the same marker style. Words are defined in [`CONTEXT.md`](../CONTEXT.md). The shapes come from [Choose a pixel shape for the overlay](https://github.com/mia-cx/Caelestis/issues/1183).

## The four kinds

| Kind | Marks | Colour | Shows |
| --- | --- | --- | --- |
| Template marker | Each pixel a template asks for | The pixel's template colour | Always, for every visible template |
| Mismatch marker | A pixel that differs from its template | One colour, picked per kind | While switched on |
| Target marker | A pixel that still needs the colour selected in Wplace | One colour, picked per kind | While switched on and a colour is selected |
| Overflow marker | A draft outside every template, or on a pixel that is already correct | One colour, picked per kind | While painting |

## The marker style

Every kind has these controls, in this order:

1. **Shape**: Polygon, Cross or Star.
   - Polygon: **Sides**, 3 to 12, 4 by default.
   - Cross: **Length** and **Thickness**.
   - Star: **Points** and **Inner radius**.
2. **Size**, with an option to split it into **Width** and **Height** for rectangles and uneven shapes.
3. **Rounding**.
4. **Rotation**.
5. **Offset X** and **Offset Y**.
6. **Opacity**.
7. **Scale with zoom**: on, the shape is sized in canvas pixels and grows as the map zooms in; off, it is sized in screen pixels and stays the same size at any zoom.
8. **Contrast outline** and its **Outline thickness**.
9. **Colour**, for every kind except the template marker.

Presets are shortcuts that set these controls. They never replace a control: every fine-tuning slider stays, and more are coming.

## Defaults

Each kind starts out looking as it does today.

| Kind | Shape | Size | Scale with zoom | Colour | Contrast outline |
| --- | --- | --- | --- | --- | --- |
| Template marker | Polygon, 4 sides | 60% of a canvas pixel | On | Template colour | On |
| Mismatch marker | Cross | 12px, thickness 2px | Off | `#ff00ff` | Off |
| Target marker | Cross | 12px, thickness 2px | Off | `#00e5ff` | Off |
| Overflow marker | Cross, rotated 45° | 12px, thickness 2px | Off | `#ff3b30` | Off |

## Settings that stay with one kind

- Template marker: the pixel style presets.
- Mismatch marker: **Include unpainted pixels** with **Only under**, and **Dim other colours** with **Faded to** and **Marked in**.

## Appearance

Appearance is one long list in this order, each group collapsible: Template markers, Mismatch markers, Target markers, Overflow markers, Colours. Every marker group shows the same controls in the same order, so a painter learns them once.

## Not in this standard yet

- Custom sprites, until [Choose a pixel shape for the overlay](https://github.com/mia-cx/Caelestis/issues/1183) settles how a sprite is supplied and whether it is tinted.
- A hollow (border-only) fill.

## Build order

Each slice ships working end to end:

1. The shared marker style model and its migration from today's appearance settings.
2. One shape renderer for every kind: the template pass and the point markers draw the same shapes from the same style.
3. Appearance rebuilt as the five groups above.
4. The overflow marker: finding drafts outside templates or on correct pixels, and drawing them while painting.
